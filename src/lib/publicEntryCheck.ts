/**
 * Checks public entries from other people before they are shown: has the
 * author deleted the day, or saved a newer version of it (perhaps a private
 * one)? The list being shown can't answer that by itself: a relay may have
 * missed the change, and the calendar only asks for entries saved within one
 * month.
 */

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import {
  entryAddress,
  isEntryTombstoned,
  mergeTombstones,
  tombstonesFromDeletions,
} from '@/lib/entryTombstones';
import { queryForWrite, type RelayReqClient, type RequiredAnswers } from '@/lib/relayQuery';

/** Wait at most this long for a majority of the relays to answer one request. */
const CHECK_TIMEOUT_MS = 4000;

/**
 * Size of one request. Relays limit a request's length (nos.lol: 128 KB), how
 * many filters it has and how many results each filter returns. 100 days is
 * about 20 KB.
 */
const DAYS_PER_REQUEST = 100;
const AUTHORS_PER_REQUEST = 9;

/** Requests open at once. Some relays allow 20 in total per connection. */
const PARALLEL_REQUESTS = 5;

const dayOf = (e: NostrEvent) => e.tags.find(([name]) => name === 'd')?.[1] ?? '';

/** Whether relays rank `a` above `b` (NIP-01: the later one, then the lower id). */
function replaces(a: NostrEvent, b: NostrEvent): boolean {
  return a.created_at !== b.created_at ? a.created_at > b.created_at : a.id < b.id;
}

/** Split `entries` by author into requests within the limits above. */
export function toRequests(entries: NostrEvent[]): NostrFilter[][] {
  const requests: Map<string, string[]>[] = [];
  let current = new Map<string, string[]>();
  let count = 0;
  for (const entry of [...entries].sort((a, b) => a.pubkey.localeCompare(b.pubkey))) {
    const isNewAuthor = !current.has(entry.pubkey);
    if (count === DAYS_PER_REQUEST || (isNewAuthor && current.size === AUTHORS_PER_REQUEST)) {
      requests.push(current);
      current = new Map();
      count = 0;
    }
    current.set(entry.pubkey, [...(current.get(entry.pubkey) ?? []), dayOf(entry)]);
    count++;
  }
  if (count > 0) requests.push(current);

  return requests.map((authors) => [
    {
      kinds: [5],
      authors: [...authors.keys()],
      '#a': [...authors].flatMap(([pubkey, days]) => days.map((d) => entryAddress(pubkey, d))),
      limit: 500,
    },
    // One filter per author: authors and days in one filter would also match
    // every other pairing of them, and could run past the result limit.
    ...[...authors].map(([pubkey, days]) => ({
      kinds: [36669],
      authors: [pubkey],
      '#d': days,
      limit: 500,
    })),
  ]);
}

/**
 * The entries that may still be shown, each as the newest version found.
 * Days that were deleted, or whose newest version is private, are left out.
 *
 * `entries` holds one public entry per author and day. Throws
 * `IncompleteRelayReadError` if any request wasn't answered by a majority of
 * `relays`, and by any `requiredAnswers`: "couldn't ask" must never be read as "nothing changed".
 */
export async function checkPublicEntries(
  client: RelayReqClient,
  relays: string[],
  entries: NostrEvent[],
  isValid: (event: NostrEvent) => boolean,
  signal: AbortSignal,
  requiredAnswers?: RequiredAnswers
): Promise<NostrEvent[]> {
  const requests = toRequests(entries);
  const events: NostrEvent[] = [];
  for (let i = 0; i < requests.length; i += PARALLEL_REQUESTS) {
    const answers = await Promise.all(
      requests
        .slice(i, i + PARALLEL_REQUESTS)
        .map((filters) =>
          queryForWrite(client, relays, filters, {
            timeoutMs: CHECK_TIMEOUT_MS,
            signal,
            requiredAnswers,
          })
        )
    );
    events.push(...answers.flat());
  }

  // Each deletion counts only for entries of the author who signed it.
  const deletions = mergeTombstones(...events.map((e) => tombstonesFromDeletions([e], e.pubkey)));

  const newest = new Map(entries.map((e) => [entryAddress(e.pubkey, dayOf(e)), e]));
  for (const event of events) {
    if (event.kind !== 36669 || (!isPrivate(event) && !isValid(event))) continue;
    const address = entryAddress(event.pubkey, dayOf(event));
    const known = newest.get(address);
    if (known && replaces(event, known)) newest.set(address, event);
  }

  return [...newest.values()].filter((e) => !isPrivate(e) && !isEntryTombstoned(e, deletions));
}

function isPrivate(event: NostrEvent): boolean {
  return event.tags.some(([name]) => name === 'encrypted');
}
