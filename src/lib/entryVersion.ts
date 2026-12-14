/**
 * Base-version check for saving a day's entry.
 *
 * A save republishes the whole day as a new 36669, and relays keep only the
 * newest event per day. So if another device or browser saved (or deleted)
 * this day after the editor loaded it, saving here would silently replace that
 * work, and a delete would remove it. Before either, the editor re-reads the
 * day and compares it with the version it started from (its "base").
 *
 * The same read decides the new event's date: see `nextEntryCreatedAt`.
 *
 * This narrows the window; it cannot close it. Two saves that both pass the
 * check before either reaches the relays still race, and the newer
 * `created_at` wins. Nostr has no compare-and-swap.
 */

import type { NostrEvent } from '@nostrify/nostrify';

/** The version the editor started from; `null` when the day was empty. */
export interface EntryBase {
  id: string;
  created_at: number;
}

/** A delete was refused: the day no longer has the version being deleted. */
export class EntryChangedElsewhereError extends Error {
  constructor() {
    super('This day changed on another device');
    this.name = 'EntryChangedElsewhereError';
  }
}

/** The day's newest event is dated too far past this device's clock. */
export class EntryDateTooFarAheadError extends Error {
  constructor() {
    super("The latest change to this day is dated too far ahead of this device's clock");
    this.name = 'EntryDateTooFarAheadError';
  }
}

/**
 * How far ahead of this device's clock the day's newest event may be dated.
 * strfry relays reject events more than 900 s ahead by default; the rest is
 * room for this device's own clock being fast (Audit, 2026-12-14).
 */
export const MAX_ENTRY_DATE_AHEAD_SECONDS = 600;

/**
 * `created_at` for a save or delete: now, but always at least a second after
 * the newest event the check found for the day. Relays keep the newest date,
 * so when another device's clock runs fast, an event dated "now" would be
 * accepted and then have no effect.
 *
 * Throws `EntryDateTooFarAheadError` past the limit: relays would reject a
 * date that far ahead, so the caller must not sign or send anything. Call it
 * right before signing, so "now" is current.
 */
export function nextEntryCreatedAt(
  newestAt: number | undefined,
  nowSeconds = Math.floor(Date.now() / 1000)
): number {
  if (newestAt === undefined) return nowSeconds;
  if (newestAt - nowSeconds > MAX_ENTRY_DATE_AHEAD_SECONDS) throw new EntryDateTooFarAheadError();
  return Math.max(nowSeconds, newestAt + 1);
}

export function toEntryBase(event: NostrEvent | null | undefined): EntryBase | null {
  return event ? { id: event.id, created_at: event.created_at } : null;
}

/**
 * Whether saving over `base` would replace someone else's newer work.
 *
 * @param base     the version the editor started from (null: day was empty)
 * @param latest   newest valid, non-deleted version on relays right now
 * @param deletedAt latest deletion time for this day (remote kind 5 or local
 *                  tombstone), if any
 */
export function hasEntryConflict(
  base: EntryBase | null,
  latest: EntryBase | null,
  deletedAt: number | undefined
): boolean {
  if (!base) {
    // The day was empty when the editor opened; anything there now was
    // written somewhere else in the meantime.
    return latest !== null;
  }

  // The version we started from was deleted (here or elsewhere). Saving would
  // silently undo that delete.
  if (deletedAt !== undefined && deletedAt >= base.created_at) return true;

  if (!latest) {
    // Nothing visible and no deletion covering our base: most likely a relay
    // that hasn't caught up with our own earlier save. Not evidence of a
    // conflicting write.
    return false;
  }

  if (latest.id === base.id) return false;
  // A different version at the same time or later was written elsewhere. An
  // older one is a stale relay copy and doesn't matter.
  return latest.created_at >= base.created_at;
}
