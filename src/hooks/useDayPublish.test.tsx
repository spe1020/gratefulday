/** Signing and sending one save or deletion: when it counts, and what is kept. */
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';
import type { SendResult } from '@/lib/relaySend';

const ME = 'a'.repeat(64);
const D = '2026-06-13';
const MAIN = ['wss://a', 'wss://b', 'wss://c'];
const EXTRA = 'wss://extra';
const ACCEPTED: SendResult = { status: 'accepted' };

/** How to answer for each relay, once it has been sent the event. */
const answers = new Map<string, (result: SendResult) => void>();
const signals = new Map<string, AbortSignal>();
vi.mock('@/lib/relaySend', () => ({
  sendToRelay: (url: string, _event: NostrEvent, { signal }: { signal: AbortSignal }) => {
    signals.set(url, signal);
    return new Promise<SendResult>((resolve) => answers.set(url, resolve));
  },
}));
const signEvent = vi.fn(async (t: object) => ({ ...t, id: 'mine', pubkey: ME, sig: 's' }) as NostrEvent);
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: { pubkey: ME, signer: { signEvent } } }) }));
let list: RelayMetadata;
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { relayMetadata: list } }) }));

import { RelayListContext, type RelayListContextType } from '@/contexts/RelayListContext';
import { RelayAccountChangedError } from '@/lib/accountRelays';
import { lockDay, resetDayLocks, stopDaySends } from '@/lib/dayLock';
import { addDayChange, getDayRecord, resetDayOutbox } from '@/lib/dayOutbox';
import { NoWriteRelaysError, relayKey } from '@/lib/dayRules';
import { type DayPublishInput, useDayPublish } from './useDayPublish';

let isActive = true;
function setup() {
  const context = {
    waitForRelayList: async () => list,
    isActive: () => isActive,
  } as unknown as RelayListContextType;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RelayListContext.Provider value={context}>{children}</RelayListContext.Provider>
  );
  return renderHook(() => useDayPublish(), { wrapper }).result.current;
}
const unlock = vi.fn();
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function publish(input: Partial<DayPublishInput> = {}) {
  const outcome = vi.fn();
  void setup()({
    dateString: D, kind: 'private', base: null, known: [], basePublic: false, unlock,
    build: async () => ({ kind: 36669, content: 'CIPHERTEXT', tags: [['d', D]], created_at: 100 }),
    ...input,
  }).then(outcome, outcome);
  await tick();
  return outcome;
}
async function answer(url: string, result: SendResult) {
  answers.get(url)!(result);
  await tick();
}
const waiting = () => getDayRecord(ME, D)?.changes.map(({ event, accepted }) => [event.id, accepted]) ?? [];

beforeEach(() => {
  localStorage.clear();
  resetDayOutbox();
  resetDayLocks();
  answers.clear();
  signals.clear();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  isActive = true;
  list = {
    relays: [...MAIN, EXTRA].map((url) => ({ url, read: true, write: true })),
    updatedAt: 0,
    requiredAnswers: { from: MAIN, atLeast: 2 },
  };
});

