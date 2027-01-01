/**
 * When a save or deletion of a day is confirmed, and what may be sent again.
 * The one rule behind all of it: a retry never sends anything out of date, and
 * never erases (or brings back) something the person hasn't seen.
 */

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';
import { validateGratitudeEntry } from '@/hooks/useGratitudeEntries';
import type { DayChange } from '@/lib/dayOutbox';
import { entryAddress, tombstonesFromDeletions } from '@/lib/entryTombstones';
import { hasReadQuorum, readRelayUrls } from '@/lib/relayQuery';

/** The account's relay list has nowhere to send a day. */
export class NoWriteRelaysError extends Error {
  constructor() {
    super('No relay to save to');
    this.name = 'NoWriteRelaysError';
  }
}

/** One spelling per relay, so the same relay never counts twice. */
export function relayKey(url: string): string {
  try {
    const { protocol, host, pathname, search } = new URL(url);
    return `${protocol}//${host}${pathname.replace(/\/+$/, '')}${search}`;
  } catch {
    return url.trim();
  }
}

function uniqueRelays(urls: string[]): string[] {
  return [...new Map(urls.map((url) => [relayKey(url), url])).values()];
}

/** The relays a day is sent to, each once. */
export function writeRelayUrls({ relays }: RelayMetadata): string[] {
  return uniqueRelays(relays.filter((relay) => relay.write).map((relay) => relay.url));
}

/**
 * Two relays have it: two of the main ones on the app's default list, any two
 * write relays on a person's own list, or the only one there is.
 */
export function isConfirmed(accepted: string[], list: RelayMetadata): boolean {
  const writes = writeRelayUrls(list).map(relayKey);
  const main = list.requiredAnswers?.from.map(relayKey);
  const counted = main ? writes.filter((relay) => main.includes(relay)) : writes;
  return counted.length > 0 && counted.filter((relay) => accepted.includes(relay)).length >= Math.min(2, counted.length);
}

export function dayFilters(pubkey: string, dateString: string): NostrFilter[] {
  return [
    { kinds: [36669], authors: [pubkey], '#d': [dateString], limit: 5 },
    { kinds: [5], authors: [pubkey], '#a': [entryAddress(pubkey, dateString)], limit: 20 },
  ];
}

/**
 * Which relays to read before a retry, and when enough have answered. On the
 * default list that's the same as before a save. On a person's own list, a
 * change confirmed on two relays could be missed by a majority, so the write
 * relays are asked as well and only one of them may stay silent.
 */
export function retryRead(list: RelayMetadata): {
  relays: string[];
  isEnough?: (answered: ReadonlySet<string>) => boolean;
} {
  const reads = uniqueRelays(readRelayUrls(list.relays));
  if (list.requiredAnswers) return { relays: reads };
  const writes = writeRelayUrls(list);
  const relays = uniqueRelays([...reads, ...writes]);
  return {
    relays,
    isEnough: (answered) => {
      const keys = new Set([...answered].map(relayKey));
      const count = (urls: string[]) => urls.filter((url) => keys.has(relayKey(url))).length;
      return (
        (reads.length === 0 || hasReadQuorum(count(reads), reads.length)) &&
        count(writes) >= Math.max(1, writes.length - 1)
      );
    },
  };
}

export type Verdict =
  | { action: 'send' }
  /** Something newer replaced it. */
  | { action: 'drop' }
  /** Another device did something this browser never showed. */
  | { action: 'stop'; other: NostrEvent };

const newest = (events: NostrEvent[]) =>
  events.reduce<NostrEvent | undefined>((a, b) => (!a || b.created_at > a.created_at ? b : a), undefined);

/** What a fresh read of the day says about a change that is still waiting. */
export function judgeDayChange(change: DayChange, events: NostrEvent[], dateString: string): Verdict {
  const { event, kind, base, deletedBefore } = change;
  const { pubkey, created_at: date } = event;
  const address = entryAddress(pubkey, dateString);
  const others = events.filter((e) => e.pubkey === pubkey && e.id !== event.id);
  const entries = others.filter(
    (e) => e.kind === 36669 && e.tags.find(([name]) => name === 'd')?.[1] === dateString
  );
  const deletions = others.filter((e) => tombstonesFromDeletions([e], pubkey)[address] !== undefined);
  const isSave = kind !== 'deletion';

  if (entries.some((e) => e.created_at >= date)) return { action: 'drop' };
  if (isSave && deletions.some((e) => e.created_at >= date)) return { action: 'drop' };

  const known = new Set(change.known);
  const isUnseen = (e: NostrEvent) => !known.has(e.id) && e.id !== base?.id;

  const deletion = newest(deletions.filter(isUnseen));
  const deletedAt = Math.max(deletedBefore ?? -Infinity, ...deletions.map((e) => e.created_at));
  const entry = newest(
    entries.filter(
      (e) =>
        isUnseen(e) &&
        validateGratitudeEntry(e) &&
        e.created_at > deletedAt &&
        (!base || e.created_at >= base.created_at)
    )
  );
  if (entry) return { action: 'stop', other: entry };
  // The day was deleted after the version this save started from.
  if (isSave && base && deletion && deletion.created_at >= base.created_at) {
    return { action: 'stop', other: deletion };
  }
  return { action: 'send' };
}
