import { describe, it, expect } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import { checkTaggedNotes, deletedNoteIds, isShareWithdrawn, sharedNoteDate } from './taggedNoteCheck';
import { IncompleteRelayReadError, type RelayReqClient } from './relayQuery';

const ANN = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const DAY = '2026-06-13';
const SHARED_AT = 1_781_340_000;

function share(id: string, created_at = SHARED_AT, pubkey = ANN, d: string | null = DAY): NostrEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: 1,
    tags: [['t', 'gratefulday'], ['t', 'gratefuldayspace'], ...(d ? [['d', d]] : []), ['day', '164']],
    content: 'Day 164',
    sig: 's',
  };
}

function note(id: string, pubkey = ANN): NostrEvent {
  return { id, pubkey, created_at: SHARED_AT, kind: 1, tags: [['t', 'grateful']], content: 'hi', sig: 's' };
}

function version(created_at: number, isPrivate: boolean, pubkey = ANN, d = DAY): NostrEvent {
  return {
    id: `v-${pubkey.slice(0, 4)}-${created_at}`,
    pubkey,
    created_at,
    kind: 36669,
    tags: [['d', d], ['day', '164'], ['published_at', '1781308800'], ...(isPrivate ? [['encrypted', 'nip44']] : [])],
    content: isPrivate ? 'ciphertext' : 'public text',
    sig: 's',
  };
}

function deletion(created_at: number, tags: string[][], pubkey = ANN): NostrEvent {
  return { id: `del-${created_at}-${tags.length}`, pubkey, created_at, kind: 5, tags, content: '', sig: 's' };
}

const matches = (e: NostrEvent, f: NostrFilter) =>
  (!f.kinds || f.kinds.includes(e.kind)) &&
  (!f.authors || f.authors.includes(e.pubkey)) &&
  (['#a', '#d', '#e'] as const).every(
    (k) => !f[k] || e.tags.some(([n, v]) => `#${n}` === k && f[k]!.includes(v))
  );

/** Relays that each hold `events`; those listed in `silent` never answer. */
function client(events: NostrEvent[], silent: string[] = [], asked: NostrFilter[][] = []): RelayReqClient {
  return {
    async *req(filters, opts) {
      asked.push(filters);
      if (silent.includes(opts?.relays?.[0] ?? '')) {
        await new Promise((resolve) => opts?.signal?.addEventListener('abort', resolve));
        return;
      }
      for (const e of events) if (filters.some((f) => matches(e, f))) yield ['EVENT', 's', e];
      yield ['EOSE', 's'];
    },
  };
}

const RELAYS = ['wss://one', 'wss://two', 'wss://three'];
const check = (notes: NostrEvent[], events: NostrEvent[], silent: string[] = []) =>
  checkTaggedNotes(client(events, silent), RELAYS, notes, new AbortController().signal);
const ids = (events: NostrEvent[]) => events.map((e) => e.id);

describe('sharedNoteDate', () => {
  it('reads the d tag of a #gratefulday note', () => {
    expect(sharedNoteDate(share('s'))).toBe(DAY);
  });
  it('ignores a d tag without #gratefulday, or one that is not a date', () => {
    expect(sharedNoteDate({ ...note('n'), tags: [['t', 'grateful'], ['d', DAY]] })).toBeUndefined();
    expect(sharedNoteDate(share('s', SHARED_AT, ANN, 'hello'))).toBeUndefined();
  });
  it('has no date for an iPhone share, which carries only the day of the year', () => {
    expect(sharedNoteDate(share('s', SHARED_AT, ANN, null))).toBeUndefined();
  });
});

describe('deletedNoteIds', () => {
  it('counts a kind 5 naming the note only when its author signed it', () => {
    const notes = [note('mine'), note('bobs', BOB)];
    const events = [deletion(SHARED_AT + 1, [['e', 'mine']]), deletion(SHARED_AT + 1, [['e', 'bobs']])];
    expect([...deletedNoteIds(notes, events)]).toEqual(['mine']);
  });
});

