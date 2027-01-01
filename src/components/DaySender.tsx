import { useContext, useEffect } from 'react';
import { useNostr } from '@nostrify/react';
import { useQueryClient } from '@tanstack/react-query';

import { RelayListContext } from '@/contexts/RelayListContext';
import { RELAY_LIST_WAIT_MS } from '@/hooks/useRelayListGate';
import { startDaySender } from '@/lib/daySender';

/**
 * Keeps sending the signed-in account's saves and deletions that not enough
 * relays have yet, while the page is open. Another account's wait until it
 * signs in again.
 */
export function DaySender() {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const relayList = useContext(RelayListContext);
  const pubkey = relayList?.activePubkey;
  const isResolved = relayList?.status === 'resolved';
  const waitForRelayList = relayList?.waitForRelayList;
  const isActive = relayList?.isActive;

  useEffect(() => {
    if (!pubkey || !isResolved || !waitForRelayList || !isActive) return;
    return startDaySender({
      client: nostr,
      pubkey,
      relayList: () => waitForRelayList(pubkey, AbortSignal.timeout(RELAY_LIST_WAIT_MS)),
      isActive: () => isActive(pubkey),
      onChangedElsewhere: (dateString) => {
        queryClient.invalidateQueries({ queryKey: ['gratitude-entries', pubkey] });
        // Not refetched right away: it feeds the day's editor, which may be open.
        queryClient.invalidateQueries({ queryKey: ['gratitude-entry', pubkey, dateString], refetchType: 'none' });
      },
    });
  }, [nostr, queryClient, pubkey, isResolved, waitForRelayList, isActive]);

  return null;
}
