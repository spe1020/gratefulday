import { describe, it, expect, vi, beforeEach } from 'vitest';
import { type ReactNode, useContext } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

// The app's real default list, pool, routing and publish code. Only the
// sockets are simulated: each relay records what it is sent.
const DITTO = 'wss://relay.ditto.pub';
const DAMUS = 'wss://relay.damus.io';
const NOS = 'wss://nos.lol';
const PRIMAL = 'wss://relay.primal.net';
const WINE = 'wss://nostr.wine';
const WRITE_RELAYS = [DAMUS, NOS, PRIMAL, WINE];

let sent: Record<string, NostrEvent[]>;
let stored: Record<string, NostrEvent[]>;
/** Relays that answer no read. */
let silent: Set<string>;
/** Relays that answer reads late, by this many ms. */
let slow: Record<string, number>;
/** Relays that accept no event. */
let refusing: Set<string>;

vi.mock('@nostrify/nostrify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nostrify/nostrify')>()),
  NRelay1: class {
    constructor(private url: string) {}
    async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
      if (silent.has(this.url)) {
        await new Promise((_, reject) => {
          const abort = () => reject(new Error('aborted'));
          if (opts?.signal?.aborted) abort();
          opts?.signal?.addEventListener('abort', abort);
        });
      }
      if (slow[this.url]) await new Promise((r) => setTimeout(r, slow[this.url]));
      for (const e of stored[this.url] ?? []) {
        if (filters.some((f) => f.kinds?.includes(e.kind) && (!f.authors || f.authors.includes(e.pubkey)))) {
          yield ['EVENT', 's', e];
        }
      }
      yield ['EOSE', 's'];
    }
    async event(event: NostrEvent) {
      (sent[this.url] ??= []).push(event);
      if (refusing.has(this.url)) throw new Error('blocked');
    }
    async close() {}
  },
}));

vi.mock('@/lib/relaySend', () => ({
  sendToRelay: async (url: string, event: NostrEvent) => {
    (sent[url] ??= []).push(event);
    return refusing.has(url) ? { status: 'refused', reason: 'blocked' } : { status: 'accepted' };
  },
}));

const ME = 'a'.repeat(64);
const DAY = '2026-12-18';
const signer = {
  signEvent: async (t: object) => ({ ...t, id: `id-${Math.random()}`, pubkey: ME, sig: 's' }),
  // Not encrypted, so the tests can write settings as plain JSON.
  nip44: {
    encrypt: async (_pubkey: string, text: string) => text,
    decrypt: async (_pubkey: string, text: string) => text,
  },
};
vi.mock('@/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: { pubkey: ME, signer } }),
}));
vi.mock('@/hooks/useAuthor', () => ({
  useAuthor: () => ({ data: { metadata: { lud16: 'a@pay.example' }, event: { id: 'profile' } } }),
}));
vi.mock('@/hooks/useNWCContext', () => ({
  useNWC: () => ({ sendPayment: vi.fn(), getActiveConnection: () => null }),
}));
vi.mock('nostr-tools', async (importOriginal) => {
  const real = await importOriginal<typeof import('nostr-tools')>();
  return {
    ...real,
    nip57: { ...real.nip57, getZapEndpoint: async () => 'https://pay.example/callback' },
  };
});
vi.mock('@nostrify/react/login', () => ({ useNostrLogin: () => ({ logins: [{ pubkey: ME }] }) }));

import { AccountRelayProvider } from '@/components/AccountRelayProvider';
import { AppProvider } from '@/components/AppProvider';
import NostrProvider from '@/components/NostrProvider';
import { NostrSync } from '@/components/NostrSync';
import { RelayListContext } from '@/contexts/RelayListContext';
import { useAppContext } from '@/hooks/useAppContext';
import { useDeleteGratitudeEntry } from '@/hooks/useDeleteGratitudeEntry';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useToast } from '@/hooks/useToast';
import { useCommunityGratitude } from '@/hooks/useGratitudeEntries';
import { useTaggedGratitude } from '@/hooks/useTaggedGratitude';
import { useEntryBaseCheck } from '@/hooks/useEntryBaseCheck';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useZaps } from '@/hooks/useZaps';
import { writeAccountRelays } from '@/lib/accountRelays';
import { DEFAULT_RELAYS } from '@/lib/defaultRelays';
import { IncompleteRelayReadError } from '@/lib/relayQuery';

const entry = {
  id: 'entry',
  pubkey: ME,
  kind: 36669,
  created_at: 100,
  content: 'text',
  sig: 's',
  tags: [['d', DAY], ['published_at', '100'], ['day', '352']],
} as NostrEvent;

