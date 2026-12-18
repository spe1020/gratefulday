/**
 * Checks tagged kind 1 notes from other people before they are shown:
 *
 * - Has the author deleted the note (NIP-09, by `e` tag)?
 * - For a note made by Grateful Day's "Share" on the website, which names its
 *   day with a `d` tag: has the author since deleted that day, or made it
 *   Private?
 *
 * Shares from the iPhone app carry only the day of the year (`day`), not the
 * year, so they can't be tied to one day and are checked for the first case
 * only.
 */

import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { entryAddress, isEntryTombstoned, tombstonesFromDeletions } from '@/lib/entryTombstones';
import { toRequests } from '@/lib/publicEntryCheck';
import { queryForWrite, type RelayReqClient, type RequiredAnswers } from '@/lib/relayQuery';

const CHECK_TIMEOUT_MS = 4000;
const NOTES_PER_REQUEST = 100;
const PARALLEL_REQUESTS = 5;

const tagValue = (e: NostrEvent, name: string) => e.tags.find(([n]) => n === name)?.[1];

/**
 * The day a website share names, or undefined. Only notes tagged
 * `gratefulday` count, so another app's kind 1 `d` tag is never read as one
 * of our days.
 */
export function sharedNoteDate(note: NostrEvent): string | undefined {
  if (!note.tags.some(([n, v]) => n === 't' && v === 'gratefulday')) return undefined;
  const d = tagValue(note, 'd');
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined;
}

/** Kind 5 lookups by `e` tag, at most NOTES_PER_REQUEST notes each. */
function noteDeletionRequests(notes: NostrEvent[]): NostrFilter[][] {
  const requests: NostrFilter[][] = [];
  for (let i = 0; i < notes.length; i += NOTES_PER_REQUEST) {
    const chunk = notes.slice(i, i + NOTES_PER_REQUEST);
    requests.push([
      {
        kinds: [5],
        authors: [...new Set(chunk.map((n) => n.pubkey))],
        '#e': chunk.map((n) => n.id),
        limit: 500,
      },
    ]);
  }
  return requests;
}

/** Ids of `notes` that a kind 5 signed by the note's own author deletes. */
export function deletedNoteIds(notes: NostrEvent[], events: NostrEvent[]): Set<string> {
  const authorOf = new Map(notes.map((n) => [n.id, n.pubkey]));
  const deleted = new Set<string>();
  for (const event of events) {
    if (event.kind !== 5) continue;
    for (const [name, value] of event.tags) {
      if (name === 'e' && authorOf.get(value) === event.pubkey) deleted.add(value);
    }
  }
  return deleted;
}

/**
 * Whether the day a share names was deleted or made Private after the note
 * was posted. `events` are the author's kind 36669 versions and kind 5
 * deletions found for that day.
 *
 * A Share saves the day first and posts the note second, so a Private save at
 * or before the note's time is the user sharing a private day on purpose and
 * doesn't hide it. A deletion at the same second does.
 */
export function isShareWithdrawn(note: NostrEvent, events: NostrEvent[]): boolean {
  const date = sharedNoteDate(note);
  if (!date) return false;

  const deletions = tombstonesFromDeletions(events, note.pubkey);
  const deletedAt = deletions[entryAddress(note.pubkey, date)];
  if (deletedAt !== undefined && deletedAt >= note.created_at) return true;

  let newest: NostrEvent | undefined;
  for (const event of events) {
    if (event.kind !== 36669 || event.pubkey !== note.pubkey || tagValue(event, 'd') !== date) continue;
    if (isEntryTombstoned(event, deletions)) continue;
    if (
      !newest ||
      event.created_at > newest.created_at ||
      (event.created_at === newest.created_at && event.id < newest.id)
    ) {
      newest = event;
    }
  }
  return (
    !!newest &&
    newest.created_at > note.created_at &&
    newest.tags.some(([name]) => name === 'encrypted')
  );
}

/**
 * The notes that may still be shown, in their order. Throws
 * `IncompleteRelayReadError` if any request wasn't answered by a majority of
 * `relays`, and by any `requiredAnswers`: "couldn't ask" must never be read as "not deleted".
 */
export async function checkTaggedNotes(
  client: RelayReqClient,
  relays: string[],
  notes: NostrEvent[],
  signal: AbortSignal,
  requiredAnswers?: RequiredAnswers
): Promise<NostrEvent[]> {
  if (notes.length === 0) return notes;

  const shares = notes.filter((n) => sharedNoteDate(n) !== undefined);
  const requests = [...noteDeletionRequests(notes), ...toRequests(shares)];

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

  const deleted = deletedNoteIds(notes, events);
  const byAuthor = new Map<string, NostrEvent[]>();
  for (const event of events) {
    byAuthor.set(event.pubkey, [...(byAuthor.get(event.pubkey) ?? []), event]);
  }
  return notes.filter(
    (n) => !deleted.has(n.id) && !isShareWithdrawn(n, byAuthor.get(n.pubkey) ?? [])
  );
}
