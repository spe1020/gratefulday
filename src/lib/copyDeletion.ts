import type { NostrEvent } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';

/** The part of `NPool` this needs. */
interface EventClient {
  event(event: NostrEvent, opts?: { signal?: AbortSignal; relays?: string[] }): Promise<void>;
}

/**
 * Send a deletion to the relays that get deletions only (see
 * `RelayMetadata.deletionRelays`).
 *
 * Call it after a write relay has accepted the deletion. It returns nothing
 * and never throws, so these relays can't be what makes a deletion look done,
 * or failed. Events that aren't deletions are never sent.
 */
export function copyDeletion(
  client: EventClient,
  event: NostrEvent,
  { deletionRelays = [] }: RelayMetadata
): void {
  if (event.kind !== 5) return;
  for (const url of deletionRelays) {
    client
      .event(event, { relays: [url], signal: AbortSignal.timeout(5000) })
      .catch((error) => console.warn(`Deletion not accepted by ${url}:`, error));
  }
}