/** Renders signed in. */
function renderApp<T>(useExtra: () => T) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AppProvider
      storageKey="test:default-relays"
      defaultConfig={{
        theme: 'light',
        relayMetadata: DEFAULT_RELAYS,
        defaultWalletApp: 'none',
        teachingPreferences: {},
      }}
    >
      <QueryClientProvider client={client}>
        <AccountRelayProvider defaultRelays={DEFAULT_RELAYS}>
          <NostrProvider>
            <NostrSync defaultRelays={DEFAULT_RELAYS} />
            {children}
          </NostrProvider>
        </AccountRelayProvider>
      </QueryClientProvider>
    </AppProvider>
  );
  const { result } = renderHook(
    () => ({
      status: useContext(RelayListContext)?.status,
      app: useAppContext(),
      publish: useNostrPublish(),
      remove: useDeleteGratitudeEntry(),
      check: useEntryBaseCheck(),
      zaps: useZaps(entry, null, null),
      extra: useExtra(),
    }),
    { wrapper }
  );
  return result;
}

/** Renders signed in, and waits until the relay list lookup is done. */
async function setup<T = undefined>(useExtra: () => T = () => undefined as T, timeout = 4000) {
  const hook = renderApp(useExtra);
  await waitFor(() => expect(hook.current.status).toBe('resolved'), { timeout });
  return hook;
}

const kindsSentTo = (url: string) => (sent[url] ?? []).map((e) => e.kind);

