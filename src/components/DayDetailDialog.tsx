import { AutocompleteTextarea, type AutocompleteTextareaHandle } from './AutocompleteTextarea';
import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Globe, Loader2, Lock, Pencil, Plus, Save, Sparkles, Share2, Trash2, X } from 'lucide-react';
import type { DayInfo } from '@/lib/gratitudeUtils';
import { getAffirmationForDay, formatDisplayDate } from '@/lib/gratitudeUtils';
import { getDailyWisdom, getWisdomForDate, getWisdomPrompt } from '@/lib/wisdom';
import { getWisdomHistory, linkWisdomReflection, recordWisdomInteraction, removeWisdomContext } from '@/lib/wisdomStore';
import { useWisdomHistory } from '@/hooks/useWisdomHistory';
import { ReflectOnWisdom } from './WisdomReflectionSheet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish, SignerTimeoutError } from '@/hooks/useNostrPublish';
import { useGratitudeEntry } from '@/hooks/useGratitudeEntries';
import { type DeleteEntryInput, useDeleteGratitudeEntry } from '@/hooks/useDeleteGratitudeEntry';
import { type PublishedDay, claimDay, useDayPublish } from '@/hooks/useDayPublish';
import { useDayRecords } from '@/hooks/useDayRecords';
import { useEntryBaseCheck } from '@/hooks/useEntryBaseCheck';
import {
  type EntryBase,
  EntryChangedElsewhereError,
  EntryDateTooFarAheadError,
  nextEntryCreatedAt,
  toEntryBase,
} from '@/lib/entryVersion';
import { useNip44Support, cacheNip44Support } from '@/hooks/useNip44Support';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useDecryptedEntry } from '@/hooks/useDecryptedEntry';
import {
  ENCRYPTED_ALT,
  ENCRYPTED_TAG,
  Nip44UnsupportedError,
  encryptEntryContent,
  isEncryptedEntry,
} from '@/lib/privacyUtils';
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';
import { readPendingPrivacy } from '@/lib/appSettings';
import { dedupeEntriesByDTag } from '@/lib/streakUtils';
import { getEntryTombstones, isEntryTombstoned } from '@/lib/entryTombstones';
import { joinNotes, normalizeNotes, splitNotes } from '@/lib/entryNotes';
import { useToast } from '@/hooks/useToast';
import { RelayAccountChangedError, RelayListUnresolvedError } from '@/lib/accountRelays';
import { IncompleteRelayReadError } from '@/lib/relayQuery';
import {
  type DayDraft,
  type SaveEnd,
  dropUnsavedDay,
  getUnsavedDay,
  isSavingDay,
  keepUnsavedDay,
  registerDayWindow,
  settleNotes,
  startDaySave,
  subscribeDaySaves,
} from '@/lib/daySaves';
import { NO_RELAY_TO_DELETE, NO_RELAY_TO_SAVE, NOT_SHARED_YET, notConfirmedMessage } from '@/lib/dayCopy';
import { type ChangeKind, resumeDeletion, stoppedChange } from '@/lib/dayOutbox';
import { NoWriteRelaysError } from '@/lib/dayRules';
import { ChooseVersion, type VersionChoice } from './ChooseVersion';
import LoginDialog from './auth/LoginDialog';
import { nip19 } from 'nostr-tools';

const RELAYS_DID_NOT_ANSWER =
  "Not enough of your relays answered to be sure this wouldn't replace newer writing.";
const CHECK_CONNECTION = 'Check your connection and try again.';
const DATE_TOO_FAR_AHEAD =
  "The latest change to this day is dated more than 10 minutes ahead of this device's clock, so the clock on one of your devices may be wrong.";
const CHECK_CLOCKS =
  "Check the date and time on your devices. If they're all correct, try again later.";
const NOTHING_SAVED = 'Nothing was saved. Your notes are still here.';

interface DayDetailDialogProps {
  day: DayInfo | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  focusWisdom?: boolean;
}

/**
 * One note in the editor. `published` means "matches the version currently
 * stored on relays"; `draft` means "unsaved edits." The whole day is one
 * replaceable event, so Save republishes every note as a single entry — status
 * is a display concern, never per-note publishing. The stable `id` keys the
 * list so add/remove/edit don't shuffle DOM (and editor focus) by index.
 */
type NoteStatus = 'published' | 'draft';
interface NoteState {
  id: number;
  text: string;
  status: NoteStatus;
}

/** A saved note rendered read-only as a committed card; `onEdit` flips it to a draft. */
function PublishedNoteCard({
  text,
  onEdit,
}: {
  text: string;
  onEdit?: () => void;
}) {
  return (
    <div className="relative rounded-lg border border-border/60 bg-muted/40 p-3">
      <p className="text-base text-foreground whitespace-pre-wrap break-words pr-8">
        {text}
      </p>
      {onEdit && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onEdit}
          aria-label="Edit this moment"
          className="absolute top-1.5 right-1.5 h-7 w-7 text-muted-foreground hover:text-foreground"
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

// The per-entry privacy default is now durable + synced via useAppSettings
// (NIP-78), with the same localStorage key kept as its cache layer.
/** Pubkeys that have already seen the "signer can't encrypt" hint. */
const NIP44_HINT_KEY = 'gratefulday:nip44-hint-shown:v1';

function readJsonRecord(key: string): Record<string, boolean> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonRecord(key: string, record: Record<string, boolean>): void {
  try {
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Persistence unavailable — defaults just won't stick across sessions.
  }
}

function takeNip44HintSlot(pubkey: string): boolean {
  const record = readJsonRecord(NIP44_HINT_KEY);
  if (record[pubkey]) return false;
  record[pubkey] = true;
  writeJsonRecord(NIP44_HINT_KEY, record);
  return true;
}

const ENCRYPT_TIMEOUT_MS = 20_000;

class EncryptTimeoutError extends Error {
  constructor() {
    super('Encryption timed out');
    this.name = 'EncryptTimeoutError';
  }
}

/**
 * Encrypt with a hard timeout. Bunker signers round-trip over relays and can
 * hang far longer than a user will wait; a timeout is NOT treated as a
 * capability signal — the save simply fails closed.
 */
async function encryptWithTimeout(
  signer: NostrSigner,
  pubkey: string,
  plaintext: string
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      encryptEntryContent(signer, pubkey, plaintext),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new EncryptTimeoutError()), ENCRYPT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extracts all mentioned pubkeys from text containing nostr:npub... mentions
 * Returns an array of unique pubkeys
 */
function extractMentionedPubkeys(text: string): string[] {
  const mentionRegex = /nostr:(npub1[a-z0-9]{58,})/g;
  const pubkeys = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = mentionRegex.exec(text)) !== null) {
    try {
      const npub = match[1];
      const decoded = nip19.decode(npub);
      if (decoded.type === 'npub') {
        pubkeys.add(decoded.data as string);
      }
    } catch {
      // Invalid npub, skip
    }
  }

  return Array.from(pubkeys);
}

/** Why a save stopped, for the message about it. */
interface SaveFailure {
  kind?: 'conflict' | 'account';
  title: string;
  variant?: 'destructive';
  /** What went wrong, as full sentences. */
  reason?: string;
  /** What to do about it, for someone looking at the day. */
  advice?: string;
  /** Put `NOTHING_SAVED` before the reason, not after it. */
  reasonLast?: boolean;
  /** The whole message for someone looking at the day, instead of the above. */
  description?: string;
}

/** Stops a save; carries the message to show. Never sent or logged. */
class SaveStopped extends Error {
  constructor(readonly failure: SaveFailure) {
    super(failure.title);
    this.name = 'SaveStopped';
  }
}

/** A save, or a choice between two versions, to check and publish. */
interface ChangeToPublish {
  base: EntryBase | null;
  basePublic: boolean;
  kind: ChangeKind;
  /** The stopped change this settles. */
  choosing?: string;
  build: () => Promise<Pick<NostrEvent, 'kind' | 'content' | 'tags'>>;
  /** See `useDayPublish`. */
  keepTags?: boolean;
  /** Runs right before signing. Throw to send nothing. */
  beforeSigning?: () => void;
  /** See `useDayPublish`. */
  onSigned?: () => void;
}

