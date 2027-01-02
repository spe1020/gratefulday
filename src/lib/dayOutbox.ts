/**
 * Saves and deletions of a day that not enough relays have yet, per account.
 *
 * Each day has its own localStorage key, so two tabs working on different days
 * can't overwrite each other. What is stored is the signed event: a private
 * entry is there only as ciphertext, a public one is readable text. When
 * storage is unavailable or full, the record lives in memory until the page
 * closes.
 *
 * A record keeps its changes oldest first. An older one stays until a relay has
 * accepted a newer one, because the newer one may still fail. See
 * `dayRules.ts` for what may be sent, and when.
 */

import type { NostrEvent } from '@nostrify/nostrify';
import { restoreEntryTombstone } from '@/lib/entryTombstones';
import { type EntryBase, toEntryBase } from '@/lib/entryVersion';

const PREFIX = 'gratefulday:unsent-day:v1:';

export type ChangeKind = 'public' | 'private' | 'deletion';

export interface DayChange {
  event: NostrEvent;
  kind: ChangeKind;
  /** The version it was written from; null when the day was empty. */
  base: EntryBase | null;
  /** Newest deletion of the day known when it was approved. */
  deletedBefore?: number;
  /** Ids of every event of the day known when it was approved. */
  known: string[];
  /** An older public version may still be on some relay. */
  mayBePublic: boolean;
  /** Relays that have it (`relayKey`). None: not confirmed by any yet. */
  accepted: string[];
  /**
   * `held`: readable text the person since tried to delete or make private. It
   * is never sent again. `stopped`: another device changed the day, so sending
   * it would erase (or bring back) something this browser never showed.
   */
  state: 'sending' | 'held' | 'stopped';
  /** What stopped it: the other device's entry or deletion. */
  other?: NostrEvent;
  /** Retries so far, and when it was last sent or checked (ms). */
  attempts: number;
  lastTry: number;
}

export interface DayRecord {
  pubkey: string;
  dateString: string;
  changes: DayChange[];
  /** A change being written and signed right now, or cut off by a reload. */
  starting?: { kind: ChangeKind; at: number };
  /** Public versions whose text was removed at sign-out. */
  erased: EntryBase[];
}

const keyOf = (pubkey: string, dateString: string) => `${PREFIX}${pubkey}:${dateString}`;

/** Records the browser wouldn't store. */
const inMemory = new Map<string, DayRecord>();
const listeners = new Set<() => void>();
let version = 0;
let signedIn: ReadonlySet<string> | undefined;

function notify(): void {
  version++;
  listeners.forEach((listener) => listener());
}

function parse(key: string, raw: string | null): DayRecord | null {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as DayRecord;
    const { pubkey, dateString, changes, erased } = record;
    const ok =
      keyOf(pubkey, dateString) === key &&
      Array.isArray(erased) &&
      Array.isArray(changes) &&
      changes.every(
        ({ event, known, accepted }) =>
          event.pubkey === pubkey && Array.isArray(known) && Array.isArray(accepted)
      );
    return ok ? record : null;
  } catch {
    return null;
  }
}

function read(key: string): DayRecord | null {
  const kept = inMemory.get(key);
  if (kept) return structuredClone(kept);
  try {
    return parse(key, localStorage.getItem(key));
  } catch {
    return null;
  }
}

function write(key: string, record: DayRecord | null): void {
  inMemory.delete(key);
  try {
    if (record) localStorage.setItem(key, JSON.stringify(record));
    else localStorage.removeItem(key);
  } catch {
    if (!record) return;
    inMemory.set(key, record);
    try {
      localStorage.removeItem(key); // an older state must not come back later
    } catch {
      // Storage is unavailable altogether.
    }
  }
}

export function getDayRecord(pubkey: string, dateString: string): DayRecord | null {
  return read(keyOf(pubkey, dateString));
}

/** Every day of this account with something waiting, oldest day first. */
export function getDayRecords(pubkey: string): DayRecord[] {
  const keys = new Set(inMemory.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) keys.add(localStorage.key(i)!);
  } catch {
    // Storage is unavailable: only what is in memory.
  }
  return [...keys]
    .filter((key) => key.startsWith(`${PREFIX}${pubkey}:`))
    .sort()
    .flatMap((key) => read(key) ?? []);
}

/** Whether the record would survive a reload. */
export function isDayRecordStored({ pubkey, dateString }: DayRecord): boolean {
  return !inMemory.has(keyOf(pubkey, dateString));
}

