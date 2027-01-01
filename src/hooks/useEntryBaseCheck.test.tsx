import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { NostrEvent } from '@nostrify/nostrify';

const nostr = { query: vi.fn(), req: vi.fn() };
const queryForWrite = vi.fn<(...args: unknown[]) => Promise<NostrEvent[]>>();
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayMetadata: { relays: [{ url: 'wss://a', read: true, write: true }, { url: 'wss://w', read: false, write: true }] } },
  }),
}));
vi.mock('@/lib/relayQuery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/relayQuery')>();
  return { ...actual, queryForWrite: (...args: unknown[]) => queryForWrite(...args) };
});

import { useEntryBaseCheck } from './useEntryBaseCheck';
import { IncompleteRelayReadError } from '@/lib/relayQuery';
import { addDayChange, getDayRecord, resetDayOutbox, stopDayChange } from '@/lib/dayOutbox';
import { addEntryTombstone, entryAddress } from '@/lib/entryTombstones';
import { RelayListContext, type RelayListContextType } from '@/contexts/RelayListContext';
import type { ReactNode } from 'react';

const ME = 'a'.repeat(64);
const D = '2026-06-13';

function entry(id: string, created_at: number, pubkey = ME): NostrEvent {
  return {
    id, pubkey, kind: 36669, created_at, content: 'x', sig: 's',
    tags: [['d', D], ['published_at', '1700000000'], ['day', '164']],
  };
}
function deletion(created_at: number): NostrEvent {
  return { id: `del-${created_at}`, pubkey: ME, kind: 5, created_at, content: '', sig: 's', tags: [['a', entryAddress(ME, D)]] };
}

function check() {
  return renderHook(() => useEntryBaseCheck()).result.current;
}

beforeEach(() => {
  queryForWrite.mockReset();
  localStorage.clear();
  resetDayOutbox();
});

describe('useEntryBaseCheck', () => {
  it('reads the day and its deletions through queryForWrite on read relays only', async () => {
    queryForWrite.mockResolvedValue([entry('base', 100)]);
    expect(await check()(ME, D, { id: 'base', created_at: 100 })).toMatchObject({ status: 'ok' });
    const [client, relays, filters] = queryForWrite.mock.calls[0];
    expect(client).toBe(nostr);
    expect(relays).toEqual(['wss://a']);
    expect(filters).toEqual([
      { kinds: [36669], authors: [ME], '#d': [D], limit: 5 },
      { kinds: [5], authors: [ME], '#a': [entryAddress(ME, D)], limit: 20 },
    ]);
    expect(nostr.query).not.toHaveBeenCalled();
  });

  it('reports a conflict for a newer version saved elsewhere', async () => {
    queryForWrite.mockResolvedValue([entry('base', 100), entry('theirs', 200)]);
    expect(await check()(ME, D, { id: 'base', created_at: 100 })).toMatchObject({ status: 'conflict' });
  });

  it('reports a conflict when the base was deleted elsewhere (kind 5)', async () => {
    queryForWrite.mockResolvedValue([entry('base', 100), deletion(150)]);
    expect(await check()(ME, D, { id: 'base', created_at: 100 })).toMatchObject({ status: 'conflict' });
  });

  it('a new day stays "ok" when the only version there is deleted', async () => {
    queryForWrite.mockResolvedValue([entry('old', 100), deletion(150)]);
    expect(await check()(ME, D, null)).toMatchObject({ status: 'ok' });
  });

  it('honors local tombstones too', async () => {
    addEntryTombstone(ME, D, 150);
    queryForWrite.mockResolvedValue([entry('base', 100)]);
    expect(await check()(ME, D, { id: 'base', created_at: 100 })).toMatchObject({ status: 'conflict' });
  });

  it('ignores versions signed by someone else', async () => {
    queryForWrite.mockResolvedValue([entry('forged', 999, 'b'.repeat(64))]);
    expect(await check()(ME, D, null)).toMatchObject({ status: 'ok' });
  });

  it('reports the newest date known for the day, whatever it belongs to', async () => {
    const base = { id: 'base', created_at: 100 };
    const newestAt = async (events: NostrEvent[], from: typeof base | null = base) => {
      queryForWrite.mockResolvedValue(events);
      return (await check()(ME, D, from)).newestAt;
    };
    expect(await newestAt([], null)).toBeUndefined();
    // The relays that answered only hold an older copy: the base counts.
    expect(await newestAt([entry('old', 50)])).toBe(100);
    expect(await newestAt([entry('base', 100), entry('theirs', 200)])).toBe(200);
    // A deleted version, and the deletion that covers it.
    expect(await newestAt([entry('old', 100), deletion(150)], null)).toBe(150);
    // A version this app can't read still outranks an older one on relays.
    expect(await newestAt([{ ...entry('odd', 300), tags: [['d', D]] }])).toBe(300);
    expect(await newestAt([entry('forged', 999, 'b'.repeat(64))])).toBe(100);
    // This browser's own deletion record.
    addEntryTombstone(ME, D, 400);
    expect(await newestAt([entry('base', 100)])).toBe(400);
  });

  it('propagates an incomplete read so the caller does not save', async () => {
    queryForWrite.mockRejectedValue(new IncompleteRelayReadError(0, 1));
    await expect(check()(ME, D, null)).rejects.toBeInstanceOf(IncompleteRelayReadError);
  });
});

