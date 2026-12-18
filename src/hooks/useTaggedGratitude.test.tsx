import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

const AUTHOR = 'a'.repeat(64);
let page: NostrEvent[] = [];
let deletions: NostrEvent[] = [];
let checkAnswers = true;

const nostr = {
  query: vi.fn(async () => page),
  async *req(filters: NostrFilter[], opts?: { signal?: AbortSignal }) {
    if (!checkAnswers) {
      await new Promise((resolve) => opts?.signal?.addEventListener('abort', resolve));
      return;
    }
    for (const d of deletions) {
      if (filters.some((f) => f.kinds?.includes(5) && d.tags.some(([n, v]) => n === 'e' && f['#e']?.includes(v)))) {
        yield ['EVENT', 's', d] as const;
      }
    }
    yield ['EOSE', 's'] as const;
  },
};

vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayMetadata: { relays: [{ url: 'wss://one', read: true, write: true }] } },
  }),
}));

import { useTaggedGratitude } from './useTaggedGratitude';

function note(i: number): NostrEvent {
  return {
    id: `n${i}`,
    pubkey: AUTHOR,
    created_at: 1000 - i,
    kind: 1,
    tags: [['t', 'grateful']],
    content: `note ${i}`,
    sig: 's',
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  page = Array.from({ length: 20 }, (_, i) => note(i));
  deletions = [];
  checkAnswers = true;
  nostr.query.mockClear();
});

describe('useTaggedGratitude', () => {
  it('leaves out notes their author deleted', async () => {
    deletions = [{ id: 'del', pubkey: AUTHOR, created_at: 2000, kind: 5, tags: [['e', 'n3']], content: '', sig: 's' }];
    const { result } = renderHook(() => useTaggedGratitude('all'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const shown = result.current.data!.pages[0].events.map((e) => e.id);
    expect(shown).toHaveLength(19);
    expect(shown).not.toContain('n3');
  });

  it('pages on what the relays returned, not what the check left', async () => {
    // The oldest note on a full page is deleted: there's still an older page.
    deletions = [{ id: 'del', pubkey: AUTHOR, created_at: 2000, kind: 5, tags: [['e', 'n19']], content: '', sig: 's' }];
    const { result } = renderHook(() => useTaggedGratitude('all'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data!.pages[0].events).toHaveLength(19);
    expect(result.current.hasNextPage).toBe(true);
    expect(result.current.data!.pages[0].next).toBe(note(19).created_at - 1);
  });

  it('shows no page when the relays don\'t answer the check', async () => {
    checkAnswers = false;
    const { result } = renderHook(() => useTaggedGratitude('all'), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 6000 });
    expect(result.current.data).toBeUndefined();
  });
});