function update(pubkey: string, dateString: string, change: (record: DayRecord) => void): void {
  const key = keyOf(pubkey, dateString);
  const record = read(key) ?? { pubkey, dateString, changes: [], erased: [] };
  change(record);
  const isEmpty = record.changes.length === 0 && record.erased.length === 0 && !record.starting;
  write(key, isEmpty ? null : record);
  notify();
}

/** Hold readable text back after a try to delete it or make it private. */
function holdPublic(record: DayRecord, kind: ChangeKind): void {
  if (kind === 'public') return;
  for (const change of record.changes) {
    if (change.kind === 'public' && change.state === 'sending') change.state = 'held';
  }
  if (signedIn && !signedIn.has(record.pubkey)) eraseUnwanted(record);
}

/** Readable text the person since deleted or made private: it's never sent again. */
function unwantedText({ changes }: DayRecord): DayChange[] {
  return changes.filter(
    ({ kind, state }, i) =>
      kind === 'public' && (state === 'held' || changes.slice(i + 1).some((newer) => newer.kind !== 'public'))
  );
}

function eraseUnwanted(record: DayRecord): void {
  const unwanted = unwantedText(record);
  record.erased.push(...unwanted.map(({ event }) => toEntryBase(event)!));
  record.changes = record.changes.filter((change) => !unwanted.includes(change));
}

/**
 * A new change is about to be checked, encrypted and signed. Older ones wait
 * for it. Use `claimDay`, which also takes the day's lock.
 */
export function startDayChange(pubkey: string, dateString: string, kind: ChangeKind): void {
  update(pubkey, dateString, (record) => {
    record.starting = { kind, at: Date.now() };
  });
}

export type NewDayChange = Pick<DayChange, 'event' | 'kind' | 'base' | 'deletedBefore' | 'known'> & {
  /** Whether the version it replaces is public. */
  basePublic: boolean;
};

/** The change is signed. Call this before sending it anywhere. */
export function addDayChange(
  pubkey: string,
  dateString: string,
  { basePublic, known, base, ...change }: NewDayChange
): void {
  update(pubkey, dateString, (record) => {
    const { changes, erased } = record;
    delete record.starting;
    // Written from our own version that isn't confirmed yet: what another
    // device did since that one's start may still turn up, and was never seen.
    const replaced = changes.find(({ event }) => event.id === base?.id);
    changes.push({
      ...change,
      base: replaced ? replaced.base : base,
      known: [
        ...new Set([
          ...known,
          ...changes.flatMap((older) => [older.event.id, ...older.known]),
          ...erased.map(({ id }) => id),
        ]),
      ],
      mayBePublic:
        basePublic ||
        erased.length > 0 ||
        changes.some(
          (older) => older.kind === 'public' || older.mayBePublic || (!!older.other && isPublicEntry(older.other))
        ),
      accepted: [],
      state: 'sending',
      attempts: 0,
      lastTry: Date.now(),
    });
  });
}

const isPublicEntry = (event: NostrEvent) =>
  event.kind === 36669 && !event.tags.some(([name]) => name === 'encrypted');

/**
 * The newest change failed for certain: no relay has it. `id` is unset when it
 * was never signed.
 */
export function failDayChange(pubkey: string, dateString: string, kind: ChangeKind, id?: string): void {
  update(pubkey, dateString, (record) => {
    delete record.starting;
    record.changes = record.changes.filter(({ event }) => event.id !== id);
    holdPublic(record, kind);
  });
}

/** A relay has this change, so every older one is replaced. */
export function acceptDayChange(
  pubkey: string,
  dateString: string,
  id: string,
  relay: string,
  isConfirmed: (accepted: string[]) => boolean
): void {
  update(pubkey, dateString, (record) => {
    const index = record.changes.findIndex(({ event }) => event.id === id);
    if (index < 0) return;
    const change = record.changes[index];
    change.accepted = [...new Set([...change.accepted, relay])];
    record.changes.splice(0, isConfirmed(change.accepted) ? index + 1 : index);
    record.erased = [];
  });
}

/** Confirmed or out of date: forget it, and anything older that isn't the only copy of some text. */
export function removeDayChange(pubkey: string, dateString: string, id: string): void {
  update(pubkey, dateString, (record) => {
    const index = record.changes.findIndex(({ event }) => event.id === id);
    record.changes = record.changes.filter((change, i) => i > index || (i < index && change.state === 'stopped'));
  });
}

