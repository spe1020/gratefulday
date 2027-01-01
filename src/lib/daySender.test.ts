/** What is kept after a save or deletion, and what a retry does with it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';
import { FakeRelays } from '@/test/fakeRelays';

const A = 'wss://a', B = 'wss://b', C = 'wss://c';
let relays: FakeRelays;
vi.mock('@/lib/relaySend', () => ({
  sendToRelay: (...args: Parameters<FakeRelays['send']>) => relays.send(...args),
}));

import { lockDay, resetDayLocks, stopDaySends } from './dayLock';
import {
  type ChangeKind, acceptDayChange, addDayChange, failDayChange, getDayRecord, getDayRecords, isDayRecordStored,
  resetDayOutbox, resumeDeletion, setSignedInAccounts, startDayChange, stoppedChange, withDayChanges,
} from './dayOutbox';
import { isConfirmed, relayKey } from './dayRules';
import { type DaySenderDeps, retryDay, startDaySender } from './daySender';
import { addEntryTombstone, getEntryTombstones } from './entryTombstones';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const D = '2026-12-01';
const entry = (id: string, created_at: number, { pubkey = ME, secret = false, d = D } = {}): NostrEvent => ({
  id, pubkey, kind: 36669, created_at, content: `text of ${id}`, sig: 's',
  tags: [['d', d], ['day', '335'], ['published_at', '100'], ...(secret ? [['encrypted', 'nip44']] : [])],
});
const deletion = (id: string, created_at: number): NostrEvent => ({
  id, pubkey: ME, kind: 5, created_at, content: '', sig: 's', tags: [['a', `36669:${ME}:${D}`]],
});
const BASE = entry('base', 100);
const list: RelayMetadata = { relays: [A, B, C].map((url) => ({ url, read: true, write: true })), updatedAt: 1 };

/** A change that was signed and reached `accepted`. */
function waiting(event: NostrEvent, kind: ChangeKind, accepted: string[] = [A], base: NostrEvent | null = BASE) {
  const d = kind === 'deletion' ? D : event.tags[0][1];
  addDayChange(event.pubkey, d, {
    event, kind, base: base && { id: base.id, created_at: base.created_at }, known: base ? [base.id] : [], basePublic: true,
  });
  for (const url of accepted) {
    relays.put(url, event);
    acceptDayChange(event.pubkey, d, event.id, relayKey(url), (all) => isConfirmed(all, list));
  }
}
const changed = vi.fn();
let active = ME;
const deps = (pubkey = ME): DaySenderDeps => ({
  client: relays.nostr, pubkey, relayList: async () => list, isActive: () => active === pubkey, onChangedElsewhere: changed,
});
const retry = (pubkey = ME, signal = new AbortController().signal) => retryDay(deps(pubkey), D, signal);
const ids = (pubkey = ME) => getDayRecord(pubkey, D)?.changes.map(({ event, state }) => `${event.id} ${state}`) ?? [];
const sentTo = () => relays.sent.map(({ url, id }) => `${id} to ${url}`).sort();