const ACCOUNT_CHANGED: SaveFailure = { kind: 'account', title: 'Failed to save' };

/** A save the person made, with its readable text. */
interface SavedDay {
  dateString: string;
  event: NostrEvent;
  content: string;
  /** How often the day had been read when the save finished, if it stayed open since. */
  readsBefore?: number;
}

const loadedDayKey = ({ event, dateString }: SavedDay) => ['gratitude-entry', event.pubkey, dateString];

/** How often this page has read the saved day from relays. */
function countReads(queryClient: QueryClient, saved: SavedDay): number {
  return queryClient.getQueryState(loadedDayKey(saved))?.dataUpdateCount ?? 0;
}

/**
 * Make a save the loaded copy of its day, unless a newer copy is already loaded
 * or the day was deleted since. A day marked stale stays stale, so reopening it
 * after "This day changed on another device" still reads the relays.
 *
 * If the day was read again after the save and came back empty, it was probably
 * deleted on another device: don't bring the text back, read the relays again.
 */
function cacheSavedDay(queryClient: QueryClient, saved: SavedDay): void {
  const { event, content, readsBefore } = saved;
  if (isEntryTombstoned(event, getEntryTombstones())) return;
  const queryKey = loadedDayKey(saved);
  const loaded = queryClient.getQueryData<NostrEvent | null>(queryKey);
  if (loaded && loaded.created_at >= event.created_at) return;
  if (!loaded && readsBefore !== undefined && countReads(queryClient, saved) !== readsBefore) {
    queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
    return;
  }
  // We already know what it says: don't ask the signer to decrypt it.
  if (isEncryptedEntry(event)) queryClient.setQueryData(['decrypted-entry', event.id], content);
  const wasStale = queryClient.getQueryState(queryKey)?.isInvalidated;
  queryClient.setQueryData(queryKey, event);
  if (wasStale) queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
}

