import type { RelayMetadata } from '@/contexts/AppContext';

/**
 * The relays used by anyone without a relay list of their own.
 *
 * Ditto is read, and is sent deletions, but nothing else: no entries, no
 * settings. It picks up copies of most entries from elsewhere, so without the
 * deletions it would keep serving days their author has deleted.
 */
export const DEFAULT_RELAYS: RelayMetadata = {
  relays: [
    { url: 'wss://relay.damus.io', read: true, write: true },
    { url: 'wss://relay.ditto.pub', read: true, write: false },
    { url: 'wss://nos.lol', read: true, write: true },
    { url: 'wss://relay.primal.net', read: true, write: true },
    { url: 'wss://nostr.wine', read: true, write: true },
  ],
  deletionRelays: ['wss://relay.ditto.pub'],
  // Ditto isn't sent entries, and nostr.wine only takes them from paid
  // accounts, so those two plus one other could all have missed a change.
  requiredAnswers: {
    from: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'],
    atLeast: 2,
  },
  updatedAt: 0,
};