beforeEach(() => {
  localStorage.clear();
  resetDayOutbox();
  resetDayLocks();
  relays = new FakeRelays([A, B, C]);
  for (const url of [A, B, C]) relays.put(url, BASE);
  active = ME;
  changed.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a retry', () => {
  it.each<[string, NostrEvent, ChangeKind, string | undefined]>([
    ['public to private', entry('private', 200, { secret: true }), 'private', 'private'],
    ['a deletion', deletion('gone', 200), 'deletion', undefined],
  ])('%s: the others get it, the old copy is gone, and it is forgotten', async (_name, event, kind, serving) => {
    waiting(event, kind);
    expect(relays.serving()).toEqual([serving, 'base', 'base']);
    await retry();
    expect(relays.serving()).toEqual([serving, serving, serving]);
    expect(sentTo()).toEqual([`${event.id} to ${B}`, `${event.id} to ${C}`]);
    expect(getDayRecord(ME, D)).toBeNull();
  });

  it('keeps it while only one relay has it', async () => {
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    waiting(entry('mine', 200), 'public');
    await retry();
    expect(getDayRecord(ME, D)!.changes[0]).toMatchObject({ accepted: [relayKey(A)], attempts: 1, state: 'sending' });
  });

  it('sends nothing when too few relays answer, and keeps it', async () => {
    relays.modes = { [B]: 'silent', [C]: 'silent' }; // they would take it
    waiting(entry('mine', 200), 'public');
    await retry();
    expect(relays.sent).toEqual([]);
    expect(ids()).toEqual(['mine sending']);
  });

  it.each<[string, NostrEvent, ChangeKind, NostrEvent]>([
    ['a save, replaced by a newer entry', entry('mine', 200), 'public', entry('theirs', 300)],
    ['a save, after the day was deleted', entry('mine', 200), 'private', deletion('theirs', 300)],
    ['a deletion, after the day was written again', deletion('mine', 200), 'deletion', entry('theirs', 300)],
  ])('never sends something out of date: %s', async (_name, event, kind, theirs) => {
    waiting(event, kind);
    relays.put(C, theirs);
    await retry();
    expect(relays.sent).toEqual([]);
    expect(getDayRecord(ME, D)).toBeNull();
    expect(changed).toHaveBeenCalledWith(D);
  });

  it.each<[string, NostrEvent, ChangeKind, NostrEvent]>([
    ['a save over an entry', entry('mine', 200), 'public', entry('theirs', 150)],
    ['a save over a deletion', entry('mine', 200), 'public', deletion('theirs', 150)],
    ['a deletion of an entry', deletion('mine', 200), 'deletion', entry('theirs', 150)],
  ])('stops for what another device did meanwhile: %s', async (_name, event, kind, theirs) => {
    waiting(event, kind);
    relays.put(C, theirs);
    await retry();
    await retry();
    expect(relays.sent).toEqual([]);
    expect(stoppedChange(getDayRecord(ME, D))).toMatchObject({ event: { id: 'mine' }, other: { id: 'theirs' } });
  });

  it('a stopped deletion no longer hides the day, here or as an event on a relay', async () => {
    const mine = deletion('mine', 200);
    addEntryTombstone(ME, D, 200);
    waiting(mine, 'deletion');
    relays.put(C, entry('theirs', 150));
    await retry();
    expect(getEntryTombstones()).toEqual({});
    const shown = withDayChanges([mine, BASE], getDayRecords(ME)).map(({ id }) => id);
    expect(shown).toEqual(['base', 'theirs']);
  });

  it.each([['their entry is gone', true], ['their entry is still there', false]])(
    'a stopped deletion that goes on reads the day first: %s',
    async (_name, isGone) => {
      waiting(deletion('mine', 200), 'deletion');
      relays.put(C, entry('theirs', 150));
      await retry();
      if (isGone) relays.put(C, deletion('their deletion', 160));
      resumeDeletion(ME, D, 'mine');
      expect(getDayRecord(ME, D)!.changes[0]).toMatchObject({ attempts: 0, lastTry: 0 }); // tried right away
      await retry();
      expect(relays.sent.length > 0).toBe(isGone);
      expect(ids()).toEqual(isGone ? [] : ['mine stopped']);
    }
  );

  it('counts only what the account writes to now', async () => {
    waiting(entry('mine', 200), 'public', [A]);
    const moved = { ...list, relays: list.relays.map((r) => ({ ...r, write: r.url !== A })) };
    await retryDay({ ...deps(), relayList: async () => moved }, D, new AbortController().signal);
    expect(sentTo()).toEqual([`mine to ${B}`, `mine to ${C}`]);
    expect(getDayRecord(ME, D)).toBeNull();
  });
});

describe('a deletion and the relays that only get deletions', () => {
  it('copies it there once, when the first relay accepts it, and never counts that', async () => {
    const ditto = 'wss://ditto';
    const withCopy = { ...list, deletionRelays: [ditto] };
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    waiting(deletion('gone', 200), 'deletion', []);
    const run = () => retryDay({ ...deps(), relayList: async () => withCopy }, D, new AbortController().signal);
    await run();
    expect(ids()).toEqual(['gone sending']);
    relays.modes = {};
    await run();
    expect(ids()).toEqual([]);
    expect(relays.sent.filter(({ url }) => url === ditto)).toHaveLength(1);
  });
});

