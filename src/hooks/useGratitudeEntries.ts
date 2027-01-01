import { useRef } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useAppContext } from '@/hooks/useAppContext';
import { getDayRecord, getDayRecords, withDayChanges } from '@/lib/dayOutbox';
import { checkPublicEntries } from '@/lib/publicEntryCheck';
import { readRelayUrls } from '@/lib/relayQuery';
import { dedupeEntriesByDTag } from '@/lib/streakUtils';
import {
  entryAddress,
  getEntryTombstones,
  isEntryTombstoned,
  mergeTombstones,
  tombstonesFromDeletions,
} from '@/lib/entryTombstones';

/**
 * Hook to fetch all gratitude entries for a specific user.
 *
 * Results are validated, filtered against deletion tombstones (local ones and
 * the user's own kind 5 deletions, so a delete made on another device or
 * client hides here too), and deduped latest-wins per `d` tag, so consumers
 * never depend on relay-side replacement or deletion behavior.
 */
export function useGratitudeEntries(pubkey: string | undefined) {
  const { nostr } = useNostr();

  return useQuery({
    queryKey: ['gratitude-entries', pubkey],
    queryFn: async (c) => {
      if (!pubkey) return [];

      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(3000)]);
      const found = await nostr.query(
        [
          {
            kinds: [36669],
            authors: [pubkey],
            // Over-fetch past one year of days to tolerate transient
            // duplicates from relays that don't replace addressable events.
            limit: 500,
          },
          // The user's own deletions (NIP-09). Not filtered on `#k`: other
          // clients may omit it. Like the day view (which filters on `#a`),
          // a deletion counts only through its `a` coordinate, applied below.
          { kinds: [5], authors: [pubkey], limit: 500 },
        ],
        { signal }
      );
      // What is still being sent from here counts, even if no relay has it.
      const events = withDayChanges(found, getDayRecords(pubkey));

      const tombstones = mergeTombstones(
        getEntryTombstones(),
        tombstonesFromDeletions(events, pubkey)
      );
      return dedupeEntriesByDTag(
        events.filter(
          (e) =>
            isAuthoredBy(e, pubkey) &&
            validateGratitudeEntry(e) &&
            !isEntryTombstoned(e, tombstones)
        )
      );
    },
    enabled: !!pubkey,
  });
}

/**
 * Hook to fetch a specific gratitude entry for a user and date.
 *
 * A copy already loaded (or just saved here) is only replaced by one at least
 * as new, or removed by a deletion: relays that haven't caught up may answer
 * with an older version, or none.
 */
export function useGratitudeEntry(pubkey: string | undefined, dateString: string) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const queryKey = ['gratitude-entry', pubkey, dateString];

  return useQuery({
    queryKey,
    queryFn: async (c) => {
      if (!pubkey || !dateString) return null;

      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(1500)]);
      const found = await nostr.query(
        [
          {
            kinds: [36669],
            authors: [pubkey],
            '#d': [dateString],
            // Tolerate stale duplicates from non-replacing relays; the
            // newest version wins below.
            limit: 5,
          },
          // The user's own deletions of this day (NIP-09).
          { kinds: [5], authors: [pubkey], '#a': [entryAddress(pubkey, dateString)], limit: 20 },
        ],
        { signal }
      );

      // The loaded copy goes last, so a relay's copy wins a tie, as in the check
      // before a save. What is still being sent from here counts as well.
      const loaded = queryClient.getQueryData<NostrEvent | null>(queryKey);
      const record = getDayRecord(pubkey, dateString);
      const events = withDayChanges(loaded ? [...found, loaded] : found, record ? [record] : []);
      const tombstones = mergeTombstones(
        getEntryTombstones(),
        tombstonesFromDeletions(events, pubkey)
      );
      const candidates = events.filter(
        (e) =>
          isAuthoredBy(e, pubkey) &&
          validateGratitudeEntry(e) &&
          !isEntryTombstoned(e, tombstones)
      );

      return candidates.reduce<NostrEvent | null>(
        (newest, e) => (!newest || e.created_at > newest.created_at ? e : newest),
        null
      );
    },
    enabled: !!pubkey && !!dateString,
  });
}

/** Options for {@link useCommunityGratitude}. */
export interface CommunityGratitudeOptions {
  /** Max visible entries after filtering/dedup. */
  limit?: number;
  /** Fetch-only lower bound on `created_at` (unix seconds). Never used for day attribution. */
  since?: number;
  /** Fetch-only upper bound on `created_at` (unix seconds). Never used for day attribution. */
  until?: number;
}

/**
 * Hook to fetch recent community gratitude entries.
 *
 * Accepts either a bare `limit` (the feed's original call) or an options object
 * for wider, time-bounded windows (calendar/galaxy). `since`/`until` are FETCH
 * hints only — they bound `created_at`, never which day an entry belongs to
 * (that is always the `d` tag, applied downstream by consumers).
 *
 * The feed path (`useCommunityGratitude(20)`) produces a byte-identical entry
 * filter and React Query key to preserve its cache and behavior.
 *
 * Every entry is then checked for a deletion or a newer, perhaps private,
 * version (see `checkPublicEntries`), because a relay that missed the change
 * keeps serving the old copy. If too few relays answer, the query fails with
 * `IncompleteRelayReadError`: a deleted or private reflection must not be
 * shown just because we couldn't ask.
 *
 * A list that was already checked stays when a refresh fails, and in the feed
 * also while, or if, loading a longer one fails. Entries deleted in this
 * browser are always left out.
 */