beforeEach(() => {
  sent = {};
  stored = {};
  silent = new Set();
  slow = {};
  refusing = new Set();
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('default relays: what Ditto is sent', () => {
  it.each([
    ['an entry', 36669],
    ['settings', 30078],
    ['a shared note', 1],
    ['a reaction', 7],
    ['a relay list', 10002],
  ])('%s goes to the write relays, never to Ditto', async (_name, kind) => {
    const hook = await setup();
    await act(async () => {
      await hook.current.publish.mutateAsync({ kind, content: 'x', tags: [], created_at: 1 });
    });
    for (const url of WRITE_RELAYS) expect(kindsSentTo(url)).toEqual([kind]);
    expect(kindsSentTo(DITTO)).toEqual([]);
  });

  it('a deleted day is sent to Ditto as well as the write relays', async () => {
    stored[NOS] = [entry];
    const hook = await setup();
    await act(async () => {
      await hook.current.remove.mutateAsync({ entry });
    });
    for (const url of [...WRITE_RELAYS, DITTO]) expect(kindsSentTo(url)).toEqual([5]);
    expect(sent[DITTO][0]).toEqual(sent[NOS][0]);
    expect(sent[DITTO][0].tags).toContainEqual(['a', `36669:${ME}:${DAY}`]);
  });

  it('so is any other deletion, such as a removed reaction', async () => {
    const hook = await setup();
    await act(async () => {
      await hook.current.publish.mutateAsync({ kind: 5, content: '', tags: [['k', '7']], created_at: 1 });
    });
    expect(kindsSentTo(DITTO)).toEqual([5]);
  });
});

describe('default relays: Ditto never confirms anything', () => {
  it('a deletion fails, and is not sent to Ditto, when every write relay refuses it', async () => {
    refusing = new Set(WRITE_RELAYS);
    const hook = await setup();
    await act(async () => {
      await expect(hook.current.remove.mutateAsync({ entry })).rejects.toThrow();
      await expect(
        hook.current.publish.mutateAsync({ kind: 5, content: '', tags: [], created_at: 1 })
      ).rejects.toThrow();
    });
    expect(kindsSentTo(NOS)).toEqual([5, 5]);
    expect(kindsSentTo(DITTO)).toEqual([]);
  });

  it('a save fails when every write relay refuses it', async () => {
    refusing = new Set(WRITE_RELAYS);
    const hook = await setup();
    await act(async () => {
      await expect(
        hook.current.publish.mutateAsync({ kind: 36669, content: '', tags: [], created_at: 1 })
      ).rejects.toThrow();
    });
    expect(kindsSentTo(DITTO)).toEqual([]);
  });

  it('a deletion still succeeds when Ditto refuses it', async () => {
    refusing = new Set([DITTO]);
    const hook = await setup();
    await act(async () => {
      await hook.current.remove.mutateAsync({ entry });
    });
    expect(kindsSentTo(DITTO)).toEqual([5]);
  });
});

describe('default relays: the check before a save', () => {
  it('passes when only Ditto and two others answer', async () => {
    silent = new Set([DAMUS, WINE]);
    const hook = await setup();
    await expect(hook.current.check(ME, DAY, null)).resolves.toMatchObject({ status: 'ok' });
  }, 15_000);

  it('uses what Ditto holds', async () => {
    silent = new Set([DAMUS, WINE]);
    stored[DITTO] = [entry];
    const hook = await setup();
    await expect(hook.current.check(ME, DAY, null)).resolves.toMatchObject({ status: 'conflict' });
  }, 15_000);

  it('fails when only Ditto and one other answer', async () => {
    const hook = await setup();
    silent = new Set([DAMUS, WINE, PRIMAL]);
    await expect(hook.current.check(ME, DAY, null)).rejects.toBeInstanceOf(IncompleteRelayReadError);
  }, 15_000);
});

const ownList = (tags: string[][]) =>
  ({ id: 'l', pubkey: ME, kind: 10002, created_at: 50, content: '', sig: 's', tags }) as NostrEvent;

/** An own list. With damus and nos.lol silent, a majority of it still answers. */
const OWN_LIST = {
  relays: [DITTO, WINE, PRIMAL, DAMUS, 'wss://mine'].map((url) => ({ url, read: true, write: true })),
  updatedAt: 50,
};

describe('the Community check: two of damus, nos.lol and primal must answer', () => {
  const ANN = 'b'.repeat(64);
  const note = { ...entry, id: 'note', pubkey: ANN, kind: 1, tags: [['t', 'grateful']] };
  const publicDay = { ...entry, id: 'public', pubkey: ANN };
  const privateDay = {
    ...publicDay,
    id: 'private',
    created_at: 200,
    tags: [...publicDay.tags, ['encrypted', 'nip44']],
  };
  const deletedNote = { ...note, id: 'deletion', kind: 5, created_at: 200, tags: [['e', 'note']] };

  const useFeed = () => {
    const { data, isError } = useCommunityGratitude();
    return { shown: data?.map((e) => e.id), isError };
  };
  const useTagged = () => {
    const { data, isError } = useTaggedGratitude();
    return { shown: data?.pages.flatMap((p) => p.events.map((e) => e.id)), isError };
  };

  // The old copy is on primal. Only damus and nos.lol know it was withdrawn.
  const cases = [
    ['an entry since made private', publicDay, privateDay, useFeed],
    ['a deleted note', note, deletedNote, useTagged],
  ] as const;

  describe.each(cases)('%s', (_name, old, change, useList) => {
    beforeEach(() => {
      stored = { [PRIMAL]: [old], [DAMUS]: [change], [NOS]: [change] };
    });

    it('is not shown when damus and nos.lol are silent and Ditto missed the change', async () => {
      silent = new Set([DAMUS, NOS]);
      const hook = renderApp(useList);
      await waitFor(() => expect(hook.current.extra.isError).toBe(true), { timeout: 25_000 });
      expect(hook.current.extra.shown).toBeUndefined();
    }, 30_000);

    it('is checked, and hidden, when only one of the three is silent', async () => {
      silent = new Set([DAMUS]);
      const hook = await setup(useList);
      await waitFor(() => expect(hook.current.extra.shown).toEqual([]), { timeout: 10_000 });
    }, 15_000);

    it("needs only a majority on a person's own list, as before", async () => {
      writeAccountRelays({ [ME]: OWN_LIST });
      silent = new Set([DAMUS, NOS]);
      const hook = await setup(useList);
      await waitFor(() => expect(hook.current.extra.shown).toEqual([old.id]), { timeout: 10_000 });
    }, 15_000);
  });
});

describe('reads before a write: two of damus, nos.lol and primal must answer', () => {
  const base = { id: entry.id, created_at: entry.created_at };
  const newer = { ...entry, id: 'newer', created_at: 200 };
  const dayDeletion = { ...entry, id: 'gone', kind: 5, created_at: 200, tags: [['a', `36669:${ME}:${DAY}`]] };

  describe.each([
    ['a newer version', newer],
    ['a deletion', dayDeletion],
  ])('%s of the day only on damus and nos.lol', (_name, change) => {
    beforeEach(() => {
      stored = { [PRIMAL]: [entry], [DAMUS]: [change], [NOS]: [change] };
    });

    it('blocks the save when both are silent', async () => {
      const hook = await setup();
      silent = new Set([DAMUS, NOS]);
      await expect(hook.current.check(ME, DAY, base)).rejects.toBeInstanceOf(IncompleteRelayReadError);
    }, 10_000);

    it('is found when nos.lol answers 1.5 s after three others', async () => {
      const hook = await setup();
      silent = new Set([DAMUS]);
      slow = { [NOS]: 1500 };
      await expect(hook.current.check(ME, DAY, base)).resolves.toMatchObject({ status: 'conflict', newestAt: 200 });
    }, 10_000);

    it("needs only a majority on a person's own list, as before", async () => {
      writeAccountRelays({ [ME]: OWN_LIST });
      const hook = await setup();
      silent = new Set([DAMUS, NOS]);
      await expect(hook.current.check(ME, DAY, base)).resolves.toMatchObject({ status: 'ok' });
    }, 10_000);
  });

  describe('newer settings only on damus and nos.lol, both silent', () => {
    const settings = (created_at: number) => ({
      ...entry,
      id: `settings-${created_at}`,
      kind: 30078,
      created_at,
      content: JSON.stringify({ privacyDefault: true, celebratedMilestones: [] }),
      tags: [['d', 'gratefulday:settings']],
    });
    const useSettings = () => ({ ...useAppSettings(), toasts: useToast().toasts });

    beforeEach(() => {
      stored = { [PRIMAL]: [settings(100)], [DAMUS]: [settings(200)], [NOS]: [settings(200)] };
    });

    async function change() {
      const hook = await setup(useSettings);
      await waitFor(() => expect(hook.current.extra.isLoading).toBe(false), { timeout: 5000 });
      silent = new Set([DAMUS, NOS]);
      const before = hook.current.extra.settings.privacyDefault;
      act(() => hook.current.extra.updateSettings({ privacyDefault: !before }));
      return hook;
    }

    it('are not written over', async () => {
      const hook = await change();
      await waitFor(
        () => expect(hook.current.extra.toasts[0]?.title).toBe('Privacy default saved on this device'),
        { timeout: 6000 }
      );
      expect(sent).toEqual({});
    }, 15_000);

    it("need only a majority on a person's own list, as before", async () => {
      writeAccountRelays({ [ME]: OWN_LIST });
      await change();
      await waitFor(() => expect(kindsSentTo('wss://mine')).toEqual([30078]), { timeout: 6000 });
    }, 15_000);
  });

  it("doesn't take the defaults for someone whose list is only on damus and nos.lol, both silent", async () => {
    const list = { ...entry, id: 'list', kind: 10002, tags: [['r', 'wss://mine']] };
    stored = { [DAMUS]: [list], [NOS]: [list] };
    silent = new Set([DAMUS, NOS]);
    // They answer again once the first lookup has failed.
    vi.spyOn(console, 'warn').mockImplementation((message) => {
      if (String(message).startsWith('Relay list lookup incomplete')) silent = new Set();
    });
    const hook = await setup(undefined, 15_000);
    expect(hook.current.app.config.relayMetadata.relays.map((r) => r.url)).toEqual(['wss://mine']);
  }, 20_000);
});

describe('where a zap asks for its receipt to be published', () => {
  /** Zaps, and returns the relays named in the request the payment service gets. */
  async function zapRelays() {
    const fetchMock = vi.fn(async (_url: string) => Response.json({ pr: 'lnbc1' }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const hook = await setup();
      await act(() => hook.current.zaps.zap(21, ''));
      const call = fetchMock.mock.calls.find(([url]) => url.startsWith('https://pay.example/callback'));
      const request = JSON.parse(new URL(call![0]).searchParams.get('nostr')!) as NostrEvent;
      expect(request.kind).toBe(9734);
      return request.tags.find(([name]) => name === 'relays')!.slice(1);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it('the write relays, not Ditto, on the defaults', async () => {
    expect((await zapRelays()).sort()).toEqual([...WRITE_RELAYS].sort());
  });

  it('the write relays only, on an own list with a read-only relay', async () => {
    stored[NOS] = [ownList([['r', 'wss://both'], ['r', 'wss://in', 'read'], ['r', 'wss://out', 'write']])];
    expect(await zapRelays()).toEqual(['wss://both', 'wss://out']);
  });

  it('the read relays, on an own list without any write relay', async () => {
    stored[NOS] = [ownList([['r', 'wss://in', 'read'], ['r', 'wss://in2', 'read']])];
    expect(await zapRelays()).toEqual(['wss://in', 'wss://in2']);
  });
});

describe("a person's own relay list", () => {
  it.each([
    ['without Ditto', [['r', 'wss://mine']]],
    ['with Ditto for reading only', [['r', 'wss://mine'], ['r', DITTO, 'read']]],
  ])('%s is used as it is: Ditto is sent no deletions', async (_name, tags) => {
    stored[NOS] = [ownList(tags)];
    const hook = await setup();
    expect(hook.current.app.config.relayMetadata.relays[0].url).toBe('wss://mine');
    expect(hook.current.app.config.relayMetadata.relays).toHaveLength(tags.length);
    await act(async () => {
      await hook.current.remove.mutateAsync({ entry });
    });
    expect(Object.keys(sent)).toEqual(['wss://mine']);
  });
});