describe('a newer change while one is waiting', () => {
  const OLD = entry('old', 200);

  it('holds the older one while it is being signed, and replaces it once accepted', async () => {
    waiting(OLD, 'public');
    startDayChange(ME, D, 'public');
    const unlock = await lockDay(ME, D);
    expect(await retry()).toBe(false); // the save has the day
    waiting(entry('new', 300), 'public', [], OLD);
    unlock();
    expect(ids()).toEqual(['old sending', 'new sending']);
    await retry();
    expect(new Set(relays.sent.map(({ id }) => id))).toEqual(new Set(['new']));
    expect(getDayRecord(ME, D)).toBeNull();
  });

  // Audit, condition 3: only readable text is held back.
  it.each<[string, NostrEvent, ChangeKind, ChangeKind, string]>([
    ['a failed deletion holds a public save', OLD, 'public', 'deletion', 'held'],
    ['a failed private save holds a public save', OLD, 'public', 'private', 'held'],
    ['a failed public save resumes it', OLD, 'public', 'public', 'sending'],
    ['a failed deletion resumes a switch to private', entry('old', 200, { secret: true }), 'private', 'deletion', 'sending'],
    ['a failed private save resumes a deletion', deletion('old', 200), 'deletion', 'private', 'sending'],
  ])('%s', async (_name, event, kind, failed, state) => {
    waiting(event, kind);
    startDayChange(ME, D, failed);
    failDayChange(ME, D, failed);
    expect(ids()).toEqual([`old ${state}`]);
    await retry();
    expect(relays.sent.length > 0).toBe(state === 'sending');
  });

  it.each<[ChangeKind, string]>([['private', 'held'], ['deletion', 'held'], ['public', 'sending']])(
    'the same after a reload before it was signed: %s',
    async (kind, state) => {
      relays.modes = { [B]: 'refuses', [C]: 'refuses' };
      waiting(OLD, 'public');
      startDayChange(ME, D, kind);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60_000);
      await retry();
      expect(getDayRecord(ME, D)!.starting).toBeUndefined();
      expect(ids()).toEqual([`old ${state}`]);
      expect(relays.sent.length > 0).toBe(state === 'sending');
    }
  );

  it('without cross-tab locks, another tab may still be signing: nothing is sent', async () => {
    waiting(OLD, 'public');
    startDayChange(ME, D, 'private');
    expect(await retry()).toBe(false);
    expect(relays.sent).toEqual([]);
    expect(getDayRecord(ME, D)!.starting?.kind).toBe('private');
  });

  it("two saves in a row: another device's entry from before both still stops them", async () => {
    waiting(entry('first', 200), 'public', [A]);
    waiting(entry('second', 300), 'public', [A], entry('first', 200));
    relays.put(C, entry('theirs', 150));
    await retry();
    expect(relays.sent).toEqual([]);
    expect(stoppedChange(getDayRecord(ME, D))).toMatchObject({ event: { id: 'second' }, other: { id: 'theirs' } });
  });

  it('three in a row: the first one, still on a silent relay, is our own', async () => {
    waiting(entry('first', 200), 'public', [B]);
    waiting(entry('second', 300), 'public', [A], entry('first', 200));
    waiting(entry('third', 400), 'public', [A], entry('second', 300));
    await retry();
    expect(relays.serving()).toEqual(['third', 'third', 'third']);
  });

  it('our own older tries on relays are not taken for another device', async () => {
    waiting(OLD, 'public');
    waiting(entry('new', 300), 'public', [B], BASE);
    relays.modes = {};
    await retry();
    expect(relays.serving()).toEqual(['new', 'new', 'new']);
  });
});

describe('accounts', () => {
  it("another account's changes wait, and are never mixed up on the same date", async () => {
    waiting(entry('mine', 200), 'public');
    waiting(entry('hers', 200, { pubkey: OTHER }), 'public', [A], null);
    await retry();
    expect(new Set(relays.sent.map(({ id }) => id))).toEqual(new Set(['mine']));
    expect(ids(OTHER)).toEqual(['hers sending']);
  });

  it('sends nothing when the account changes during the read', async () => {
    waiting(entry('mine', 200), 'public');
    relays.onRead = () => { active = OTHER; };
    await retry();
    expect(relays.sent).toEqual([]);
    expect(ids()).toEqual(['mine sending']);
  });

  it('stops what is being sent when the account changes', async () => {
    waiting(entry('mine', 200), 'public');
    const controller = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const send = relays.send;
    relays.send = (url, event, opts) => { signals.push(opts?.signal); controller.abort(); return send(url, event, opts); };
    await retry(ME, controller.signal);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(relays.sent).toEqual([]);
  });

  it('signing out removes held text but keeps its id and date, and keeps the rest', () => {
    setSignedInAccounts([ME]);
    waiting(entry('held', 200), 'public');
    failDayChange(ME, D, 'deletion');
    waiting(entry('other day', 200, { d: '2026-12-02' }), 'public');
    expect(JSON.stringify(localStorage)).toContain('text of held');
    setSignedInAccounts([]);
    expect(JSON.stringify(localStorage)).not.toContain('text of held');
    expect(getDayRecord(ME, D)).toMatchObject({ changes: [], erased: [{ id: 'held', created_at: 200 }] });
    expect(getDayRecord(ME, '2026-12-02')!.changes).toHaveLength(1);
  });

  it.each<[ChangeKind, NostrEvent, boolean]>([
    ['deletion', deletion('newer', 300), false],
    ['private', entry('newer', 300, { secret: true }), false],
    ['public', entry('newer', 300), true],
  ])('signing out while a newer %s is unconfirmed: does the older public text stay?', (kind, newer, stays) => {
    setSignedInAccounts([ME]);
    waiting(entry('old', 200), 'public');
    waiting(newer, kind, [], entry('old', 200));
    setSignedInAccounts([]);
    expect(JSON.stringify(localStorage).includes('text of old')).toBe(stays);
    expect(ids()).toContain('newer sending');
  });

  it('so does text held when a deletion fails after signing out', () => {
    setSignedInAccounts([ME]);
    waiting(entry('old', 200), 'public');
    waiting(deletion('gone', 300), 'deletion', []);
    setSignedInAccounts([]);
    failDayChange(ME, D, 'deletion', 'gone');
    expect(JSON.stringify(localStorage)).not.toContain('text of old');
  });

  it('text that becomes held after signing out goes too', () => {
    setSignedInAccounts([ME]);
    waiting(entry('held', 200), 'public');
    startDayChange(ME, D, 'private');
    setSignedInAccounts([]);
    failDayChange(ME, D, 'private');
    expect(JSON.stringify(localStorage)).not.toContain('text of held');
  });
});

