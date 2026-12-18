import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useEntryBaseCheck } from '@/hooks/useEntryBaseCheck';
import { signWithTimeout } from '@/hooks/useNostrPublish';
import { useAssertStillActive, useRelayListGate } from '@/hooks/useRelayListGate';
import { copyDeletion } from '@/lib/copyDeletion';
import { addEntryTombstone, entryAddress } from '@/lib/entryTombstones';
import {
  type EntryBase,
  EntryChangedElsewhereError,
  nextEntryCreatedAt,
  toEntryBase,
} from '@/lib/entryVersion';
import { unlinkWisdomReflections } from '@/lib/wisdomStore';

export interface DeleteEntryInput {
  entry: NostrEvent;
  /**
   * The version on screen, when it isn't `entry`: after a save in the same
   * window it is the event just saved. Defaults to `entry`.
   */
  base?: EntryBase | null;
}

/**
 * Request deletion of a gratitude entry via NIP-09 (kind 5).
 *
 * Like a save, it first re-reads the day. It sends nothing, and throws, when
 * the day changed elsewhere (`EntryChangedElsewhereError`), too few relays
 * answered (`IncompleteRelayReadError`), or the day's newest event is dated
 * too far ahead (`EntryDateTooFarAheadError`), or the signer doesn't answer
 * (`SignerTimeoutError`).
 *
 * Deletion on Nostr is a request — most relays honor it, but it is
 * best-effort. On success the entry is evicted from both query caches and a
 * local tombstone is recorded so slow relays can't resurrect it on refetch.
 */
export function useDeleteGratitudeEntry() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const checkEntryBase = useEntryBaseCheck();
  const waitForRelayList = useRelayListGate();
  const assertStillActive = useAssertStillActive();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ entry, base }: DeleteEntryInput) => {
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

      // Also waits, as every publish must, until this account's relay list is
      // known.
      const { status, newestAt } = await checkEntryBase(
        user.pubkey,
        dateString,
        base ?? toEntryBase(entry)
      );
      if (status === 'conflict') throw new EntryChangedElsewhereError();

      const relayList = await waitForRelayList(user.pubkey);
      const deletion = await signWithTimeout(user.signer, {
        kind: 5,
        content: 'Deleted gratitude entry',
        tags: [
          ['a', entryAddress(user.pubkey, dateString)],
          ['e', entry.id],
          ['k', '36669'],
        ],
        created_at: nextEntryCreatedAt(newestAt),
      });

      // As for every publish: not if another account became active meanwhile.
      assertStillActive(user.pubkey);

      await nostr.event(deletion, { signal: AbortSignal.timeout(5000) });
      copyDeletion(nostr, deletion, relayList);

      return { deletion, dateString };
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
