import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NPool, type NostrEvent, type NostrFilter } from '@nostrify/nostrify';

// Real NPool and hook over simulated relays, so a relay that never answers
// behaves here as it does live.
type Relay = { events: NostrEvent[]; ignoresFilters?: boolean };
let relays: Record<string, Relay> = {};
let asked: NostrFilter[] = [];

const matches = (e: NostrEvent, f: NostrFilter) =>
  (!f.kinds || f.kinds.includes(e.kind)) &&
  (!f.authors || f.authors.includes(e.pubkey)) &&
  (!f['#a'] || e.tags.some(([n, v]) => n === 'a' && f['#a']!.includes(v)));

function makePool() {
  return new NPool({
    open: (url: string) =>
      ({
        async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
          asked.push(...filters);
          const relay = relays[url];
          const lookup = filters[0].kinds?.[0] === 5;
          if (lookup && deletionsRefused.has(url)) {
            yield ['CLOSED', 's', 'error: refused'];
            return;
          }
          if (lookup && deletionsDown.has(url)) {
            await new Promise((_, reject) => {
              const abort = () => reject(new Error('aborted'));
              if (opts?.signal?.aborted) abort();
              opts?.signal?.addEventListener('abort', abort);
            });
          }
          for (const e of relay.events) {
            if (relay.ignoresFilters || filters.some((f) => matches(e, f))) yield ['EVENT', 's', e];
          }
          yield ['EOSE', 's'];
        },
        async close() {},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      }) as any,
    reqRouter: (filters) => new Map(Object.keys(relays).map((url) => [url, filters])),
    eventRouter: () => [],
  });
}
/** Relays that serve entries but never answer about deletions, or refuse to. */
let deletionsDown = new Set<string>();
let deletionsRefused = new Set<string>();

let pool: NPool;
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr: pool }) }));
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: {
      relayMetadata: { relays: Object.keys(relays).map((url) => ({ url, read: true, write: true })) },
    },
  }),
}));
vi.mock('@/components/GratitudeNoteCard', () => ({
  GratitudeNoteCard: ({ event }: { event: NostrEvent }) => <p>{event.content}</p>,
}));

import { useCommunityGratitude } from './useGratitudeEntries';
import { CommunityCalendar } from '@/components/CommunityCalendar';
import { GratitudeGalaxy } from '@/components/GratitudeGalaxy';

const ANN = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const DAY = '2026-06-13';

function entry(pubkey: string, created_at: number, d = DAY): NostrEvent {
  return {
    id: `${pubkey[0]}-${d}-${created_at}`,
    pubkey,
    kind: 36669,
    created_at,
    content: 'public text',
    sig: 's',
    tags: [['d', d], ['published_at', '1700000000'], ['day', '164']],
  };
}
function deletion(signer: string, created_at: number, author = signer, d = DAY): NostrEvent {
  return {
    id: `del-${signer[0]}-${d}-${created_at}`,
    pubkey: signer,
    kind: 5,
    created_at,
    content: '',
    sig: 's',
    tags: [['a', `36669:${author}:${d}`]],
  };
}

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

async function load(limit = 20) {
  const { result } = renderHook(() => useCommunityGratitude(limit), { wrapper });
  await waitFor(() => expect(result.current.isFetching).toBe(false), { timeout: 20_000 });
  return result;
}

beforeEach(() => {
  asked = [];
  deletionsDown = new Set();
  deletionsRefused = new Set();
  localStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  relays = { 'wss://a': { events: [] }, 'wss://b': { events: [] }, 'wss://c': { events: [] } };
  pool = makePool();
});
afterEach(() => client.clear());

describe('useCommunityGratitude: deletions', () => {
  it('hides a deleted entry that one relay still serves', async () => {
    relays['wss://a'].events = [entry(ANN, 100), entry(BOB, 100)];
    relays['wss://b'].events = [deletion(ANN, 200)];
    expect((await load()).current.data!.map((e) => e.pubkey)).toEqual([BOB]);
  });

  it('keeps a day written again after it was deleted', async () => {
    relays['wss://a'].events = [entry(ANN, 300)];
    relays['wss://b'].events = [deletion(ANN, 200)];
    expect((await load()).current.data).toHaveLength(1);
  });

  it('ignores a deletion signed by someone else, even from a relay that ignores filters', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    relays['wss://b'] = { events: [deletion(BOB, 200, ANN)], ignoresFilters: true };
    expect((await load()).current.data).toHaveLength(1);
  });

  it('asks about every entry, in filters of at most 100 addresses', async () => {
    const days = Array.from({ length: 150 }, (_, i) =>
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)
    );
    relays['wss://a'].events = days.map((d) => entry(ANN, 100, d));
    relays['wss://b'].events = [deletion(ANN, 200, ANN, days[149])];
    expect((await load(200)).current.data).toHaveLength(149);
    const lookups = asked.filter((f) => f.kinds?.[0] === 5);
    expect(Math.max(...lookups.map((f) => f['#a']!.length))).toBe(100);
  });

  it('fills the list past deleted entries', async () => {
    relays['wss://a'].events = [entry(ANN, 300), entry(BOB, 200)];
    relays['wss://b'].events = [deletion(ANN, 400)];
    expect((await load(1)).current.data!.map((e) => e.pubkey)).toEqual([BOB]);
  });

  it('makes no lookup when there is nothing to check', async () => {
    expect((await load()).current.data).toEqual([]);
    expect(asked.some((f) => f.kinds?.[0] === 5)).toBe(false);
  });

  it('still works with one dead relay', async () => {
    relays['wss://a'].events = [entry(ANN, 100), entry(BOB, 100)];
    relays['wss://b'].events = [deletion(ANN, 200)];
    deletionsDown.add('wss://c');
    expect((await load()).current.data!.map((e) => e.pubkey)).toEqual([BOB]);
  });
});

describe('useCommunityGratitude: the deletion check does not finish', () => {
  beforeEach(() => {
    relays['wss://a'].events = [entry(ANN, 100)];
    deletionsRefused = new Set(['wss://b', 'wss://c']);
  });

  it('fails instead of showing unchecked entries when relays never answer', async () => {
    deletionsRefused = new Set();
    deletionsDown = new Set(['wss://b', 'wss://c']);
    const result = await load();
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toBeUndefined();
  }, 20_000);

  it('keeps the list already loaded when a refresh fails', async () => {
    deletionsRefused = new Set();
    const result = await load();
    expect(result.current.data).toHaveLength(1);
    deletionsRefused = new Set(['wss://b', 'wss://c']);
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toHaveLength(1);
  });

  it.each([
    ['calendar', CommunityCalendar, /No public reflections/],
    ['galaxy', GratitudeGalaxy, /No public reflections/],
  ])('the %s says it could not load, not that nobody wrote', async (_name, View, empty) => {
    render(<View />, { wrapper });
    await screen.findByText("Couldn't load the community feed", undefined, { timeout: 5_000 });
    expect(screen.queryByText(empty)).not.toBeInTheDocument();
  });
});