describe('useEntryBaseCheck — per-account relays', () => {
  it("waits for the account's relay list and reads from that list", async () => {
    let release!: () => void;
    const ready = new Promise<void>((r) => (release = r));
    const relayList: RelayListContextType = {
      activePubkey: ME,
      status: 'unresolved',
      resolveRelayList: vi.fn(),
    isActive: () => true,
      waitForRelayList: vi.fn(async () => {
        await ready;
        return { relays: [{ url: 'wss://own', read: true, write: true }], updatedAt: 1 };
      }),
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <RelayListContext.Provider value={relayList}>{children}</RelayListContext.Provider>
    );
    queryForWrite.mockResolvedValue([]);
    const run = renderHook(() => useEntryBaseCheck(), { wrapper }).result.current(ME, D, null);
    await new Promise((r) => setTimeout(r, 10));
    expect(queryForWrite).not.toHaveBeenCalled();
    release();
    expect(await run).toMatchObject({ status: 'ok' });
    expect(relayList.waitForRelayList).toHaveBeenCalledWith(ME, expect.any(AbortSignal));
    expect(queryForWrite.mock.calls[0][1]).toEqual(['wss://own']);
  });
});

describe('useEntryBaseCheck, with a change of the day still waiting', () => {
  const base = { id: 'base', created_at: 100 };
  const mine = { id: 'mine', created_at: 200 };
  const wait = (event: NostrEvent = entry('mine', 200), kind: 'public' | 'deletion' = 'public') =>
    addDayChange(ME, D, { event, kind, base, known: ['base'], basePublic: true });
  const states = () => getDayRecord(ME, D)!.changes.map(({ state }) => state);

  it('counts it even if no relay that answered has it', async () => {
    wait();
    queryForWrite.mockResolvedValue([entry('base', 100)]);
    expect(await check()(ME, D, mine)).toMatchObject({ status: 'ok', newestAt: 200 });
    expect(await check()(ME, D, base)).toMatchObject({ status: 'conflict' });
  });

  it('counts a waiting deletion: a new save is dated after it', async () => {
    wait(deletion(200), 'deletion');
    queryForWrite.mockResolvedValue([entry('base', 100)]);
    expect(await check()(ME, D, null)).toMatchObject({ status: 'ok', newestAt: 200, deletedAt: 200 });
  });

  it('stops it, and says so, when it was made without seeing another device', async () => {
    wait();
    queryForWrite.mockResolvedValue([entry('theirs', 150)]);
    expect(await check()(ME, D, mine)).toMatchObject({ status: 'conflict' });
    expect(states()).toEqual(['stopped']);
  });

  it('a stopped day stays in conflict until the person chooses', async () => {
    wait();
    stopDayChange(ME, D, 'mine', entry('theirs', 150));
    queryForWrite.mockResolvedValue([entry('theirs', 150), entry('mine', 200)]);
    const theirs = { id: 'theirs', created_at: 150 };
    for (const from of [base, mine, theirs]) {
      expect(await check()(ME, D, from)).toMatchObject({ status: 'conflict' });
    }
    expect(await check()(ME, D, theirs, 'mine')).toMatchObject({ status: 'ok', newestAt: 200 });
    expect(await check()(ME, D, theirs, 'another')).toMatchObject({ status: 'conflict' });
    queryForWrite.mockResolvedValue([entry('newest', 300)]);
    expect(await check()(ME, D, theirs, 'mine')).toMatchObject({ status: 'conflict' });
  });
});
