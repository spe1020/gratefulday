import { describe, expect, it } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { DayChange } from './dayOutbox';
import { isConfirmed, judgeDayChange, relayKey, retryRead, writeRelayUrls } from './dayRules';
import { DEFAULT_RELAYS } from './defaultRelays';

const ME = 'a'.repeat(64);
const D = '2026-12-01';
const entry = (id: string, created_at: number, extra: string[][] = []): NostrEvent => ({
  id, pubkey: ME, kind: 36669, created_at, content: id, sig: 's',
  tags: [['d', D], ['day', '335'], ['published_at', '100'], ...extra],
});
const deletion = (id: string, created_at: number): NostrEvent => ({
  id, pubkey: ME, kind: 5, created_at, content: '', sig: 's', tags: [['a', `36669:${ME}:${D}`]],
});
const BASE = entry('base', 100);
/** Ours, dated 200 and written from `base` (dated 100) unless told otherwise. */
const change = (kind: DayChange['kind'], extra: Partial<DayChange> = {}): DayChange => ({
  event: kind === 'deletion' ? deletion('ours', 200) : entry('ours', 200),
  kind, base: { id: 'base', created_at: 100 }, known: ['base'], mayBePublic: true,
  accepted: [], state: 'sending', attempts: 0, lastTry: 0, ...extra,
});
const judge = (c: DayChange, ...events: NostrEvent[]) => {
  const verdict = judgeDayChange(c, events, D);
  return verdict.action === 'stop' ? `stop: ${verdict.other.id}` : verdict.action;
};

describe('a waiting change against a fresh read of the day', () => {
  // What is found, then the verdict for a save and for a deletion.
  it.each<[string, NostrEvent[], string, string]>([
    ['nothing', [], 'send', 'send'],
    ['the version it started from', [BASE], 'send', 'send'],
    ['itself', [change('public').event, change('deletion').event], 'send', 'send'],
    ['something older than that version', [entry('old', 50)], 'send', 'send'],
    ['an older deletion', [deletion('d', 50)], 'send', 'send'],
    ['a newer entry', [entry('theirs', 201)], 'drop', 'drop'],
    ['another entry with the same date', [entry('theirs', 200)], 'drop', 'drop'],
    ["a newer entry this app can't read", [{ ...entry('odd', 300), tags: [['d', D]] }], 'drop', 'drop'],
    ['a newer deletion', [deletion('d', 201)], 'drop', 'send'],
    ['a deletion with the same date', [deletion('d', 200)], 'drop', 'send'],
    ['an unseen entry in between', [entry('theirs', 150)], 'stop: theirs', 'stop: theirs'],
    ['a different entry with the date of the base', [entry('theirs', 100)], 'stop: theirs', 'stop: theirs'],
    ['an unseen deletion in between', [deletion('d', 150)], 'stop: d', 'send'],
    ['a deletion with the date of the base', [deletion('d', 100)], 'stop: d', 'send'],
    ['an unseen entry, and a deletion of it', [entry('theirs', 150), deletion('d', 160)], 'stop: d', 'send'],
    ['a deletion, and an unseen entry after it', [deletion('d', 140), entry('theirs', 150)], 'stop: theirs', 'stop: theirs'],
    ['events by someone else', [{ ...entry('x', 300), pubkey: 'b'.repeat(64) }, { ...deletion('y', 300), pubkey: 'b'.repeat(64) }], 'send', 'send'],
  ])('%s', (_name, events, save, remove) => {
    expect(judge(change('public'), ...events)).toBe(save);
    expect(judge(change('private'), ...events)).toBe(save);
    expect(judge(change('deletion'), ...events)).toBe(remove);
  });

  it('events known when it was approved are not news, such as our own earlier tries', () => {
    const c = { known: ['base', 'earlier', 'undone'] };
    expect(judge(change('public', c), entry('earlier', 150), deletion('undone', 160))).toBe('send');
  });

  it('on a day that was empty: an unseen entry stops it, an earlier deletion does not', () => {
    const c = { base: null, known: [] };
    expect(judge(change('public', c), deletion('d', 150))).toBe('send');
    expect(judge(change('public', c), entry('theirs', 150))).toBe('stop: theirs');
    expect(judge(change('public', { ...c, deletedBefore: 160 }), entry('deleted', 150))).toBe('send');
  });
});

