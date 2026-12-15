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
import { normalizeNotes, splitNotes } from '@/lib/entryNotes';
import { type EntryBase, toEntryBase } from '@/lib/entryVersion';

export interface DraftNote {
  text: string;
  status: 'published' | 'draft';
  /** It still reads as it did when the running save started. */
  inSave: boolean;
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
  /** The running save of this day succeeded. */
  onSaved: (event: NostrEvent, content: string) => void;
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
const hasText = (notes: DraftNote[]) => notes.some((note) => note.text.trim().length > 0);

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
  const day: UnsavedDay = {
    pubkey,
    running: true,
    draft: { ...draft, notes: draft.notes.map((note) => ({ ...note, inSave: true })) },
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
      if (stays && draftNow && hasText(draftNow.notes.filter((note) => !note.inSave))) {
        // Something was written after the save started. It's still unsaved.
        day.draft = {
          ...draftNow,
          notes: settleNotes(draftNow.notes),
          base: toEntryBase(event),
          baseContent: normalizeNotes(content),
        };
      } else {
        days.delete(key);
      }
      if (draftNow) dayWindow?.onSaved(event, content);
      notify();
      return !!dayWindow;
    },
    fail: () => {
      day.running = false;
      const dayWindow = windows.get(key);
      const comesBack = day.draft !== null && (!dayWindow || dayWindow.isRestored());
      if (!comesBack) days.delete(key);
      notify();
      return { isOpen: !!dayWindow, comesBack };
    },
  };
}

/**
 * A day's notes after its save succeeded: those that were saved as they read now
 * become published notes (one per note, empty boxes dropped), and the rest stay
 * drafts.
 */
export function settleNotes<T extends DraftNote>(notes: T[]): (T | DraftNote)[] {
  return notes.flatMap<T | DraftNote>((note) =>
    note.inSave
      ? splitNotes(note.text).map((text) => ({ text, status: 'published' as const, inSave: false }))
      : [note]
  );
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
 * as the window shows it now. Clearing all the text drops it, unless it is
 * still being saved.
 */
export function keepUnsavedDay(pubkey: string, dateString: string, draft: DayDraft): void {
  const key = keyOf(pubkey, dateString);
  const day = days.get(key);
  if (!day?.draft) return;
  if (hasText(draft.notes)) day.draft = draft;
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