describe('a save or deletion', () => {
  it('is confirmed by two main relays, and the other sends still finish', async () => {
    const outcome = await publish();
    expect([...answers.keys()]).toEqual([...MAIN, EXTRA]);
    await answer(MAIN[0], ACCEPTED);
    await answer(EXTRA, ACCEPTED);
    expect(outcome).not.toHaveBeenCalled();
    expect(waiting()).toEqual([['mine', [MAIN[0], EXTRA].map(relayKey)]]);
    await answer(MAIN[1], ACCEPTED);
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ status: 'confirmed' }));
    expect(waiting()).toEqual([]);

    // The last one is still sending, so the day isn't free yet.
    expect(unlock).not.toHaveBeenCalled();
    expect(signals.get(MAIN[2])!.aborted).toBe(false);
    await answer(MAIN[2], ACCEPTED);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('is on record before anything is sent', async () => {
    await publish();
    expect(answers.size).toBe(4);
    expect(waiting()).toEqual([['mine', []]]);
  });

  it('names this site as the client, like everything it publishes', async () => {
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'gratefulday.space' });
    await publish();
    await publish({ build: async () => ({ kind: 36669, content: '', tags: [['d', D], ['client', 'other']], created_at: 1 }) });
    vi.unstubAllGlobals();
    expect(signEvent.mock.calls.map(([t]) => (t as NostrEvent).tags)).toEqual([
      [['d', D], ['client', 'gratefulday.space']],
      [['d', D], ['client', 'other']],
    ]);
  });

  it('a newer change stops what is still being sent', async () => {
    await publish();
    await answer(MAIN[0], ACCEPTED);
    await answer(MAIN[1], ACCEPTED);
    stopDaySends(ME, D);
    expect(signals.get(MAIN[2])!.aborted).toBe(true);
  });

  it.each<[string, SendResult[], string]>([
    ['one has it', [ACCEPTED, { status: 'refused', reason: 'no' }, { status: 'unreached' }], 'waiting'],
    ['one may have it', [{ status: 'unanswered' }, { status: 'refused', reason: 'no' }, { status: 'unreached' }], 'unknown'],
  ])('%s: it is kept', async (_name, results, status) => {
    const outcome = await publish();
    for (const [i, url] of MAIN.entries()) await answer(url, results[i]);
    await answer(EXTRA, { status: 'unreached' });
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ status }));
    expect(waiting()).toHaveLength(1);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('no relay can have it: nothing is kept, and the reasons are given', async () => {
    const outcome = await publish();
    await answer(MAIN[0], { status: 'refused', reason: 'blocked: pay first' });
    for (const url of [MAIN[1], MAIN[2], EXTRA]) await answer(url, { status: 'unreached' });
    const error = outcome.mock.calls[0][0] as AggregateError;
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors.map((e: Error) => e.message)).toEqual(['blocked: pay first', 'no connection']);
    expect(getDayRecord(ME, D)).toBeNull();
    expect(unlock).toHaveBeenCalledTimes(1);
  });
});

describe('nothing is sent or kept', () => {
  const nothing = () => {
    expect(answers.size).toBe(0);
    expect(getDayRecord(ME, D)).toBeNull();
    expect(unlock).toHaveBeenCalledTimes(1);
  };

  it('without a relay to write to, and nothing is signed', async () => {
    list = { relays: [{ url: 'wss://a', read: true, write: false }], updatedAt: 1 };
    const outcome = await publish();
    expect(outcome.mock.calls[0][0]).toBeInstanceOf(NoWriteRelaysError);
    expect(signEvent).not.toHaveBeenCalled();
    nothing();
  });

  it('when another account became active while signing', async () => {
    signEvent.mockImplementationOnce(async (t) => {
      isActive = false;
      return { ...t, id: 'mine', pubkey: ME, sig: 's' } as NostrEvent;
    });
    const outcome = await publish();
    expect(outcome.mock.calls[0][0]).toBeInstanceOf(RelayAccountChangedError);
    nothing();
  });

  it('when encrypting fails', async () => {
    const outcome = await publish({ build: async () => { throw new Error('locked'); } });
    expect(outcome.mock.calls[0][0]).toMatchObject({ message: 'locked' });
    nothing();
  });
});

it('an older public save is held back while a private one is encrypted, and after it fails', async () => {
  const old = { id: 'old', pubkey: ME, kind: 36669, created_at: 50, content: 'text', tags: [['d', D]], sig: 's' };
  addDayChange(ME, D, { event: old, kind: 'public', base: null, known: [], basePublic: false });
  const seen: unknown[] = [];
  await publish({
    build: async () => {
      seen.push(getDayRecord(ME, D)?.starting?.kind);
      throw new Error('locked');
    },
  });
  expect(seen).toEqual(['private']);
  expect(getDayRecord(ME, D)!.changes.map(({ state }) => state)).toEqual(['held']);
});

it('the day stays locked for a retry until the last send is over', async () => {
  const release = await lockDay(ME, D);
  await publish({ unlock: release });
  for (const url of [MAIN[0], MAIN[1], EXTRA]) await answer(url, ACCEPTED);
  expect(await lockDay(ME, D, { wait: false })).toBeNull();
  await answer(MAIN[2], { status: 'unanswered' });
  expect(await lockDay(ME, D, { wait: false })).not.toBeNull();
});