describe('isShareWithdrawn', () => {
  it('hides a share whose day was made Private after it was posted', () => {
    expect(isShareWithdrawn(share('s'), [version(SHARED_AT - 5, false), version(SHARED_AT + 60, true)])).toBe(true);
  });
  it('keeps a share of a day that was Private when it was shared', () => {
    // Share saves the day first, then posts the note: sharing a private day on purpose.
    expect(isShareWithdrawn(share('s'), [version(SHARED_AT - 1, true)])).toBe(false);
    expect(isShareWithdrawn(share('s'), [version(SHARED_AT, true)])).toBe(false);
  });
  it('keeps a share when the newest version of its day is public', () => {
    expect(isShareWithdrawn(share('s'), [version(SHARED_AT + 60, true), version(SHARED_AT + 120, false)])).toBe(false);
  });
  it('hides a share whose day was deleted after it was posted, or in the same second', () => {
    const address = `36669:${ANN}:${DAY}`;
    expect(isShareWithdrawn(share('s'), [deletion(SHARED_AT + 60, [['a', address]])])).toBe(true);
    expect(isShareWithdrawn(share('s'), [deletion(SHARED_AT, [['a', address]])])).toBe(true);
  });
  it('keeps a share posted after an earlier deletion of its day', () => {
    const address = `36669:${ANN}:${DAY}`;
    expect(isShareWithdrawn(share('s'), [deletion(SHARED_AT - 60, [['a', address]]), version(SHARED_AT - 5, false)])).toBe(false);
  });
  it('ignores versions and deletions of other days and other people', () => {
    expect(
      isShareWithdrawn(share('s'), [
        version(SHARED_AT + 60, true, ANN, '2026-06-14'),
        version(SHARED_AT + 60, true, BOB),
        deletion(SHARED_AT + 60, [['a', `36669:${BOB}:${DAY}`]], BOB),
        deletion(SHARED_AT + 60, [['a', `36669:${ANN}:2026-06-14`]]),
      ])
    ).toBe(false);
  });
});

describe('checkTaggedNotes', () => {
  it('leaves out a note its author deleted, and keeps the rest in order', async () => {
    const events = [deletion(SHARED_AT + 1, [['e', 'gone']])];
    expect(ids(await check([note('kept'), note('gone'), note('also')], events))).toEqual(['kept', 'also']);
  });

  it('ignores a deletion of the note signed by someone else', async () => {
    const events = [deletion(SHARED_AT + 1, [['e', 'n']], BOB)];
    expect(ids(await check([note('n')], events))).toEqual(['n']);
  });

  it('leaves out a website share whose day was made Private or deleted since', async () => {
    const madePrivate = share('private-later');
    const deleted = share('deleted-later', SHARED_AT, BOB);
    const events = [
      version(SHARED_AT - 5, false),
      version(SHARED_AT + 60, true),
      deletion(SHARED_AT + 60, [['a', `36669:${BOB}:${DAY}`]], BOB),
    ];
    expect(ids(await check([madePrivate, deleted, note('other')], events))).toEqual(['other']);
  });

  it('keeps an iPhone share even when an entry for that day of the year went Private', async () => {
    // No year on it, so it can't be tied to one day.
    const iphone = share('iphone', SHARED_AT, ANN, null);
    expect(ids(await check([iphone], [version(SHARED_AT + 60, true)]))).toEqual(['iphone']);
  });

  it('asks only about the notes on the page and the days the shares name', async () => {
    const asked: NostrFilter[][] = [];
    await checkTaggedNotes(client([], [], asked), RELAYS, [share('s'), note('n', BOB)], new AbortController().signal);
    const filters = asked.flat();
    expect(filters).toContainEqual(expect.objectContaining({ kinds: [5], '#e': ['s', 'n'] }));
    expect(filters).toContainEqual(expect.objectContaining({ kinds: [36669], authors: [ANN], '#d': [DAY] }));
    expect(filters).toContainEqual(expect.objectContaining({ kinds: [5], '#a': [`36669:${ANN}:${DAY}`] }));
    expect(filters.some((f) => f.authors?.includes(BOB) && f.kinds?.includes(36669))).toBe(false);
  });

  it('fails rather than show notes it could not check', async () => {
    await expect(check([note('n')], [], ['wss://one', 'wss://two'])).rejects.toBeInstanceOf(IncompleteRelayReadError);
  });

  it('asks nothing for an empty page', async () => {
    const asked: NostrFilter[][] = [];
    expect(await checkTaggedNotes(client([], [], asked), RELAYS, [], new AbortController().signal)).toEqual([]);
    expect(asked).toEqual([]);
  });
});
