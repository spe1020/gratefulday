import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useEntryBaseCheck } from '@/hooks/useEntryBaseCheck';
import { useDayPublish } from '@/hooks/useDayPublish';
import { lockDay, stopDaySends } from '@/lib/dayLock';
import { addEntryTombstone, entryAddress } from '@/lib/entryTombstones';
import {
  type EntryBase,
  EntryChangedElsewhereError,
  nextEntryCreatedAt,
  toEntryBase,
} from '@/lib/entryVersion';
import { isEncryptedEntry } from '@/lib/privacyUtils';
import { unlinkWisdomReflections } from '@/lib/wisdomStore';

export interface DeleteEntryInput {
  entry: NostrEvent;
  /**
   * The version on screen, when it isn't `entry`: after a save in the same
   * window it is the event just saved. Defaults to `entry`. Null when the day
   * is already deleted elsewhere, and this only settles it.
   */
  base?: EntryBase | null;
  /** Whether that version is public. Defaults to what `entry` is. */
  basePublic?: boolean;
  /** The stopped change this delete settles (see `useEntryBaseCheck`). */
  choosing?: string;
}

/**
 * Request deletion of a gratitude entry via NIP-09 (kind 5).
 *
 * Like a save, it first re-reads the day. It sends nothing, and throws, when
 * the day changed elsewhere (`EntryChangedElsewhereError`), too few relays
 * answered (`IncompleteRelayReadError`), or the day's newest event is dated
 * too far ahead (`EntryDateTooFarAheadError`), or the signer doesn't answer
 * (`SignerTimeoutError`), or there is no relay to send to
 * (`NoWriteRelaysError`).
 *
 * It resolves once enough relays have the deletion, or every relay had its
 * time; `status` says how far it got (see `useDayPublish`).
 *
 * Deletion on Nostr is a request — most relays honor it, but it is
 * best-effort. On success the entry is evicted from both query caches and a
 * local tombstone is recorded so slow relays can't resurrect it on refetch.
 */
export function useDeleteGratitudeEntry() {
  const { user } = useCurrentUser();
  const checkEntryBase = useEntryBaseCheck();
  const publishDay = useDayPublish();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ entry, base, basePublic, choosing }: DeleteEntryInput) => {
      if (!user) {
        throw new Error('User is not logged in');
      }
      if (entry.pubkey !== user.pubkey) {
        throw new Error('Cannot delete an entry you do not own');
      }

      const dateString = entry.tags.find(([name]) => name === 'd')?.[1];
      if (!dateString) {
        throw new Error('Entry has no date tag');
      }

      const startedFrom = base === undefined ? toEntryBase(entry) : base;
      stopDaySends(user.pubkey, dateString);
      const unlock = await lockDay(user.pubkey, dateString);
      let check: Awaited<ReturnType<typeof checkEntryBase>>;
      try {
        // Also waits, as every publish must, until this account's relay list
        // is known.
        check = await checkEntryBase(user.pubkey, dateString, startedFrom, choosing);
        if (check.status === 'conflict') throw new EntryChangedElsewhereError();
      } catch (error) {
        unlock();
        throw error;
      }

      const { event: deletion, status, wasPublic } = await publishDay({
        dateString,
        kind: 'deletion',
        base: startedFrom,
        basePublic: basePublic ?? !isEncryptedEntry(entry),
        deletedBefore: check.deletedAt,
        known: check.known,
        unlock,
        build: async () => ({
          kind: 5,
          content: 'Deleted gratitude entry',
          tags: [
            ['a', entryAddress(user.pubkey, dateString)],
            ['e', entry.id],
            ['k', '36669'],
          ],
          created_at: nextEntryCreatedAt(check.newestAt),
        }),
      });

      return { deletion, dateString, status, wasPublic };
    },
    onSuccess: ({ deletion, dateString }) => {
      if (!user) return;

      addEntryTombstone(user.pubkey, dateString, deletion.created_at);
      unlinkWisdomReflections(user.pubkey, dateString);

      // Evict from both caches directly — invalidating would refetch from
      // relays that may not have processed the deletion request yet.
      queryClient.setQueryData<NostrEvent[]>(
        ['gratitude-entries', user.pubkey],
        (entries) =>
          entries?.filter(
            (e) => e.tags.find(([name]) => name === 'd')?.[1] !== dateString
          )
      );
      queryClient.setQueryData(['gratitude-entry', user.pubkey, dateString], null);
    },
    onError: (error) => {
      console.error('Failed to request entry deletion:', error);
    },
  });
}