export function DayDetailDialog({ day, open, onOpenChange, focusWisdom = false }: DayDetailDialogProps) {
  const { interactions, storageUnavailable } = useWisdomHistory();
  const wisdomContexts = interactions.filter((item) => item.date === day?.dateString && item.active);
  const needsWisdomDraft = focusWisdom || wisdomContexts.some((item) => !item.reflection);
  // Each note is its own item (published card or draft box); the day still
  // saves as one 36669. Stable ids key the list and target focus.
  const [notes, setNotes] = useState<NoteState[]>([
    { id: 0, text: '', status: 'draft' },
  ]);
  const nextIdRef = useRef(1);
  const makeNote = (text: string, status: NoteStatus): NoteState => ({
    id: nextIdRef.current++,
    text,
    status,
  });
  // Draft editor handles by note id (a Map, not an array, so removing a note
  // never reassigns another note's ref).
  const editorRefs = useRef<Map<number, AutocompleteTextareaHandle | null>>(
    new Map()
  );
  // Id of a note to focus once its draft box mounts — set by Add and Edit so
  // seeding N cards on open never steals focus.
  const pendingFocusIdRef = useRef<number | null>(null);
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  // Whole-day visibility. `chosen` is true only after the person taps the
  // control; a starting value is never treated (or stored) as their choice.
  const [visibility, setVisibility] = useState({ isPrivate: true, chosen: false });
  const { isPrivate } = visibility;
  const [isEncrypting, setIsEncrypting] = useState(false);
  const [showNip44Hint, setShowNip44Hint] = useState(false);
  const [showShareGuard, setShowShareGuard] = useState(false);
  const { user } = useCurrentUser();
  const ownerPubkey = user?.pubkey;
  const wisdomOwnerRef = useRef(ownerPubkey);
  useEffect(() => {
    const wasGuest = !wisdomOwnerRef.current;
    wisdomOwnerRef.current = ownerPubkey;
    if (!open || !wasGuest || !ownerPubkey || !day) return;
    // Adopt only context explicitly selected for this open guest draft when
    // the user signs in to save it. Never merge the anonymous browsing history.
    getWisdomHistory().filter((item) => item.date === day.dateString && item.active).forEach((item) => {
      recordWisdomInteraction(ownerPubkey, item.wisdom, day.dateString, 'added');
    });
  }, [open, ownerPubkey, day]);
  const { supported: nip44Supported } = useNip44Support();
  const { settings: appSettings, updateSettings: updateAppSettings } = useAppSettings();
  const { privacyDefault } = appSettings;
  const publishDay = useDayPublish();
  // From pressing Save until it has succeeded or failed, whichever window (or
  // page) it was started from.
  const isSaving = useSyncExternalStore(subscribeDaySaves, () => !!ownerPubkey && isSavingDay(ownerPubkey));
  const hasUnsaved = useSyncExternalStore(
    subscribeDaySaves,
    () => !!ownerPubkey && !!day && !!getUnsavedDay(ownerPubkey, day.dateString)
  );
  const { mutate: publishNote, isPending: isPublishingNote } = useNostrPublish();
  const { mutate: deleteEntry, isPending: isDeleting } = useDeleteGratitudeEntry();
  const checkEntryBase = useEntryBaseCheck();
  // The day whose window is open right now. A delete can finish after the
  // person has moved to another day, and must not close that one.
  const openDayRef = useRef<string | undefined>(undefined);
  openDayRef.current = open ? day?.dateString : undefined;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Until the initial query settles, undefined means unknown, not an empty day.
  const entryQuery = useGratitudeEntry(
    user?.pubkey,
    day?.dateString || ''
  );
  const { data: existingEntry } = entryQuery;
  // A change of this day that was stopped because another device changed it
  // too. Once the day has been read again, the person chooses a version.
  const stopped = stoppedChange(
    useDayRecords(ownerPubkey).find((record) => record.dateString === day?.dateString) ?? null
  );
  const stoppedId = stopped?.event.id;
  const isStoppedDeletion = stopped?.kind === 'deletion';
  const [readForStopped, setReadForStopped] = useState<string>();
  const [isChoosing, setIsChoosing] = useState(false);
  const entryQueryPending = !!user && entryQuery.isPending;
  const entryQueryFailed = !!user && entryQuery.isError && existingEntry === undefined;
  const {
    content: entryContent,
    isEncrypted: entryIsEncrypted,
    isDecrypting,
    decryptError,
  } = useDecryptedEntry(existingEntry);

  // Seed the editor from the existing entry exactly once per open-session for a
  // given entry id. We never re-seed after the user has started typing (the
  // latch blocks re-fires when, e.g., a background refetch toggles isDecrypting),
  // and we never seed plaintext over an entry we couldn't decrypt: a decrypt
  // failure leaves the editor empty AND save/share disabled, so a blank box can
  // never silently overwrite content the user can't currently read.
  const seededKeyRef = useRef<string | null>(null);
  // The last save made in this window, until the window closes.
  const savedInWindowRef = useRef<SavedDay | null>(null);
  const savedContentRef = useRef('');
  // The relay version this editor session started from (or last saved). A
  // save first checks the day still has exactly this version on relays.
  const baseRef = useRef<EntryBase | null>(null);
  const baseIsPrivateRef = useRef(false);
  // A draft belongs to the account it was typed under (Audit L3, Chief P89).
  // When an account changes to anything else (another account, or signed
  // out, from where the next sign-in would carry it over), the unsaved draft
  // is discarded, not kept: it was never saved, and showing it to the next
  // account would itself be a leak. Guest -> account carry-over is unchanged.
  // Declared before the seeding effect so it runs first in the same commit.
  const draftOwnerRef = useRef(ownerPubkey);
  useEffect(() => {
    const previous = draftOwnerRef.current;
    draftOwnerRef.current = ownerPubkey;
    if (!previous || previous === ownerPubkey) return;
    setNotes([makeNote('', 'draft')]);
    savedContentRef.current = '';
    baseRef.current = null;
    seededKeyRef.current = null;
  }, [ownerPubkey]);
  const visibilityRef = useRef<{ session: string; entryIds: Set<string> } | null>(null);
  const visibilitySession = open && ownerPubkey && day ? `${ownerPubkey}:${day.dateString}` : null;

  // Which notes the running save of this day sends: note id to position.
  const savingNotesRef = useRef<Map<number, number> | null>(null);
  // This window opened on unsaved writing (see `daySaves`), not on the loaded
  // copy of the day.
  const restoredRef = useRef(false);
  const getDraft = (): DayDraft => ({
    notes: notes.map(({ id, text, status }) => ({ text, status, sent: savingNotesRef.current?.get(id) })),
    isPrivate: visibility.isPrivate,
    chosen: visibility.chosen,
    base: baseRef.current,
    baseContent: savedContentRef.current,
    baseIsPrivate: baseIsPrivateRef.current,
  });

  /**
   * This day was saved while its window is open. What was saved becomes
   * published cards; anything written since stays a draft (see `settleNotes`).
   * The visibility on screen isn't touched.
   */
  const showSaved = (savedEvent: NostrEvent, savedContent: string, sent: string[]) => {
    if (!day) return;
    const saved: SavedDay = { dateString: day.dateString, event: savedEvent, content: savedContent };
    // A past day turns read-only now, and then shows the loaded copy.
    if (day.isPast) cacheSavedDay(queryClient, saved);
    savedInWindowRef.current = { ...saved, readsBefore: countReads(queryClient, saved) };
    // What we just published is now the version the next save builds on.
    baseRef.current = toEntryBase(savedEvent);
    baseIsPrivateRef.current = isEncryptedEntry(savedEvent);
    savedContentRef.current = normalizeNotes(savedContent);
    // A later refetch with this id then won't re-seed.
    seededKeyRef.current = `${day.dateString}:${savedEvent.id}`;
    // Our own save isn't news when it comes back from relays.
    if (visibilityRef.current?.session === visibilitySession) visibilityRef.current?.entryIds.add(savedEvent.id);

    const positions = savingNotesRef.current;
    savingNotesRef.current = null;
    setNotes((prev) => {
      const next = settleNotes(prev.map((note) => ({ ...note, sent: positions?.get(note.id) })), sent);
      const kept = next.map((note) => ('id' in note ? { id: note.id, text: note.text, status: note.status } : makeNote(note.text, note.status)));
      return kept.length > 0 ? kept : [makeNote('', 'draft')];
    });
  };
  // What this window would do now, for a save that finishes later.
  const windowRef = useRef({ getDraft, onSaved: showSaved });
  windowRef.current = { getDraft, onSaved: showSaved };

  // Open on writing that is being saved or is still unsaved, with the
  // visibility chosen for it. Declared before the two effects that set up the
  // window from the loaded day, which then leave it alone: a newer version of
  // the day never replaces this text, and the check before a save finds it.
  useEffect(() => {
    restoredRef.current = false;
    savingNotesRef.current = null;
    const dateString = day?.dateString;
    if (!open || !ownerPubkey || !dateString) return;

    const unsaved = getUnsavedDay(ownerPubkey, dateString);
    if (unsaved) {
      const { draft, running } = unsaved;
      const restored = draft.notes.map((note) => ({ ...makeNote(note.text, note.status), sent: note.sent }));
      setNotes(restored.map(({ id, text, status }) => ({ id, text, status })));
      setVisibility({ isPrivate: draft.isPrivate, chosen: draft.chosen });
      // The version this was written from isn't news: it must not undo a tap.
      visibilityRef.current = {
        session: `${ownerPubkey}:${dateString}`,
        entryIds: new Set(draft.base ? [draft.base.id] : []),
      };
      baseRef.current = draft.base;
      savedContentRef.current = draft.baseContent;
      baseIsPrivateRef.current = draft.baseIsPrivate;
      seededKeyRef.current = `${dateString}:restored`;
      if (running) {
        savingNotesRef.current = new Map(restored.flatMap((note) => (note.sent === undefined ? [] : [[note.id, note.sent]])));
      }
      restoredRef.current = true;
    }

    const unregister = registerDayWindow(ownerPubkey, dateString, {
      isRestored: () => restoredRef.current,
      getDraft: () => windowRef.current.getDraft(),
      onSaved: (event, content, sent) => windowRef.current.onSaved(event, content, sent),
    });
    return () => {
      unregister();
      keepUnsavedDay(ownerPubkey, dateString, windowRef.current.getDraft());
    };
  }, [open, ownerPubkey, day?.dateString]);

  // When the window closes or moves to another day or account, the day it
  // saved becomes the loaded copy, so reopening shows it. Not sooner: the query
  // feeds the open editor.
  useEffect(() => {
    if (!open) return;
    return () => {
      if (savedInWindowRef.current) cacheSavedDay(queryClient, savedInWindowRef.current);
      savedInWindowRef.current = null;
    };
  }, [open, day?.dateString, ownerPubkey, queryClient]);
  useEffect(() => {
    if (!open) {
      seededKeyRef.current = null;
      return;
    }
    // This window holds unsaved writing; the loaded copy must not replace it.
    if (restoredRef.current || (ownerPubkey && day && getUnsavedDay(ownerPubkey, day.dateString))) return;

    // Keep any guest draft intact while sign-in discovers the saved day. Do
    // not seed a placeholder for an unknown signed-in day, or later treat it
    // as a user-created draft when the entry arrives.
    if (entryQueryPending) return;

    const key = `${day?.dateString ?? ''}:${existingEntry?.id ?? 'none'}`;
    if (seededKeyRef.current === key) return;

    if (!existingEntry) {
      // No saved entry: a single fresh empty draft box (seeded once).
      const note = makeNote('', 'draft');
      if (needsWisdomDraft) pendingFocusIdRef.current = note.id;
      setNotes([note]);
      savedContentRef.current = '';
      baseRef.current = null;
      seededKeyRef.current = key;
      return;
    }

    // Wait for decryption to settle before seeding — don't latch yet.
    if (isDecrypting) return;

    if (decryptError) {
      // Fail-closed: couldn't read it, so don't seed plaintext. Latch to stop
      // re-firing; the locked UI + disabled save/share guard the rest.
      setNotes([makeNote('', 'draft')]);
      baseRef.current = toEntryBase(existingEntry);
      baseIsPrivateRef.current = isEncryptedEntry(existingEntry);
      seededKeyRef.current = key;
      return;
    }

    // Successful decrypt or plaintext passthrough: stored notes seed as
    // published cards (one per note); empty entry falls back to a draft box.
    const seeded = splitNotes(entryContent);
    const pendingDrafts = seededKeyRef.current === `${day?.dateString}:none`
      ? notes.filter((note) => note.status === 'draft') : [];
    const initialNotes = [...seeded.map((text) => makeNote(text, 'published')), ...pendingDrafts];
    if (pendingDrafts.length > 0) pendingFocusIdRef.current = pendingDrafts[0].id;
    if (initialNotes.length === 0 || (!day?.isPast && needsWisdomDraft && pendingDrafts.length === 0)) {
      const draft = makeNote('', 'draft');
      if (needsWisdomDraft) pendingFocusIdRef.current = draft.id;
      initialNotes.push(draft);
    }
    setNotes(initialNotes);
    savedContentRef.current = joinNotes(seeded);
    baseRef.current = toEntryBase(existingEntry);
    baseIsPrivateRef.current = isEncryptedEntry(existingEntry);
    seededKeyRef.current = key;
    // Keyed on existingEntry?.id, not the object: a background refetch that
    // returns an identity-changed-but-same entry must not re-fire seeding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, day?.dateString, entryQueryPending, existingEntry?.id, isDecrypting, decryptError, entryContent]);

  // Focus the box for the pending note id once it has mounted as a draft.
  // Runs after every commit (cheap ref check); Add and Edit set the target id,
  // so seeding N cards on open never steals focus.
  useEffect(() => {
    const id = pendingFocusIdRef.current;
    if (id === null) return;
    const handle = editorRefs.current.get(id);
    if (handle) {
      pendingFocusIdRef.current = null;
      handle.focus();
    }
  });

  // The starting visibility is decided once per open day and account, as soon
  // as it's known whether the day has an entry: an entry keeps its own
  // visibility, a new one starts on the person's stored choice, and on Private
  // when no choice is known (none made, or settings not fetched or unlocked
  // yet). Until then the control is hidden and saving is blocked.
  //
  // After that, only a tap may turn Private into Public: not settings that load
  // late, not a save that proves the signer can encrypt, not a signer that
  // turns out unable to. The other direction is allowed, because it can't
  // expose anything: a private version of the day, or a stored Private choice,
  // may still arrive after opening.
  const entrySettled = !entryQueryPending && !entryQueryFailed && !entryQuery.isFetching;
  useEffect(() => {
    if (!visibilitySession) {
      visibilityRef.current = null;
      return;
    }

    if (visibilityRef.current?.session !== visibilitySession) {
      if (!entrySettled) return;
      visibilityRef.current = {
        session: visibilitySession,
        entryIds: new Set(existingEntry ? [existingEntry.id] : []),
      };
      setVisibility({
        isPrivate: existingEntry ? isEncryptedEntry(existingEntry) : privacyDefault ?? true,
        chosen: false,
      });
      return;
    }

    const { entryIds } = visibilityRef.current;
    if (existingEntry && !entryIds.has(existingEntry.id)) {
      // A version this window hasn't seen. A tap was about the earlier one.
      entryIds.add(existingEntry.id);
      if (isEncryptedEntry(existingEntry)) setVisibility({ isPrivate: true, chosen: false });
      return;
    }
    if (entryIds.size === 0 && privacyDefault === true) {
      setVisibility((prev) => (prev.chosen ? prev : { isPrivate: true, chosen: false }));
    }
  }, [visibilitySession, entrySettled, existingEntry, privacyDefault]);

  // One-time hint when the signer can't encrypt at all. It says entries are
  // saved publicly, so it waits until this one is set to Public.
  useEffect(() => {
    if (open && user && nip44Supported === false && !isPrivate && !day?.isPast) {
      setShowNip44Hint(takeNip44HintSlot(user.pubkey));
    } else {
      setShowNip44Hint(false);
    }
  }, [open, user, nip44Supported, isPrivate, day]);

  // Text in the editor that isn't in the version it started from.
  const isEdited = normalizeNotes(joinNotes(notes.map((note) => note.text))) !== savedContentRef.current;
  const refetchEntry = entryQuery.refetch;
  const dateString = day?.dateString;
  useEffect(() => {
    if (!open) {
      setReadForStopped(undefined);
      return;
    }
    // Reading the day again loads the other version into the editor, so not
    // while someone is typing: their next save says the day changed.
    if (!stoppedId || readForStopped === stoppedId || (isEdited && !restoredRef.current)) return;
    let isCurrent = true;
    void refetchEntry().then(({ isSuccess, data }) => {
      if (!isCurrent) return;
      // Deleted on both sides: nothing to choose.
      if (isStoppedDeletion && ownerPubkey && dateString && isSuccess && !data) {
        resumeDeletion(ownerPubkey, dateString, stoppedId);
      } else {
        setReadForStopped(stoppedId);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [open, stoppedId, isStoppedDeletion, readForStopped, isEdited, refetchEntry, ownerPubkey, dateString]);

  if (!day) return null;

  const year = day.date.getFullYear();
  const quote = getDailyWisdom(day.date);
  const wisdom = getWisdomForDate(day.date);
  const affirmation = getAffirmationForDay(day.dayOfYear, year);
  // Past days are read-only, except to finish a save started before midnight:
  // until that writing is saved or cleared, its day stays editable.
  const isPastDay = day.isPast && !hasUnsaved;

  // Editing an existing entry: the editor mustn't accept a save until the entry
  // has been decrypted and seeded. While decrypting we show a loading state;
  // when decryption failed we lock the editor entirely (no blank-overwrite path).
  const hasExistingEntry = !!existingEntry;
  const entrySeeding = entryQueryPending || (hasExistingEntry && isDecrypting);
  const entryLocked = hasExistingEntry && !!decryptError;
  const isReadingStopped = !!stopped && readForStopped !== stoppedId && (!isEdited || restoredRef.current);
  const choice = stopped && readForStopped === stoppedId ? stopped : undefined;
  const blockSaveShare = isReadingStopped || !!choice || entrySeeding || entryLocked || entryQueryFailed || entryQuery.isFetching;

  // A day can hold multiple notes inside the one entry. The saved content is
  // the non-empty notes joined; empty draft boxes are dropped by joinNotes.
  const joinedNotes = joinNotes(notes.map((note) => note.text));
  const hasContent = joinedNotes.length > 0;
  const filledNoteCount = notes.filter((note) => note.text.trim().length > 0).length;
  const readOnlyNotes = splitNotes(entryContent);

  const updateNote = (id: number, value: string) => {
    setNotes((prev) =>
      prev.map((note) => (note.id === id ? { ...note, text: value } : note))
    );
  };

  const addNote = () => {
    const note = makeNote('', 'draft');
    pendingFocusIdRef.current = note.id;
    setNotes((prev) => [...prev, note]);
  };

  const removeNote = (id: number) => {
    // Never drop to zero notes — keep one empty draft box to write into.
    setNotes((prev) => {
      const next = prev.filter((note) => note.id !== id);
      return next.length > 0 ? next : [makeNote('', 'draft')];
    });
  };

  // Editing a published note turns it back into a draft box (focus lands in it).
  // It stays draft until the next save republishes the whole entry.
  const editNote = (id: number) => {
    pendingFocusIdRef.current = id;
    setNotes((prev) =>
      prev.map((note) =>
        note.id === id ? { ...note, status: 'draft' } : note
      )
    );
  };

  // Optimistically insert the just-saved event into the entries-LIST cache so
  // useStreaks, the calendar dot, the heatmap, and milestone detection refresh
  // instantly — without an invalidate/refetch (which could return the pre-save
  // event mid-propagation and reseed stale content). Only the list cache is
  // touched here: the single-entry query ['gratitude-entry', …] feeds the open
  // editor, so it gets the save when the window closes (see `cacheSavedDay`).
  // dedupeEntriesByDTag enforces the same latest-created_at-wins invariant the
  // hooks use, so a stale same-day duplicate can never win.
  // NOTE: this list cache is a presence/metadata source and MAY hold ciphertext
  // (Private entries) — consumers must read content via useDecryptedEntry,
  // never event.content directly.
  const cacheSavedEntry = (event: NostrEvent) => {
    queryClient.setQueryData<NostrEvent[]>(
      ['gratitude-entries', event.pubkey],
      (prev) => dedupeEntriesByDTag([...(prev ?? []), event])
    );
  };

  /**
   * Build the 36669 event for the current editor state. For private entries
   * the content is NIP-44 ciphertext encrypted to the user's own pubkey, the
   * alt tag is generic, and no tag derives from the plaintext. Throws on any
   * encryption failure — the caller must fail closed, never publish plaintext
   * the user marked private.
   */
  const buildEntryEvent = async (): Promise<{
    kind: number;
    content: string;
    tags: string[][];
  }> => {
    if (!user || !day) throw new Error('Not ready');

    // All of the day's notes live inside the single 36669, blank-line
    // delimited — one event per day stays the architecture. joinNotes drops
    // empty boxes, so a freshly added moment left blank never persists.
    const trimmedText = joinedNotes;
    const timestamp = Math.floor(day.date.getTime() / 1000);
    const baseTags = [
      ['d', day.dateString],
      ['published_at', String(timestamp)],
      ['day', String(day.dayOfYear)],
    ];

    if (!isPrivate) {
      return {
        kind: 36669,
        content: trimmedText,
        tags: [
          ...baseTags,
          ['alt', `Daily reflection entry for ${formatDisplayDate(day.date)} (Day ${day.dayOfYear})`],
        ],
      };
    }

    return buildPrivateEvent(trimmedText, baseTags);
  };

  const buildPrivateEvent = async (plaintext: string, baseTags: string[][]) => {
    if (!user) throw new Error('Not ready');
    setIsEncrypting(true);
    try {
      const ciphertext = await encryptWithTimeout(user.signer, user.pubkey, plaintext);

      // A definitive success resolves a bunker's 'unknown' capability
      // permanently. Timeouts and errors cache nothing: a timeout is not a
      // capability signal, and NIP-46 error strings are free-form — too
      // unreliable to confidently identify "method unsupported".
      if (user.method === 'bunker') {
        cacheNip44Support(user.pubkey, true);
      }

      return {
        kind: 36669,
        content: ciphertext,
        tags: [...baseTags, [...ENCRYPTED_TAG], ['alt', ENCRYPTED_ALT]],
      };
    } finally {
      setIsEncrypting(false);
    }
  };

  // Encryption failed, so nothing is sent: the person chose Private.
  const describeEncryptError = (error: unknown): SaveFailure => {
    const failure = { title: 'Could not encrypt your entry', variant: 'destructive' } as const;
    if (error instanceof Nip44UnsupportedError) {
      return {
        ...failure,
        reason: "Your signer doesn't support NIP-44 encryption.",
        advice: 'Switch to Public to save with this signer.',
      };
    }
    if (error instanceof EncryptTimeoutError) {
      return {
        ...failure,
        reason: 'Your signer did not respond in time.',
        advice: 'Try again or switch to Public.',
      };
    }
    return { ...failure, reason: `Encryption failed: ${error instanceof Error ? error.message : 'unknown error'}.` };
  };

  /**
   * Name the actual cause. A generic "please try again" is what makes a failed
   * save undiagnosable: the app knows why it failed and the user has no way to
   * find out.
   */
  const describePublishError = (error: unknown): SaveFailure => {
    const failure = { title: 'Failed to save', variant: 'destructive' } as const;
    if (error instanceof RelayAccountChangedError) return ACCOUNT_CHANGED;
    if (error instanceof NoWriteRelaysError) {
      return { ...failure, ...NO_RELAY_TO_SAVE, reason: 'Your Nostr relay list has no relay you can write to.' };
    }
    if (error instanceof SignerTimeoutError) {
      return { ...failure, reason: 'Your signer did not respond.', advice: 'Check your signer app and try again.' };
    }
    if (error instanceof RelayListUnresolvedError) {
      return { ...failure, reason: RELAYS_DID_NOT_ANSWER, advice: CHECK_CONNECTION, reasonLast: true };
    }

    // This only happens when EVERY relay refused it or couldn't be reached.
    if (error instanceof AggregateError) {
      const reason = error.errors
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .find((m) => m && m.length > 0);
      return {
        ...failure,
        reason: `No relay accepted the entry${reason ? ` (${reason})` : ''}.`,
        advice: 'Check your relays and try again.',
      };
    }

    const message = error instanceof Error ? error.message : String(error ?? '');
    // Signer rejections surface here — "user rejected", an ungranted event
    // kind — which is exactly what needs to reach the user.
    return message ? { ...failure, reason: `${message}.` } : { ...failure, advice: 'Please try again.' };
  };

  /** Say why a save stopped, and where the writing is now (copy: Prep). */
  const reportSaveFailure = (
    { kind, title, variant, reason, advice, reasonLast, description }: SaveFailure,
    { isOpen, comesBack }: SaveEnd
  ) => {
    const lateTitle = `Your writing for ${formatDisplayDate(day.date)} wasn't saved`;
    if (kind === 'account') {
      toast({
        title: lateTitle,
        description: 'The signed-in account changed before the save finished, so your writing is no longer on this page.',
        variant: 'destructive',
      });
    } else if (!isOpen) {
      const [cause, where, next] =
        kind === 'conflict'
          ? [
              'This day changed on another device.',
              'Your writing is only on this page for now.',
              'Reopen that day and copy anything you want to keep, then reload the page to see the latest version.',
            ]
          : [
              reason,
              "It's only on this page for now.",
              'Reopen that day and save again before you reload or close this page.',
            ];
      // The calendar lists every day of this year, but only the days with an
      // entry of earlier ones. So after New Year, a new day that wasn't saved
      // is gone from it.
      const canReopen =
        day.date.getFullYear() === new Date().getFullYear() ||
        !!queryClient
          .getQueryData<NostrEvent[]>(['gratitude-entries', user?.pubkey])
          ?.some((entry) => entry.tags.some(([name, value]) => name === 'd' && value === day.dateString));
      toast({
        title: lateTitle,
        description: [cause, comesBack && where, comesBack && canReopen && next].filter(Boolean).join(' '),
        variant: 'destructive',
      });
    } else if (kind === 'conflict') {
      const then = comesBack ? 'reload the page' : 'close and reopen this day';
      toast({
        title,
        description: `${NOTHING_SAVED} To see the latest version, copy anything you want to keep, then ${then}.`,
        variant,
      });
    } else {
      const parts = reasonLast ? [NOTHING_SAVED, reason, advice] : [reason, NOTHING_SAVED, advice];
      toast({ title, description: description ?? parts.filter(Boolean).join(' '), variant });
    }
  };

  /**
   * Mark the cached day stale (without refetching into the open editor) so
   * reopening it loads the latest version.
   */
  const markCachedDayStale = (pubkey: string) => {
    queryClient.invalidateQueries({
      queryKey: ['gratitude-entry', pubkey, day.dateString],
      refetchType: 'none',
    });
    queryClient.invalidateQueries({
      queryKey: ['gratitude-entries', pubkey],
      refetchType: 'none',
    });
  };

  /**
   * Store the visibility the person tapped as their default for new entries. A
   * starting value they never touched isn't stored: it could replace a choice
   * we haven't been able to read. An earlier Private still waiting to reach
   * relays is sent again with this save. A waiting Public isn't: older versions
   * could leave one behind without a tap, and it would replace a stored Private.
   */
  const rememberVisibilityChoice = () => {
    if (!user) return;
    if (visibility.chosen) updateAppSettings({ privacyDefault: isPrivate });
    else if (readPendingPrivacy(user.pubkey)) updateAppSettings({ privacyDefault: true });
  };

  /**
   * Re-read the day, then sign and send. Throws `SaveStopped`, with nothing
   * kept or sent, when that isn't safe or no relay can have it.
   */
  const publishChange = async (
    pubkey: string,
    { base, choosing, build, beforeSigning, ...change }: ChangeToPublish
  ): Promise<PublishedDay> => {
    const { dateString } = day;
    try {
      const claim = await claimDay(pubkey, dateString, change.kind);
      let check: Awaited<ReturnType<typeof checkEntryBase>>;
      try {
        // Make sure nobody saved or deleted the day since this version. Too
        // few relays answering means we don't know.
        check = await checkEntryBase(pubkey, dateString, base, choosing).catch((error) => {
          throw new SaveStopped(
            error instanceof RelayAccountChangedError
              ? ACCOUNT_CHANGED
              : { title: "Couldn't save right now", reason: RELAYS_DID_NOT_ANSWER, advice: CHECK_CONNECTION, reasonLast: true }
          );
        });
        if (check.status !== 'ok') {
          markCachedDayStale(pubkey);
          throw new SaveStopped({
            kind: 'conflict',
            title: 'This day changed on another device',
            variant: 'destructive',
          });
        }
      } catch (error) {
        claim.fail();
        throw error;
      }

      return await publishDay({
        ...change,
        dateString,
        base,
        deletedBefore: check.deletedAt,
        known: check.known,
        claim,
        build: async () => {
          const unsigned = await build().catch((error) => {
            throw new SaveStopped(describeEncryptError(error));
          });
          // Date it after the newest version of the day, measured now that
          // encryption is done and it is about to be signed.
          let createdAt: number;
          try {
            createdAt = nextEntryCreatedAt(check.newestAt);
          } catch {
            throw new SaveStopped({
              title: "Couldn't save right now",
              reason: DATE_TOO_FAR_AHEAD,
              advice: CHECK_CLOCKS,
              reasonLast: true,
            });
          }
          beforeSigning?.();
          return { ...unsigned, created_at: createdAt };
        },
      });
    } catch (error) {
      throw error instanceof SaveStopped ? error : new SaveStopped(describePublishError(error));
    }
  };

  /**
   * Save the whole day as it is in the window now. Returns what was saved and
   * how far it got, or null after saying why nothing was saved.
   *
   * The window can close, or move to another day, while this runs. So from
   * here on it works only with what it captured at the start, and reaches the
   * window only through `daySaves`, which knows whether this day is open.
   */
  const saveDay = async (): Promise<PublishedDay | null> => {
    if (!user) return null;
    const { pubkey } = user;
    const { dateString } = day;
    const draft = getDraft();
    const content = joinedNotes;
    // Merely entering Edit mode, or normalizing whitespace, isn't new writing.
    const hasNewWriting = normalizeNotes(content) !== draft.baseContent;
    const contextIds = wisdomContexts.map((item) => item.wisdom.id);

    const save = startDaySave(pubkey, dateString, draft);
    if (!save) return null; // the last one is still running
    savingNotesRef.current = new Map(notes.map((note, i) => [note.id, i]));

    let published: PublishedDay;
    try {
      published = await publishChange(pubkey, {
        base: draft.base,
        basePublic: !!draft.base && !draft.baseIsPrivate,
        kind: isPrivate ? 'private' : 'public',
        build: buildEntryEvent,
        beforeSigning: () => {
          if (save.isForgotten()) throw new SaveStopped(ACCOUNT_CHANGED);
        },
        // Not earlier: it asks the signer too, and when that doesn't answer,
        // its message would replace the one about this save.
        onSigned: rememberVisibilityChoice,
      });
    } catch (error) {
      const failure = save.isForgotten()
        ? ACCOUNT_CHANGED
        : error instanceof SaveStopped
          ? error.failure
          : describePublishError(error);
      const end = save.fail();
      if (failure.kind === 'account') dropUnsavedDay(pubkey, dateString);
      reportSaveFailure(failure, end);
      return null;
    }
    const { event } = published;

    linkWisdomReflection(pubkey, dateString, event.id, contextIds, hasNewWriting);
    const forgotten = save.isForgotten();
    const isOpen = save.succeed(event, content);
    // Instant streak/calendar/heatmap/milestone refresh (no refetch).
    cacheSavedEntry(event);
    if (forgotten) {
      // The account changed: don't put its text back in memory.
      markCachedDayStale(pubkey);
      return null;
    }
    if (!isOpen) cacheSavedDay(queryClient, { dateString, event, content });
    return published;
  };

  const reportSaved = ({ status, wasPublic }: PublishedDay, savedPrivately: boolean) => {
    if (status !== 'confirmed') {
      toast(notConfirmedMessage(status, savedPrivately ? 'private' : 'public', wasPublic));
      return;
    }
    toast({
      title: savedPrivately ? 'Private reflection saved 🔒' : 'Reflection saved! ✨',
      description: savedPrivately
        ? 'Encrypted so only you can read it.'
        : 'Your reflection has been saved.',
    });
  };

  /** Settle a stopped change with a new save or deletion, dated after both versions. */
  const handleChoice = async (picked: VersionChoice) => {
    if (!user || !choice) return;
    const latest = existingEntry ?? null;
    const choosing = choice.event.id;
    if (picked.action === 'delete') {
      requestDeletion({
        // Our deletion isn't an entry. Every stopped one has the other device's.
        entry: latest ?? (choice.kind === 'deletion' ? choice.other! : choice.event),
        base: toEntryBase(latest),
        basePublic: !!latest && !isEncryptedEntry(latest),
        choosing,
      });
      return;
    }

    const { version } = picked;
    const isVersionPrivate = isEncryptedEntry(version);
    const savedPrivately = picked.asPrivate || isVersionPrivate;
    const makePrivate = savedPrivately && !isVersionPrivate;
    setIsChoosing(true);
    try {
      const published = await publishChange(user.pubkey, {
        base: toEntryBase(latest),
        basePublic: !!latest && !isEncryptedEntry(latest),
        kind: savedPrivately ? 'private' : 'public',
        choosing,
        keepTags: !makePrivate,
        build: async () =>
          // The same entry again, text and tags unchanged, unless a public
          // version has to become private.
          makePrivate
            ? buildPrivateEvent(
                version.content,
                version.tags.filter(([name]) => ['d', 'published_at', 'day', 'client'].includes(name))
              )
            : { kind: version.kind, content: version.content, tags: version.tags },
      });
      const { event } = published;
      const readable = isVersionPrivate
        ? queryClient.getQueryData<string>(['decrypted-entry', version.id])
        : version.content;
      if (savedPrivately && readable !== undefined) {
        queryClient.setQueryData(['decrypted-entry', event.id], readable);
      }
      cacheSavedEntry(event);
      queryClient.setQueryData(loadedDayKey({ event, dateString: day.dateString, content: '' }), event);
      reportSaved(published, savedPrivately);
      if (openDayRef.current !== day.dateString) return;
      if (isEdited) {
        // Unsaved writing stays in the editor. It was seen beside both
        // versions, so saving it may replace the chosen one.
        baseRef.current = toEntryBase(event);
        baseIsPrivateRef.current = savedPrivately;
        seededKeyRef.current = `${day.dateString}:${event.id}`;
      } else {
        onOpenChange(false);
      }
    } catch (error) {
      reportSaveFailure(error instanceof SaveStopped ? error.failure : describePublishError(error), {
        isOpen: true,
        comesBack: false,
      });
    } finally {
      setIsChoosing(false);
    }
  };

  const handleSave = async () => {
    if (!user) {
      setShowLoginDialog(true);
      return;
    }

    // Never save while an existing entry is still decrypting or failed to
    // decrypt — an empty/partial editor could overwrite content not yet seen.
    if (blockSaveShare) return;

    if (!hasContent) {
      toast({
        title: 'Empty entry',
        description: 'Please write something before saving.',
        variant: 'destructive',
      });
      return;
    }

    const published = await saveDay();
    if (published) reportSaved(published, isPrivate);
  };

  const handleShareToNostr = async () => {
    if (!user) {
      setShowLoginDialog(true);
      return;
    }

    if (blockSaveShare) return;

    if (!hasContent) {
      toast({
        title: 'No reflection to share',
        description: 'Please write something before sharing.',
        variant: 'destructive',
      });
      return;
    }

    // Share posts all of the day's notes (blank-line separated) — NoteContent
    // renders them as paragraphs in the feed and other clients.
    const trimmedText = joinedNotes;

    // First, save as kind 36669 (encrypted when Private is selected — the
    // kind 1 note below still shares the plaintext by explicit user action).
    // No journal save, no public note.
    const published = await saveDay();
    if (!published) return;
    if (published.status === 'unknown') {
      // No relay has confirmed the journal save, so nothing goes public yet.
      toast(NOT_SHARED_YET);
      return;
    }

    // After saving kind 36669, post as kind 1 note
    // Rotate through day emojis based on day number
    const dayEmojis = ["☀️", "🌿", "🌅", "🌞", "🌻", "⭐️"];
    const dayEmoji = dayEmojis[(day.dayOfYear - 1) % dayEmojis.length];

    // Each note gets its own 🙏 prefix (not just the first).
    const notesBlock = splitNotes(trimmedText)
      .map((note) => `🙏 ${note}`)
      .join('\n\n');

    // Format the content for the kind 1 note
    const noteContent = `Day ${day.dayOfYear} ${dayEmoji}

✨ ${wisdom?.provenance?.wording === 'adaptation' ? quote.text : `"${quote.text}"`}
— ${wisdom?.provenance?.wording === 'adaptation' ? 'After ' : ''}${quote.author}

💫 "${affirmation}"

${notesBlock}

https://gratefulday.space`;

    // Extract mentioned pubkeys and add p tags for proper mention parsing
    const mentionedPubkeys = extractMentionedPubkeys(trimmedText);
    const tags: string[][] = [
      ['t', 'gratefulday'],
      ['t', 'gratefuldayspace'],
      ['d', day.dateString],
      ['day', String(day.dayOfYear)],
      // Add p tags for each mentioned user (required by NIP-27)
      ...mentionedPubkeys.map(pubkey => ['p', pubkey] as [string, string]),
    ];

    publishNote(
      {
        kind: 1,
        content: noteContent,
        tags,
      },
      {
        onSuccess: () => {
          toast({
            title: 'Shared to Nostr! 🌟',
            description: 'Your reflection has been saved and posted to gratefulday.space.',
          });
        },
        onError: (error) => {
          toast({
            title: 'Saved but failed to share',
            description: error.message || 'Your reflection was saved but could not be posted.',
            variant: 'destructive',
          });
        },
      }
    );
  };

  const handleShareClick = () => {
    if (!user) {
      setShowLoginDialog(true);
      return;
    }
    if (blockSaveShare) return;
    if (!hasContent) {
      toast({
        title: 'No reflection to share',
        description: 'Please write something before sharing.',
        variant: 'destructive',
      });
      return;
    }

    // Sharing a private entry posts its text publicly as a kind 1 —
    // interpose an explicit confirm before any plaintext leaves the editor.
    if (isPrivate) {
      setShowShareGuard(true);
      return;
    }

    handleShareToNostr();
  };

  /** Title and text for a delete that didn't happen; says nothing was deleted. */
  const describeDeleteError = (
    error: unknown
  ): { title: string; description: string; variant?: 'destructive' } => {
    const kept = 'Nothing was deleted.';
    const title = "Couldn't delete right now";
    if (error instanceof EntryChangedElsewhereError) {
      return {
        title: 'This day changed on another device',
        description: `${kept} To see the latest version, copy anything you want to keep, then close and reopen this day.`,
        variant: 'destructive',
      };
    }
    if (error instanceof NoWriteRelaysError) return { ...NO_RELAY_TO_DELETE, variant: 'destructive' };
    if (error instanceof EntryDateTooFarAheadError) {
      return { title, description: `${kept} ${DATE_TOO_FAR_AHEAD}` };
    }
    if (error instanceof SignerTimeoutError) {
      return { title, description: `Your signer did not respond. ${kept} Check your signer app and try again.` };
    }
    if (error instanceof RelayAccountChangedError) {
      return { title, description: 'Nothing was deleted, because the signed-in account changed.' };
    }
    if (error instanceof IncompleteRelayReadError || error instanceof RelayListUnresolvedError) {
      return {
        title,
        description: `${kept} Not enough of your relays answered to be sure this wouldn't delete newer writing. Check your connection and try again.`,
      };
    }
    return {
      title: 'Failed to request deletion',
      description: (error instanceof Error && error.message) || 'Please try again.',
      variant: 'destructive',
    };
  };

  const handleDeleteEntry = () => {
    if (!existingEntry || !user) return;

    // Delete the version on screen. After a save in this window that is the
    // event just saved, which `existingEntry` doesn't follow. Until this day
    // has been seeded (a private entry still decrypting), `baseRef` is empty or
    // left over from the last day opened, so use the loaded entry.
    const seeded = seededKeyRef.current?.startsWith(`${day.dateString}:`);
    const base = (seeded && baseRef.current) || toEntryBase(existingEntry);

    const basePublic = seeded && baseRef.current ? !baseIsPrivateRef.current : !isEncryptedEntry(existingEntry);
    requestDeletion({ entry: existingEntry, base, basePublic });
  };

  const requestDeletion = (input: DeleteEntryInput) => {
    if (!user) return;
    deleteEntry(input, {
      onSuccess: ({ status, wasPublic }) => {
        if (savedInWindowRef.current?.dateString === day.dateString) savedInWindowRef.current = null;
        dropUnsavedDay(user.pubkey, day.dateString);
        toast(
          status === 'confirmed'
            ? {
                title: 'Deletion requested',
                description:
                  'Your relays were asked to remove this entry. Removal is best-effort and copies may persist.',
              }
            : notConfirmedMessage(status, 'deletion', wasPublic)
        );
        if (openDayRef.current === day.dateString) onOpenChange(false);
      },
      onError: (error) => {
        if (error instanceof EntryChangedElsewhereError) markCachedDayStale(user.pubkey);
        toast(describeDeleteError(error));
      },
    });
  };

  const canDelete = !stopped && !!existingEntry && !!user && existingEntry.pubkey === user.pubkey;

  const deleteEntryButton = canDelete ? (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          disabled={isDeleting || isSaving}
          className="text-destructive hover:text-destructive hover:bg-destructive/10"
        >
          {isDeleting ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Trash2 className="h-4 w-4 mr-2" />
          )}
          {isDeleting ? 'Deleting…' : 'Delete entry'}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this entry?</AlertDialogTitle>
          <AlertDialogDescription>
            This sends a deletion request to your relays. Most relays honor it,
            but deletion on a decentralized network is best-effort and copies
            may persist.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDeleteEntry}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            Request deletion
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle className="text-2xl font-bold">
              Capture Your Gratitude
            </DialogTitle>
            <DialogDescription className="text-base">
              Day {day.dayOfYear} of 365 · {formatDisplayDate(day.date)}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-8 sm:space-y-10 py-4">
            {/* Quote Section */}
            <div className="p-6 rounded-lg bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/20 dark:to-orange-950/20 border border-amber-200 dark:border-amber-800">
              <div className="flex items-start gap-3">
                <Sparkles className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-1" />
                <div className="space-y-2">
                  <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
                    Daily Wisdom
                  </p>
                  <p className="text-base italic text-amber-800 dark:text-amber-200">
                    {wisdom?.provenance?.wording === 'adaptation' ? quote.text : `"${quote.text}"`}
                  </p>
                  <p className="text-sm text-amber-700 dark:text-amber-300">
                    — {wisdom?.provenance?.wording === 'adaptation' && 'After '}{quote.author}
                  </p>
                  {wisdom && <ReflectOnWisdom wisdom={wisdom} date={day.dateString} onAdd={!isPastDay && !blockSaveShare ? () => {
                    const draft = notes.find((note) => note.status === 'draft');
                    if (draft) editorRefs.current.get(draft.id)?.focus();
                    else addNote();
                  } : undefined} />}
                </div>
              </div>
            </div>

            {/* Affirmation Section */}
            <div className="p-5 rounded-lg bg-gradient-to-br from-rose-50 to-pink-50 dark:from-rose-950/20 dark:to-pink-950/20 border border-rose-200 dark:border-rose-800">
              <p className="text-sm font-medium text-rose-900 dark:text-rose-100 mb-2">
                Daily Affirmation
              </p>
              <p className="text-base italic text-rose-800 dark:text-rose-200">
                "{affirmation}"
              </p>
            </div>

            {/* Gratitude Entry */}
            {wisdomContexts.length > 0 && <div className="space-y-4 border-l-2 border-amber-200 pl-4 dark:border-amber-800">
              <p className="text-xs font-medium text-muted-foreground">Carried into this reflection</p>
              {wisdomContexts.map(({ wisdom: context }) => <div key={context.id} className="space-y-1">
                <p className="text-sm italic">{context.text}</p>
                <p className="text-sm leading-relaxed">{getWisdomPrompt(context)}</p>
                <button type="button" onClick={() => removeWisdomContext(user?.pubkey, day.dateString, context.id)} className="min-h-11 text-xs text-muted-foreground underline underline-offset-4">Remove wisdom context</button>
              </div>)}
              {storageUnavailable && <p className="text-xs text-muted-foreground">Wisdom context is available for this visit, but couldn't be saved on this device.</p>}
            </div>}
            {isReadingStopped ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground p-3 border rounded-md min-h-[80px]">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading your entry…
              </p>
            ) : choice && (
              <ChooseVersion
                stopped={choice}
                latest={existingEntry ?? null}
                busy={isChoosing || isDeleting || isSaving}
                onChoose={handleChoice}
              />
            )}
            {isReadingStopped || (choice && !isEdited) ? null : isPastDay ? (
              /* Past Day - Read Only View */
              <div className="space-y-3">
                <div className="p-4 rounded-lg bg-muted/50 border border-border/50">
                  <div className="flex items-start gap-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <p className="text-sm font-medium text-foreground">
                          {existingEntry ? 'Your Reflection' : 'No Reflection'}
                        </p>
                        {entryIsEncrypted && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            <Lock className="h-3 w-3" />
                            Private
                          </span>
                        )}
                      </div>
                      {existingEntry ? (
                        <div className="space-y-2">
                          {isDecrypting ? (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                              <Loader2 className="h-4 w-4 animate-spin" />
                              Decrypting…
                            </p>
                          ) : decryptError ? (
                            <p className="text-sm text-muted-foreground italic">
                              🔒 Encrypted entry — your current signer can't
                              decrypt it.
                            </p>
                          ) : (
                            /* Committed past entry — same published-card look as
                               today, one card per note, read-only (no Edit). */
                            <div className="space-y-3">
                              {readOnlyNotes.map((note, i) => (
                                <PublishedNoteCard key={i} text={note} />
                              ))}
                            </div>
                          )}
                          <p className="text-xs text-muted-foreground">
                            Last updated: {new Date(existingEntry.created_at * 1000).toLocaleString()}
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground italic">
                          No reflection was recorded for this day.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              /* Today - Editable */
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-sm font-medium text-foreground block">
                    Write your moments of gratitude from today.
                  </label>
                  <p className="text-sm text-muted-foreground">
                    A person, a moment, or something simple. Leave a blank line
                    to add another.
                  </p>
                  {!user && (
                    <p className="text-xs text-muted-foreground">
                      Login to save your reflection
                    </p>
                  )}
                </div>
                {entryQueryFailed && <p className="text-sm text-muted-foreground" role="status">
                  Couldn't check for an existing reflection. Your draft is still here.{' '}
                  <button type="button" className="min-h-11 underline underline-offset-4" onClick={() => void entryQuery.refetch()}>Try again</button>
                </p>}
                {entrySeeding ? (
                  /* Fetching or decrypting the saved day — don't allow save yet. */
                  <p className="flex items-center gap-2 text-sm text-muted-foreground p-3 border rounded-md min-h-[80px]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading your entry…
                  </p>
                ) : entryLocked ? (
                  /* Couldn't decrypt — lock editing so a blank box can't overwrite it. */
                  <p className="text-sm text-muted-foreground italic p-3 border rounded-md bg-muted/50">
                    🔒 This entry is encrypted and your current signer can't
                    decrypt it. Editing is disabled so you don't overwrite
                    content you can't see — switch to a signer that supports
                    NIP-44 to edit it.
                  </p>
                ) : (
                  <>
                    <div className="space-y-3">
                      {notes.map((note) =>
                        note.status === 'published' ? (
                          /* Committed: matches the version on relays. Edit
                             republishes the whole entry on the next save. */
                          <PublishedNoteCard
                            key={note.id}
                            text={note.text}
                            onEdit={() => editNote(note.id)}
                          />
                        ) : (
                          /* Draft: unsaved edits. */
                          <div key={note.id} className="relative">
                            {notes.length > 1 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => removeNote(note.id)}
                                aria-label="Remove this moment"
                                className="absolute top-1.5 right-1.5 z-10 h-6 w-6 text-muted-foreground hover:text-destructive"
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <AutocompleteTextarea
                              ref={(el) => {
                                if (el) editorRefs.current.set(note.id, el);
                                else editorRefs.current.delete(note.id);
                              }}
                              value={note.text}
                              onChange={(value) => updateNote(note.id, value)}
                            />
                          </div>
                        )
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={addNote}
                      className="gap-1.5 h-8 text-muted-foreground -ml-1"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add another moment
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      {filledNoteCount > 1 && `${filledNoteCount} moments · `}
                      {joinedNotes.length} characters
                    </p>
                    {isSaving && restoredRef.current && (
                      <p role="status" className="text-sm text-muted-foreground">
                        Still saving what you wrote earlier. If you add anything now, save again when this finishes.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Whole-day visibility — one control for the ENTIRE entry, sitting
                with the save action, never beside an individual note. */}
            {!isPastDay && !blockSaveShare && (
              <div className="space-y-2">
                {/* Shown even when the signer can't encrypt: a Private save
                    then stops and says to switch to Public, so the person
                    needs the control to do it. */}
                {user && (
                  <div className="rounded-lg border border-border/60 bg-muted/30 p-3 flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium text-foreground">
                        This day's entry
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Private encrypts the whole day so only you can read it.
                        Public posts it to your relays. The date stays visible.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setVisibility({ isPrivate: !isPrivate, chosen: true })}
                      aria-pressed={isPrivate}
                      aria-label={isPrivate ? 'Visibility: Private' : 'Visibility: Public'}
                      className="gap-1.5 h-8 shrink-0"
                    >
                      {isPrivate ? (
                        <>
                          <Lock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                          Private
                        </>
                      ) : (
                        <>
                          <Globe className="h-3.5 w-3.5" />
                          Public
                        </>
                      )}
                    </Button>
                  </div>
                )}
                {showNip44Hint && (
                  <p className="text-xs text-muted-foreground">
                    Your signer doesn't support encryption (NIP-44). Entries
                    will be saved publicly.
                  </p>
                )}
              </div>
            )}

            {/* Action Buttons */}
            {choice || isReadingStopped ? (
              <Button variant="outline" onClick={() => onOpenChange(false)} className="flex ml-auto">
                Close
              </Button>
            ) : isPastDay ? (
              /* Past Day - Close (and Delete when an entry exists) */
              <div className="flex items-center gap-3">
                {deleteEntryButton}
                <Button
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  className="ml-auto"
                >
                  Close
                </Button>
              </div>
            ) : (
              /* Today - Full Action Buttons */
              <div className="flex flex-col sm:flex-row gap-3 justify-end">
                {deleteEntryButton && (
                  <div className="order-4 sm:order-first sm:mr-auto">
                    {deleteEntryButton}
                  </div>
                )}
                <Button
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  className="flex-1 sm:flex-initial order-2 sm:order-1"
                >
                  Close
                </Button>
                <Button
                  onClick={handleSave}
                  disabled={isDeleting || isSaving || isPublishingNote || blockSaveShare || !hasContent}
                  className="min-w-[100px] order-1 sm:order-2"
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      {isEncrypting ? 'Encrypting…' : 'Saving entry…'}
                    </>
                  ) : (
                    <>
                      <Save className="h-4 w-4 mr-2" />
                      Save entry
                    </>
                  )}
                </Button>
                <Button
                  onClick={handleShareClick}
                  disabled={isDeleting || isSaving || isPublishingNote || blockSaveShare || !hasContent}
                  variant="default"
                  className="bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-600 order-3"
                >
                  {isSaving || isPublishingNote ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      {isEncrypting ? 'Encrypting…' : isSaving ? 'Saving...' : 'Sharing...'}
                    </>
                  ) : (
                    <>
                      <Share2 className="h-4 w-4 mr-2" />
                      Share to Nostr
                    </>
                  )}
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Share guard for private entries */}
      <AlertDialog open={showShareGuard} onOpenChange={setShowShareGuard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Share this private entry?</AlertDialogTitle>
            <AlertDialogDescription>
              Sharing posts this text publicly on Nostr. Your journal copy
              stays encrypted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShowShareGuard(false);
                handleShareToNostr();
              }}
            >
              Share publicly
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <LoginDialog
        isOpen={showLoginDialog}
        onClose={() => setShowLoginDialog(false)}
        onLogin={() => {
          setShowLoginDialog(false);
          toast({
            title: 'Welcome! 👋',
            description: 'You can now save your reflections.',
          });
        }}
      />
    </>
  );
}