describe('tabs', () => {
  it('one send of a day at a time', async () => {
    waiting(entry('mine', 200), 'public');
    const [first, second] = await Promise.all([retry(), retry()]);
    expect([first, second].sort()).toEqual([false, true]);
    expect(sentTo()).toEqual([`mine to ${B}`, `mine to ${C}`]);
  });

  it('uses the lock the browser shares between tabs, where there is one', async () => {
    const request = vi.fn(async (_name: string, _opts: object, run: (lock: null) => unknown) => run(null));
    vi.stubGlobal('navigator', { locks: { request } });
    waiting(entry('mine', 200), 'public');
    expect(await retry()).toBe(false);
    expect(request.mock.calls[0].slice(0, 2)).toMatchObject([expect.stringContaining(`${ME}:${D}`), { ifAvailable: true }]);
    expect(relays.sent).toEqual([]);
  });

  it('a save stops a running retry, which then sends nothing', async () => {
    waiting(entry('mine', 200), 'public');
    relays.onRead = () => stopDaySends(ME, D);
    await retry();
    expect(relays.sent).toEqual([]);
    expect(getDayRecord(ME, D)!.changes[0].attempts).toBe(0);
  });
});

describe('storage', () => {
  it('a full or blocked storage: kept in memory, and still sent', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    waiting(entry('mine', 200), 'public');
    expect(isDayRecordStored(getDayRecord(ME, D)!)).toBe(false);
    await retry();
    expect(relays.serving()).toEqual(['mine', 'mine', 'mine']);
    expect(getDayRecords(ME)).toEqual([]);
  });

  it('ignores records that make no sense', () => {
    const key = `gratefulday:unsent-day:v1:${ME}:${D}`;
    for (const raw of ['{', 'null', '{}', JSON.stringify({ pubkey: OTHER, dateString: D, changes: [], erased: [] })]) {
      localStorage.setItem(key, raw);
      expect(getDayRecords(ME)).toEqual([]);
    }
  });
});

describe('when it tries', () => {
  const start = () => startDaySender(deps());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const reads = () => relays.reads.length / 3;
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_796_000_000_000 });
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
  });

  it('after 30 seconds, then 2, 10 and every 30 minutes', async () => {
    waiting(entry('mine', 200), 'public');
    await pass(1);
    const stop = start();
    // Loading the page counts as a reason to look soon: this first one is at 30 s anyway.
    await pass(29_000);
    expect(reads()).toBe(0);
    await pass(2000);
    expect(reads()).toBe(1);
    for (const [minutes, total] of [[2, 2], [10, 3], [30, 4], [30, 5]]) {
      await pass(minutes * 60_000 - 20_000);
      expect(reads()).toBe(total - 1);
      await pass(25_000);
      expect(reads()).toBe(total);
    }
    stop();
    await pass(3_600_000);
    expect(reads()).toBe(5);
  });

  it('right after the page loads, or the connection is back, if the last try is a while ago', async () => {
    waiting(entry('mine', 200), 'public');
    await pass(3_600_000);
    const stop = start();
    await pass(10);
    expect(reads()).toBe(1);
    await pass(60_000);
    expect(reads()).toBe(1);
    window.dispatchEvent(new Event('online'));
    await pass(10);
    expect(reads()).toBe(2);
    stop();
  });

  it('picks up a change that is made while it runs, and stops when it is confirmed', async () => {
    const stop = start();
    await pass(1000);
    waiting(entry('mine', 200), 'public');
    relays.modes = {};
    await pass(31_000);
    expect(relays.serving()).toEqual(['mine', 'mine', 'mine']);
    await pass(3_600_000);
    expect(reads()).toBe(1);
    stop();
  });
});
