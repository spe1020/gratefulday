import { useCallback } from 'react';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

import { useRelayListGate } from '@/hooks/useRelayListGate';
import { validateGratitudeEntry } from '@/hooks/useGratitudeEntries';
import { getDayRecord, stopDayChange, stoppedChange, withDayChanges } from '@/lib/dayOutbox';
import { dayFilters, judgeDayChange } from '@/lib/dayRules';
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
  /** Newest deletion known for the day, if any. */
  deletedAt: number | undefined;
  /** Ids of every event read: the save or deletion is made knowing them. */
  known: string[];
}

/**
 * Returns a function that re-reads one day from relays and reports whether
 * saving over (or deleting) `base` would lose a version written elsewhere. It
 * throws `IncompleteRelayReadError` when too few relays answered: the caller
 * must treat that as unknown and neither save nor delete.
 *
 * Changes of this day that are still being sent count as part of it, even if no
 * relay that answered has them. If one of them was made without seeing what
 * another device did, it is stopped here, and that is a conflict too. A day
 * with a stopped change stays in conflict until the person chooses a version:
 * `choosing` is the id of the stopped change that `base` was shown beside.
 */
export function useEntryBaseCheck() {
  const { nostr } = useNostr();
  const waitForRelayList = useRelayListGate();

  return useCallback(
    async (
      pubkey: string,
      dateString: string,
      base: EntryBase | null,
      choosing?: string
    ): Promise<EntryBaseCheckResult> => {
      // Read from this account's own relays: "no newer version" on relays
      // it doesn't use would say nothing.
      const { relays, requiredAnswers } = await waitForRelayList(pubkey);
      const read = await queryForWrite(nostr, readRelayUrls(relays), dayFilters(pubkey, dateString), {
        timeoutMs: BASE_CHECK_TIMEOUT_MS,
        requiredAnswers,
      });

      for (const change of getDayRecord(pubkey, dateString)?.changes ?? []) {
        if (change.state === 'stopped') continue;
        const verdict = judgeDayChange(change, read, dateString);
        if (verdict.action === 'stop') stopDayChange(pubkey, dateString, change.event.id, verdict.other);
      }
      const record = getDayRecord(pubkey, dateString);
      const events = withDayChanges(read, record ? [record] : []);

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

      // Everything counts here, also what this browser stopped sending or no
      // longer has the text of: some relay may have it.
      const dates = [...read, ...events, ...(record?.changes.map((change) => change.event) ?? []), ...(record?.erased ?? [])]
        .filter((e) => !('pubkey' in e) || e.pubkey === pubkey)
        .map((e) => e.created_at);
      if (deletedAt !== undefined) dates.push(deletedAt);
      if (base) dates.push(base.created_at);

      return {
        status:
          stoppedChange(record)?.event.id !== choosing || hasEntryConflict(base, toEntryBase(latest), deletedAt)
            ? 'conflict'
            : 'ok',
        newestAt: dates.length > 0 ? Math.max(...dates) : undefined,
        deletedAt,
        known: read.map((e) => e.id),
      };
    },
    [nostr, waitForRelayList]
  );
}
