import { useNostr } from '@nostrify/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { useAppContext } from '@/hooks/useAppContext';
import { TAGGED_HASHTAGS } from '@/lib/taggedFeedUtils';
import { checkTaggedNotes } from '@/lib/taggedNoteCheck';
import { readRelayUrls } from '@/lib/relayQuery';

// TAGGED_HASHTAGS lives in taggedFeedUtils (the single source of truth shared
// by root + reply qualification); re-exported here for existing importers.
export { TAGGED_HASHTAGS };

/** Which hashtag(s) to surface: every tag ('all') or a single one. */
export type TaggedFilter = 'all' | (typeof TAGGED_HASHTAGS)[number];

const PAGE_SIZE = 20;

/** One page: the notes that may be shown, and where the next page starts. */
export interface TaggedPage {
  events: NostrEvent[];
  /** `until` for the next page, or undefined when there's nothing older. */
  next: number | undefined;
}

function tagsForFilter(filter: TaggedFilter): string[] {
  return filter === 'all' ? [...TAGGED_HASHTAGS] : [filter];
}

/**
 * Fetch open-network kind 1 notes carrying any of `TAGGED_HASHTAGS`.
 *
 * Unlike the kind-36669 community journal, this inherits arbitrary public
 * Nostr content. Notes are newest-first; `until`-based pagination loads older
 * pages (one relay round trip per page, no re-fetch of earlier pages). Callers
 * should dedup the flattened pages by event id — relays can resend across
 * page boundaries.
 *
 * Each page is checked before it's shown (`checkTaggedNotes`): notes their
 * author deleted, and website shares whose day was later deleted or made
 * Private, are left out. If too few relays answer that check, the page fails
 * rather than show notes it couldn't check.
 */
export function useTaggedGratitude(filter: TaggedFilter = 'all') {
  const { nostr } = useNostr();
  const { config } = useAppContext();

  return useInfiniteQuery({
    queryKey: ['tagged-gratitude', filter],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal: querySignal }) => {
      const signal = AbortSignal.any([querySignal, AbortSignal.timeout(3000)]);
      const filterObj: {
        kinds: number[];
        '#t': string[];
        limit: number;
        until?: number;
      } = {
        kinds: [1],
        '#t': tagsForFilter(filter),
        limit: PAGE_SIZE,
      };
      if (pageParam !== undefined) filterObj.until = pageParam;

      const events = (await nostr.query([filterObj], { signal })).sort(
        (a, b) => b.created_at - a.created_at
      );
      // Pagination follows what the relays returned, before the check removes
      // anything. A short page means the relay has nothing older to give.
      const next =
        events.length < PAGE_SIZE ? undefined : events[events.length - 1].created_at - 1;
      const shown = await checkTaggedNotes(
        nostr,
        readRelayUrls(config.relayMetadata.relays),
        events,
        querySignal,
        config.relayMetadata.requiredAnswers
      );
      return { events: shown, next } satisfies TaggedPage;
    },
    getNextPageParam: (lastPage: TaggedPage) => lastPage.next,
  });
}