export function useCommunityGratitude(
  options: number | CommunityGratitudeOptions = 20
) {
  const { nostr } = useNostr();
  const { config } = useAppContext();

  const { limit = 20, since, until } =
    typeof options === 'number' ? { limit: options } : options;

  // Keep the feed's key exactly `['community-gratitude', limit]`; only widen it
  // when bounds are present so bounded windows don't collide with the feed cache.
  const isFeed = since === undefined && until === undefined;
  const queryKey = isFeed
    ? ['community-gratitude', limit]
    : ['community-gratitude', limit, since ?? null, until ?? null];

  const query = useQuery({
    queryKey,
    // Only for the feed: the calendar must not show one month under another.
    placeholderData: isFeed ? keepPreviousData : undefined,
    // Each try can take several seconds, and the feed waits for it.
    retry: 1,
    queryFn: async (c) => {
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(3000)]);
      const filter: {
        kinds: number[];
        limit: number;
        since?: number;
        until?: number;
      } = {
        kinds: [36669],
        // Over-fetch: validation, encrypted-entry exclusion, and dedup
        // below shrink the result, and the feed should stay full.
        limit: limit * 2,
      };
      if (since !== undefined) filter.since = since;
      if (until !== undefined) filter.until = until;

      const events = await nostr.query([filter], { signal });

      // Encrypted entries are personal — their ciphertext must never render
      // in the community feed.
      const tombstones = getEntryTombstones();
      const visible = events.filter(
        (e) =>
          validateGratitudeEntry(e) &&
          !isEntryTombstoned(e, tombstones) &&
          !e.tags.some(([name]) => name === 'encrypted')
      );

      // Latest-wins per author + d tag.
      const byAddress = new Map<string, NostrEvent>();
      for (const event of visible) {
        const dTag = event.tags.find(([name]) => name === 'd')?.[1];
        const address = `${event.pubkey}:${dTag}`;
        const existing = byAddress.get(address);
        if (!existing || event.created_at > existing.created_at) {
          byAddress.set(address, event);
        }
      }

      const current = await checkPublicEntries(
        nostr,
        readRelayUrls(config.relayMetadata.relays),
        [...byAddress.values()],
        validateGratitudeEntry,
        c.signal,
        config.relayMetadata.requiredAnswers
      );

      return current
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, limit);
    },
  });

  // `placeholderData` stops applying once a longer list fails to load, so the
  // feed keeps the last list itself.
  const lastFeed = useRef<NostrEvent[] | undefined>(undefined);
  if (isFeed && query.data) lastFeed.current = query.data;
  const entries = query.data ?? (isFeed ? lastFeed.current : undefined);

  return {
    // Filtered on every render, not only when loading: a list kept after a
    // failed refresh may still hold an entry deleted here since.
    data: entries && withoutLocallyDeleted(entries),
    isLoading: query.isLoading,
    isError: query.isError,
    isRefetching: query.isRefetching,
    /** A longer feed is loading; `data` is still the shorter one. */
    isLoadingMore: query.isPlaceholderData,
    refetch: query.refetch,
  };
}

/** Leave out entries deleted in this browser. Same array when there are none. */
function withoutLocallyDeleted(events: NostrEvent[]): NostrEvent[] {
  const tombstones = getEntryTombstones();
  const isDeleted = (e: NostrEvent) => isEntryTombstoned(e, tombstones);
  return events.some(isDeleted) ? events.filter((e) => !isDeleted(e)) : events;
}

/**
 * Whether `event` was signed by `pubkey`. The relay layer has already checked
 * the signature, so this ties a journal entry to the account it was asked
 * for: an entry from any other author never appears in that account's
 * journal, even if a relay returns one for an `authors` filter it ignored.
 */
function isAuthoredBy(event: NostrEvent, pubkey: string): boolean {
  return event.pubkey === pubkey;
}

/**
 * Validate a gratitude entry event
 */
export function validateGratitudeEntry(event: NostrEvent): boolean {
  // Check if it's the correct kind
  if (event.kind !== 36669) return false;

  // Check for required tags
  const dTag = event.tags.find(([name]) => name === 'd')?.[1];
  const dayTag = event.tags.find(([name]) => name === 'day')?.[1];
  const publishedAtTag = event.tags.find(([name]) => name === 'published_at')?.[1];

  if (!dTag || !dayTag || !publishedAtTag) return false;

  // Validate date format (YYYY-MM-DD)
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(dTag)) return false;

  // Validate day is a number
  const day = parseInt(dayTag);
  if (isNaN(day) || day < 1 || day > 366) return false;

  // Validate published_at is a number
  const publishedAt = parseInt(publishedAtTag);
  if (isNaN(publishedAt) || publishedAt <= 0) return false;

  return true;
}
