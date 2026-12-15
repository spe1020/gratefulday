/**
 * Day saves that outlive the window they started in.
 *
 * A save can take many seconds (a signer app has to approve it), and the person
 * can close the day, open another one or leave the page meanwhile. What is
 * being saved is kept here, not in the window, so that a save only ever affects
 * the day and account it belongs to: reopening the day shows its text with the
 * visibility chosen for it, and writing that didn't get saved isn't lost.
 *
 * Memory only. This can hold private writing in readable form, so it must never
 * go to browser storage, and it is dropped when the account changes (see
 * `forgetOtherAccounts`).
 */

import type { NostrEvent } from '@nostrify/nostrify';
import { joinNotes, normalizeNotes, splitNotes } from '@/lib/entryNotes';
import { type EntryBase, toEntryBase } from '@/lib/entryVersion';
import { isEncryptedEntry } from '@/lib/privacyUtils';

export interface DraftNote {
  text: string;
  status: 'published' | 'draft';
  /** Its position among the notes the running save sends; unset if it isn't one of them. */
  sent?: number;
}

/** What a day's window holds, enough to show it again exactly as it was. */
export interface DayDraft {
  notes: DraftNote[];
  isPrivate: boolean;
  /** Whether the person tapped the visibility themselves. */
  chosen: boolean;
  /** The version this writing started from; a save is checked against it. */
  base: EntryBase | null;
  /** The text of that version. */
  baseContent: string;
  /** Whether that version is private. False when there is no version. */
  baseIsPrivate: boolean;
}

/** The open window of a day. */
export interface DayWindow {
  /**
   * It opened on writing from here, so what is still unsaved after a save stays
   * here too. A window that has been open all along keeps its own draft, which
   * goes when it closes, like any draft that was never saved.
   */
  isRestored: () => boolean;
  getDraft: () => DayDraft;
  /** The running save of this day succeeded. `sent`: see `settleNotes`. */
  onSaved: (event: NostrEvent, content: string, sent: string[]) => void;
}

/** Where the writing is after a save failed. */
export interface SaveEnd {
  isOpen: boolean;
  /** Reopening the day shows the writing again, not the version on relays. */
  comesBack: boolean;
}

/** One running save. Finish it exactly once. */
export interface RunningSave {
  /** The account changed since it started: its text is gone, don't send it. */
  isForgotten: () => boolean;
  /** Returns whether the day is open now; if so, its window has been updated. */
  succeed: (event: NostrEvent, content: string) => boolean;
  fail: () => SaveEnd;
}

/** Writing that is being saved, or that a save left unsaved. */
interface UnsavedDay {
  pubkey: string;
  running: boolean;
  /** Null once the account changed. */
  draft: DayDraft | null;
}

const days = new Map<string, UnsavedDay>();
const windows = new Map<string, DayWindow>();
const listeners = new Set<() => void>();

const keyOf = (pubkey: string, dateString: string) => `${pubkey}:${dateString}`;
const notify = () => listeners.forEach((listener) => listener());
const textOf = (notes: DraftNote[]) => normalizeNotes(joinNotes(notes.map((note) => note.text)));

/**
 * Whether a save would change anything. Visibility counts as well as text: a
 * failed save that only made the day Private has no new text, and without it
 * the day would reopen as Public. Only a tap counts, because the window also
 * turns Private by itself when a private version arrives.
 */
function hasUnsavedChanges(draft: DayDraft): boolean {
  if (textOf(draft.notes) !== draft.baseContent) return true;
  return draft.chosen && draft.isPrivate !== draft.baseIsPrivate;
}

