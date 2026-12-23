import { useCallback } from 'react';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

import { useRelayListGate } from '@/hooks/useRelayListGate';
import { validateGratitudeEntry } from '@/hooks/useGratitudeEntries';
import {
  entryAddress,
  getEntryTombstones,
  mergeTombstones,
  tombstonesFromDeletions,
} from '@/lib/entryTombstones';
import { type EntryBase, hasEntryConflict, toEntryBase } from '@/lib/entryVersion';
import { queryForWrite, readRelayUrls } from '@/lib/relayQuery';

/** Wait at most this long for a majority of read relays before a save or delete. */
const BASE_CHECK_TIMEOUT_MS = 4000;

export interface EntryBaseCheckResult {
  status: 'ok' | 'conflict';
  /**
   * Date of the newest event known for the day, if any: every version found
   * (deleted ones too), every deletion, this browser's own deletion record,
   * and the base itself, since the relays that answered may only hold older
   * copies. Pass it to `nextEntryCreatedAt` to date what replaces it.
   */
  newestAt: number | undefined;
}

/**
 * Returns a function that re-reads one day from relays and reports whether
 * saving over (or deleting) `base` would lose a version written elsewhere. It
 * throws `IncompleteRelayReadError` when too few relays answered: the caller
 * must treat that as unknown and neither save nor delete.
 */
export function useEntryBaseCheck() {
  const { nostr } = useNostr();
  const waitForRelayList = useRelayListGate();

  return useCallback(
    async (pubkey: string, dateString: string, base: EntryBase | null): Promise<EntryBaseCheckResult> => {
      // Read from this account's own relays: "no newer version" on relays
      // it doesn't use would say nothing.
      const { relays, requiredAnswers } = await waitForRelayList(pubkey);
      const events = await queryForWrite(
        nostr,
        readRelayUrls(relays),
        [
          { kinds: [36669], authors: [pubkey], '#d': [dateString], limit: 5 },
          { kinds: [5], authors: [pubkey], '#a': [entryAddress(pubkey, dateString)], limit: 20 },
        ],
        { timeoutMs: BASE_CHECK_TIMEOUT_MS, requiredAnswers }
      );

      const address = entryAddress(pubkey, dateString);
      const deletedAt = mergeTombstones(
        getEntryTombstones(),
        tombstonesFromDeletions(events, pubkey)
      )[address];

      // Every version on relays, readable or not: relays rank them all by date.
      const versions = events.filter(
        (e) =>
          e.kind === 36669 &&
          e.pubkey === pubkey &&
          e.tags.find(([name]) => name === 'd')?.[1] === dateString
      );
      const latest = versions
        .filter(
          (e) => validateGratitudeEntry(e) && (deletedAt === undefined || e.created_at > deletedAt)
        )
        .reduce<NostrEvent | null>(
          (newest, e) => (!newest || e.created_at > newest.created_at ? e : newest),
          null
        );

      const dates = versions.map((e) => e.created_at);
      if (deletedAt !== undefined) dates.push(deletedAt);
      if (base) dates.push(base.created_at);

      return {
        status: hasEntryConflict(base, toEntryBase(latest), deletedAt) ? 'conflict' : 'ok',
        newestAt: dates.length > 0 ? Math.max(...dates) : undefined,
      };
    },
    [nostr, waitForRelayList]
  );
}
