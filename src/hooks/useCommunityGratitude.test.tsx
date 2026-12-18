import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NPool, type NostrEvent, type NostrFilter } from '@nostrify/nostrify';

// Real NPool and hook over simulated relays, so a relay that never answers
// behaves here as it does live.
type Relay = {
  events: NostrEvent[];
  ignoresFilters?: boolean;
  /** Doesn't answer the first read of the list, only the check after it. */
  missesList?: boolean;
  /** Refuses any check request that asks about this author. */
  refusesAuthor?: string;
};
let relays: Record<string, Relay> = {};
let asked: NostrFilter[] = [];
/** Every request sent, per relay. */
let requests: NostrFilter[][] = [];

const matches = (e: NostrEvent, f: NostrFilter) =>
  (!f.kinds || f.kinds.includes(e.kind)) &&
  (!f.authors || f.authors.includes(e.pubkey)) &&
  (!f['#a'] || e.tags.some(([n, v]) => n === 'a' && f['#a']!.includes(v))) &&
  (!f['#d'] || e.tags.some(([n, v]) => n === 'd' && f['#d']!.includes(v))) &&
  (!f.since || e.created_at >= f.since) &&
  (!f.until || e.created_at <= f.until);

function makePool() {
  return new NPool({
    open: (url: string) =>
      ({
        async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
          asked.push(...filters);
          requests.push(filters);
          const relay = relays[url];
          const lookup = filters[0].kinds?.[0] === 5;
          const refuses =
            deletionsRefused.has(url) ||
            (!!relay.refusesAuthor && !!filters[0].authors?.includes(relay.refusesAuthor));
          if ((lookup && refuses) || (!lookup && relay.missesList)) {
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
// The feed's other source always has a note, so it never looks empty.
vi.mock('@/hooks/useTaggedGratitude', () => ({
  useTaggedGratitude: () => ({
    data: {
      pages: [
        {
          events: [
            {
              id: 'note',
              pubkey: 'c'.repeat(64),
              kind: 1,
              created_at: 5,
              content: 'tagged note',
              sig: '',
              tags: [['t', 'grateful']],
            },
          ],
          next: undefined,
        },
      ],
    },
    isLoading: false,
    isError: false,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    refetch: () => {},
  }),
}));
vi.mock('@/components/TaggedNoteCard', () => ({
  TaggedNoteCard: ({ event }: { event: NostrEvent }) => <p>{event.content}</p>,
}));
vi.mock('@/components/GratitudeNoteCard', () => ({
  GratitudeNoteCard: ({ event }: { event: NostrEvent }) => <p>{event.content}</p>,
}));

import { useCommunityGratitude } from './useGratitudeEntries';
import { addEntryTombstone } from '@/lib/entryTombstones';
import { CommunityFeed } from '@/components/CommunityFeed';
import { CommunityCalendar } from '@/components/CommunityCalendar';
import { GratitudeGalaxy } from '@/components/GratitudeGalaxy';

const ANN = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const DAY = '2026-06-13';

function entry(pubkey: string, created_at: number, d = DAY): NostrEvent {
  return {
    id: `${pubkey.slice(-4)}-${d}-${created_at}`,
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

const isIdle = (q: ReturnType<typeof useCommunityGratitude>) =>
  !q.isLoading && !q.isRefetching && !q.isLoadingMore;

async function load(limit = 20) {
  const { result } = renderHook(() => useCommunityGratitude(limit), { wrapper });
  await waitFor(() => expect(isIdle(result.current)).toBe(true), { timeout: 20_000 });
  return result;
}

beforeEach(() => {
  asked = [];
  requests = [];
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
    // Saved now, so it is inside the time range both views ask for.
    relays['wss://a'].events = [entry(ANN, Math.floor(Date.now() / 1000))];
    render(<View />, { wrapper });
    await screen.findByText("Couldn't load the community feed", undefined, { timeout: 5_000 });
    expect(screen.queryByText(empty)).not.toBeInTheDocument();
  });
});

const asPrivate = (e: NostrEvent): NostrEvent => ({
  ...e,
  id: `private-${e.id}`,
  content: 'ciphertext',
  tags: [...e.tags, ['encrypted', 'nip44']],
});

describe('useCommunityGratitude: a public entry later made private', () => {
  it('hides the old public copy when the relay with the private version missed the first read', async () => {
    relays['wss://a'].events = [entry(ANN, 100), entry(BOB, 100)];
    relays['wss://b'] = { events: [asPrivate(entry(ANN, 200))], missesList: true };
    expect((await load()).current.data!.map((e) => e.pubkey)).toEqual([BOB]);
  }, 10_000);

  it('hides it when both versions were saved in the same second and the private one wins', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    relays['wss://b'] = {
      events: [{ ...asPrivate(entry(ANN, 100)), id: '0' }],
      missesList: true,
    };
    expect((await load()).current.data).toEqual([]);
  }, 10_000);

  it('shows a day made public again after being private', async () => {
    relays['wss://a'].events = [entry(ANN, 300)];
    relays['wss://b'] = { events: [asPrivate(entry(ANN, 200))], missesList: true };
    expect((await load()).current.data!.map((e) => e.created_at)).toEqual([300]);
  }, 10_000);

  it('shows the newer text when the newest version is public', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    relays['wss://b'] = { events: [entry(ANN, 200)], missesList: true };
    expect((await load()).current.data!.map((e) => e.created_at)).toEqual([200]);
  }, 10_000);

  it('ignores a private version signed by someone else, even from a relay that ignores filters', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    relays['wss://b'] = { events: [asPrivate(entry(BOB, 200))], ignoresFilters: true };
    expect((await load()).current.data!.map((e) => e.pubkey)).toEqual([ANN]);
  });

  it('the calendar hides a last day that was made private after the month ended', async () => {
    const now = new Date();
    const at = (day: number, hour: number) =>
      Math.floor(new Date(now.getFullYear(), now.getMonth(), day, hour).getTime() / 1000);
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const last = `${month}-${lastDay}`;
    relays['wss://a'].events = [
      entry(BOB, at(1, 12), `${month}-01`),
      entry(ANN, at(lastDay, 12), last),
      asPrivate(entry(ANN, at(lastDay + 1, 1), last)),
    ];
    render(<CommunityCalendar />, { wrapper });
    await screen.findByLabelText(`${month}-01: 1 reflection`);
    expect(screen.getByLabelText(`${last}: no reflections`)).toBeInTheDocument();
  });
});

describe('useCommunityGratitude: large checks', () => {
  const author = (i: number) => i.toString(16).padStart(64, '0');

  it('splits the check into small requests and still finds a change in the last one', async () => {
    relays['wss://a'].events = Array.from({ length: 1000 }, (_, i) => entry(author(i), 100));
    relays['wss://b'].events = [deletion(author(999), 200)];
    const data = (await load(1000)).current.data!;
    expect(data).toHaveLength(999);
    const checks = requests.filter((r) => r[0].kinds?.[0] === 5);
    expect(checks.length).toBeGreaterThan(1);
    expect(Math.max(...checks.map((r) => JSON.stringify(r).length))).toBeLessThan(50_000);
    expect(Math.max(...checks.map((r) => r.length))).toBeLessThanOrEqual(10);
  }, 20_000);

  it('fails as a whole when one request is not answered by a majority', async () => {
    relays['wss://a'].events = Array.from({ length: 30 }, (_, i) => entry(author(i), 100));
    relays['wss://b'].refusesAuthor = author(29);
    relays['wss://c'].refusesAuthor = author(29);
    const result = await load(30);
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toBeUndefined();
  });
});

describe('a list already on screen', () => {
  const failChecks = () => {
    deletionsRefused = new Set(['wss://b', 'wss://c']);
  };

  it('stays when "Load earlier" fails, says so, and the button tries again', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    render(<CommunityFeed />, { wrapper });
    await screen.findByText('public text');

    failChecks();
    fireEvent.click(screen.getByText('Load earlier'));
    expect(screen.getByText('public text')).toBeInTheDocument();
    await screen.findByText('There was a problem reaching the relays.');
    expect(screen.getByText('public text')).toBeInTheDocument();

    deletionsRefused = new Set();
    relays['wss://a'].events.push({ ...entry(BOB, 50), content: 'older text' });
    fireEvent.click(screen.getByText('Load earlier'));
    await screen.findByText('older text');
    expect(screen.queryByText('There was a problem reaching the relays.')).not.toBeInTheDocument();
  }, 10_000);

  it('drops an entry deleted in this browser, even if the refresh fails', async () => {
    relays['wss://a'].events = [entry(ANN, 100), entry(BOB, 100)];
    const result = await load();
    expect(result.current.data).toHaveLength(2);
    addEntryTombstone(ANN, DAY, 200);
    failChecks();
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data!.map((e) => e.pubkey)).toEqual([BOB]);
  });

  it('is not shown under another month in the calendar', async () => {
    relays['wss://a'].events = [entry(ANN, 100)];
    const { result, rerender } = renderHook(
      ({ until }) => useCommunityGratitude({ limit: 20, since: 0, until }),
      { wrapper, initialProps: { until: 150 } }
    );
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    failChecks();
    rerender({ until: 120 });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});