export function subscribeDaySaves(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether any day of this account is being saved. Only one may be at a time. */
export function isSavingDay(pubkey: string): boolean {
  return [...days.values()].some((day) => day.running && day.pubkey === pubkey);
}

/** Start saving a day, or return null when this account's last save is still running. */
export function startDaySave(pubkey: string, dateString: string, draft: DayDraft): RunningSave | null {
  if (isSavingDay(pubkey)) return null;
  const key = keyOf(pubkey, dateString);
  const sent = draft.notes.map((note) => note.text);
  const day: UnsavedDay = {
    pubkey,
    running: true,
    draft: { ...draft, notes: draft.notes.map((note, i) => ({ ...note, sent: i })) },
  };
  days.set(key, day);
  notify();

  return {
    isForgotten: () => day.draft === null,
    succeed: (event, content) => {
      const dayWindow = windows.get(key);
      const draftNow = day.draft && (dayWindow?.getDraft() ?? day.draft);
      day.running = false;
      const stays = !dayWindow || dayWindow.isRestored();
      const notes = draftNow ? settleNotes(draftNow.notes, sent) : [];
      const baseContent = normalizeNotes(content);
      if (stays && draftNow && textOf(notes) !== baseContent) {
        // Something was written after the save started. It's still unsaved.
        day.draft = {
          ...draftNow,
          notes,
          base: toEntryBase(event),
          baseContent,
          baseIsPrivate: isEncryptedEntry(event),
        };
      } else {
        days.delete(key);
      }
      if (draftNow) dayWindow?.onSaved(event, content, sent);
      notify();
      return !!dayWindow;
    },
    fail: () => {
      day.running = false;
      const dayWindow = windows.get(key);
      const comesBack = day.draft !== null && (dayWindow ? dayWindow.isRestored() : hasUnsavedChanges(day.draft));
      if (!comesBack) days.delete(key);
      notify();
      return { isOpen: !!dayWindow, comesBack };
    },
  };
}

/**
 * A day's notes after its save succeeded, given the texts it sent. Those that
 * still read as they were sent become published notes (one per note, empty
 * boxes dropped), and what was written since stays a draft.
 *
 * A note that was removed or emptied while the save ran comes back as a
 * published note: it did go out, so the day can't look saved without it.
 */
export function settleNotes<T extends DraftNote>(notes: T[], sent: string[]): (T | DraftNote)[] {
  const sentNotes = sent.flatMap<T | DraftNote>((text, i) => {
    const published = splitNotes(text).map((part) => ({ text: part, status: 'published' as const }));
    const note = notes.find((candidate) => candidate.sent === i);
    if (!note || note.text === text) return published;
    const draft = { ...note, sent: undefined };
    // Keep an emptied box: the person may be about to type in it.
    return note.text.trim() ? [draft] : [...published, draft];
  });
  return [...sentNotes, ...notes.filter((note) => note.sent === undefined)];
}

/** The writing of this day that is being saved or is still unsaved, if any. */
export function getUnsavedDay(
  pubkey: string,
  dateString: string
): { draft: DayDraft; running: boolean } | null {
  const day = days.get(keyOf(pubkey, dateString));
  return day?.draft ? { draft: day.draft, running: day.running } : null;
}

/**
 * The window of a day is closing: if the day has unsaved writing here, keep it
 * as the window shows it now. Once nothing in it is unsaved, or all the text is
 * cleared, drop it, unless it is still being saved.
 */
export function keepUnsavedDay(pubkey: string, dateString: string, draft: DayDraft): void {
  const key = keyOf(pubkey, dateString);
  const day = days.get(key);
  if (!day?.draft) return;
  if (textOf(draft.notes) && (day.running || hasUnsavedChanges(draft))) day.draft = draft;
  else if (!day.running) days.delete(key);
  notify();
}

/** Drop a day's unsaved writing, because the day was deleted. */
export function dropUnsavedDay(pubkey: string, dateString: string): void {
  const key = keyOf(pubkey, dateString);
  if (days.get(key)?.running === false) days.delete(key);
  notify();
}

/** Register the open window of a day. Returns the function that removes it. */
export function registerDayWindow(pubkey: string, dateString: string, dayWindow: DayWindow): () => void {
  const key = keyOf(pubkey, dateString);
  windows.set(key, dayWindow);
  return () => {
    if (windows.get(key) === dayWindow) windows.delete(key);
  };
}

/**
 * Drop the writing of every account but the signed-in one. A save that is
 * already running still counts as running until it ends.
 */
export function forgetOtherAccounts(activePubkey: string | undefined): void {
  for (const [key, day] of days) {
    if (day.pubkey === activePubkey) continue;
    day.draft = null;
    if (!day.running) days.delete(key);
  }
  notify();
}

/** Test-only: forget every save and window. */
export function resetDaySaves(): void {
  days.clear();
  windows.clear();
  notify();
}
