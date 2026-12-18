/**
 * Merge the two community sources into one interleaved, newest-first feed.
 *
 * - `entries36669`: app-native journal entries. Already validated, encrypted-
 *   excluded, tombstone-filtered and deduped by `pubkey+d` upstream
 *   (`useCommunityGratitude`). NOT subject to the kind-1 mute/hide path — these
 *   are first-party content, moderated at the source.
 * - `taggedNotes`: arbitrary public kind-1 notes from across Nostr. Run through
 *   `filterTaggedNotes` (drops replies/empty/spam, applies the viewer's local
 *   hide/mute, dedups by id).
 *
 * Each event keeps its `kind`, so the renderer routes 36669 → GratitudeNoteCard
 * and kind 1 → TaggedNoteCard.
 *
 * One card per person per day: when someone's public entry for a day is in the
 * feed, a note they shared for the same day ("Share", tagged `gratefulday`
 * with a `day` tag) is dropped (Prep's Community spec §5). The iPhone app's
 * `Feed.merge` applies the same rule.
 */

import type { NostrEvent } from '@nostrify/nostrify';
import { filterTaggedNotes, type TaggedFilterOptions } from '@/lib/taggedFeedUtils';

export function mergeFeedEvents(
  entries36669: NostrEvent[],
  taggedNotes: NostrEvent[],
  moderation: TaggedFilterOptions = {}
): NostrEvent[] {
  const tagged = filterTaggedNotes(taggedNotes, moderation).filter(
    (note) => !hasEntryForSharedDay(note, entries36669)
  );
  return [...entries36669, ...tagged].sort((a, b) => b.created_at - a.created_at);
}

/**
 * A shared note carries the day of the year but not the year (iPhone shares
 * have no date at all), so the entry has to be from within half a year of the
 * note, as on the iPhone.
 */
const HALF_YEAR_SECONDS = 183 * 86_400;

const tagValue = (e: NostrEvent, name: string) => e.tags.find(([n]) => n === name)?.[1];

/** Whether `note` is a shared note for a day whose entry is in `entries`. */
export function hasEntryForSharedDay(note: NostrEvent, entries: NostrEvent[]): boolean {
  if (!note.tags.some(([n, v]) => n === 't' && v === 'gratefulday')) return false;
  const day = Number(tagValue(note, 'day'));
  if (!Number.isInteger(day)) return false;
  return entries.some((entry) => {
    if (entry.pubkey !== note.pubkey || Number(tagValue(entry, 'day')) !== day) return false;
    const publishedAt = Number(tagValue(entry, 'published_at'));
    return Number.isFinite(publishedAt) && Math.abs(publishedAt - note.created_at) < HALF_YEAR_SECONDS;
  });
}