/** A try that didn't settle it: wait longer before the next one. */
export function delayDayChange(pubkey: string, dateString: string, id: string): void {
  update(pubkey, dateString, (record) => {
    const change = record.changes.find(({ event }) => event.id === id);
    if (!change) return;
    change.attempts++;
    change.lastTry = Date.now();
  });
}

/**
 * Another device changed the day: never send this again by itself. The day
 * shows what the other device did, so a stopped deletion must stop hiding it.
 */
export function stopDayChange(pubkey: string, dateString: string, id: string, other: NostrEvent): void {
  const change = getDayRecord(pubkey, dateString)?.changes.find(({ event }) => event.id === id);
  if (!change) return;
  if (change.kind === 'deletion') {
    restoreEntryTombstone(pubkey, dateString, change.event.created_at, change.deletedBefore);
  }
  update(pubkey, dateString, (record) => {
    const index = record.changes.findIndex(({ event }) => event.id === id);
    record.changes = record.changes.filter((older, i) => i >= index || older.state === 'stopped');
    const stopped = record.changes.find(({ event }) => event.id === id);
    if (stopped) Object.assign(stopped, { state: 'stopped', other });
  });
}

/**
 * The other device seems to have deleted the day too, so there is nothing to
 * choose: send our deletion again. The next try reads the day first, and stops
 * it again if the other device's entry is still there.
 */
export function resumeDeletion(pubkey: string, dateString: string, id: string): void {
  update(pubkey, dateString, (record) => {
    const change = record.changes.find(({ event }) => event.id === id);
    if (change?.kind !== 'deletion' || change.state !== 'stopped') return;
    delete change.other;
    Object.assign(change, { state: 'sending', attempts: 0, lastTry: 0 });
  });
}

/** The change to send next, if any: the newest one that isn't held or stopped. */
export function changeToSend(record: DayRecord): DayChange | undefined {
  return record.changes.filter(({ state }) => state === 'sending').at(-1);
}

/**
 * Whether a public version of a stopped day may be on some relay: one from
 * before our change, or what the other device (`latest`, once read) made of it.
 */
export function mayShowPublic({ mayBePublic, other }: DayChange, latest: NostrEvent | null = null): boolean {
  return mayBePublic || [other, latest].some((event) => !!event && isPublicEntry(event));
}

/** The stopped change the person has to look at, unless a newer one replaced it. */
export function stoppedChange(record: DayRecord | null): DayChange | undefined {
  const newest = record?.changes.at(-1);
  return newest?.state === 'stopped' ? newest : undefined;
}

/**
 * What relays returned, corrected with what this browser knows: waiting
 * changes count even if no relay that answered has them, and stopped ones
 * don't count even if one has.
 */
export function withDayChanges(events: NostrEvent[], records: DayRecord[]): NostrEvent[] {
  const changes = records.flatMap((record) => record.changes);
  if (changes.length === 0) return events;
  const stopped = new Set(changes.filter(({ state }) => state === 'stopped').map(({ event }) => event.id));
  const all = [
    ...events,
    ...changes.flatMap(({ event, other }) => (other ? [event, other] : [event])),
  ].filter(({ id }) => !stopped.has(id));
  return [...new Map(all.map((event) => [event.id, event])).values()];
}

/**
 * Tell the outbox which accounts are signed in. When one signs out, sending
 * stops, and readable text that would never be sent again is removed.
 */
export function setSignedInAccounts(pubkeys: string[]): void {
  const left = [...(signedIn ?? [])].filter((pubkey) => !pubkeys.includes(pubkey));
  signedIn = new Set(pubkeys);
  for (const pubkey of left) {
    for (const existing of getDayRecords(pubkey)) {
      if (!existing.starting && unwantedText(existing).length === 0) continue;
      update(pubkey, existing.dateString, (record) => {
        if (record.starting) holdPublic(record, record.starting.kind);
        eraseUnwanted(record);
      });
    }
  }
}

/** Another tab changed a record. */
function onStorage(e: StorageEvent): void {
  if (e.key === null || e.key.startsWith(PREFIX)) notify();
}

export function subscribeDayOutbox(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/** Changes whenever any record does. */
export const getDayOutboxVersion = () => version;

/** Test-only: forget what isn't in localStorage. */
export function resetDayOutbox(): void {
  inMemory.clear();
  signedIn = undefined;
  notify();
}