const own = (...flags: [string, 'r' | 'w' | 'rw'][]) => ({
  relays: flags.map(([url, f]) => ({ url, read: f !== 'w', write: f !== 'r' })),
  updatedAt: 1,
});

describe('when a change is confirmed', () => {
  const [DAMUS, NOS, PRIMAL] = DEFAULT_RELAYS.requiredAnswers!.from.map(relayKey);
  const WINE = relayKey('wss://nostr.wine');
  const DITTO = relayKey('wss://relay.ditto.pub');

  it.each<[string, string[], boolean]>([
    ['none', [], false],
    ['one main relay', [DAMUS], false],
    ['one main relay, nostr.wine and Ditto', [NOS, WINE, DITTO], false],
    ['two main relays', [NOS, PRIMAL], true],
  ])('default list: %s', (_name, accepted, expected) => {
    expect(isConfirmed(accepted, DEFAULT_RELAYS)).toBe(expected);
  });

  it('own list: two write relays, or the only one, never none', () => {
    const a = relayKey('wss://a');
    const b = relayKey('wss://b');
    expect(isConfirmed([a], own(['wss://a', 'rw'], ['wss://b', 'w'], ['wss://c', 'w']))).toBe(false);
    expect(isConfirmed([a, b], own(['wss://a', 'rw'], ['wss://b', 'w'], ['wss://c', 'w']))).toBe(true);
    expect(isConfirmed([a], own(['wss://a', 'rw'], ['wss://b', 'r']))).toBe(true);
    expect(isConfirmed([a, b], own(['wss://a', 'rw'], ['wss://b', 'r'], ['wss://c', 'w']))).toBe(false);
    expect(isConfirmed([a], own(['wss://a', 'r']))).toBe(false);
  });

  it('counts a relay listed twice once', () => {
    const list = own(['wss://a', 'rw'], ['wss://A/', 'rw'], ['wss://b', 'rw']);
    expect(writeRelayUrls(list)).toHaveLength(2);
    expect(isConfirmed([relayKey('wss://a'), relayKey('wss://A/')], list)).toBe(false);
    expect(isConfirmed([relayKey('wss://a')], own(['wss://a', 'rw'], ['wss://a/', 'rw']))).toBe(true);
  });
});

describe('the read before a retry on an own list', () => {
  const enough = (list: ReturnType<typeof own>, ...answered: string[]) =>
    retryRead(list).isEnough!(new Set(answered));

  it('with five relays, a majority is not enough: only one may stay silent', () => {
    const list = own(['wss://a', 'rw'], ['wss://b', 'rw'], ['wss://c', 'rw'], ['wss://d', 'rw'], ['wss://e', 'rw']);
    expect(enough(list, 'wss://a', 'wss://b', 'wss://c')).toBe(false);
    expect(enough(list, 'wss://a', 'wss://b', 'wss://c', 'wss://d')).toBe(true);
  });

  it('asks the write relays as well, and still needs a majority of the read relays', () => {
    const list = own(['wss://r1', 'r'], ['wss://r2', 'r'], ['wss://w1', 'w'], ['wss://w2', 'w']);
    expect(retryRead(list).relays).toEqual(['wss://r1', 'wss://r2', 'wss://w1', 'wss://w2']);
    expect(enough(list, 'wss://r1', 'wss://r2')).toBe(false);
    expect(enough(list, 'wss://w1', 'wss://w2', 'wss://r1')).toBe(false);
    expect(enough(list, 'wss://w1', 'wss://r1', 'wss://r2')).toBe(true);
  });

  it('with one write relay, that one has to answer', () => {
    const list = own(['wss://r', 'r'], ['wss://w', 'w']);
    expect(enough(list, 'wss://r')).toBe(false);
    expect(enough(list, 'wss://r', 'wss://w')).toBe(true);
  });

  it('on the default list it is the same read as before a save', () => {
    expect(retryRead(DEFAULT_RELAYS).isEnough).toBeUndefined();
    expect(retryRead(DEFAULT_RELAYS).relays).toHaveLength(5);
  });
});
