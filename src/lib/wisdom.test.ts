import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAILY_WISDOM } from './data/dailyWisdom';
import { DAILY_WISDOM_EXPANDED } from './data/dailyWisdomExpanded';
import { DAILY_WISDOM_REPLACEMENTS } from './data/dailyWisdomReplacements';
import { DAILY_WISDOM_STATESMEN } from './data/dailyWisdomStatesmen';
import { getDailyWisdom, getWisdomForDate, getWisdomPrompt, WISDOM_REPLACEMENTS_START_DATE, WISDOM_ROTATION, wisdomItemSchema, wisdomWording, type WisdomItem } from './wisdom';
import { formatDateString, getDayOfYear, getQuoteForDay } from './gratitudeUtils';
import { getWisdomHistory, linkWisdomReflection, parseWisdomHistory, recordWisdomInteraction, removeWisdomContext, unlinkWisdomReflections, wisdomStorageKey, wisdomStorageUnavailable } from './wisdomStore';

const wisdom = DAILY_WISDOM[0];
const date = '2026-09-12';

describe('daily wisdom content', () => {
  it('validates every sourced seed and keeps identifiers unique', () => {
    const all = [...DAILY_WISDOM, ...DAILY_WISDOM_EXPANDED, ...DAILY_WISDOM_STATESMEN, ...DAILY_WISDOM_REPLACEMENTS.map(({ item }) => item)];
    expect(DAILY_WISDOM_EXPANDED.length).toBeGreaterThanOrEqual(366);
    expect(DAILY_WISDOM_STATESMEN.length).toBeGreaterThanOrEqual(60);
    expect(WISDOM_ROTATION.length).toBe(DAILY_WISDOM_EXPANDED.length + DAILY_WISDOM_STATESMEN.length);
    expect(new Set(all.map((item) => item.id)).size).toBe(all.length);
    expect(new Set(all.map((item) => item.text)).size).toBe(all.length);
    all.forEach((item) => {
      expect(wisdomItemSchema.safeParse(item).success).toBe(true);
      expect(item.provenance?.url).toMatch(/^https:/);
      expect(item.interpretation).toBeTruthy();
      expect(item.prompt).toBeTruthy();
    });
  });

  it('retains the previous quote selection for historical dates', () => {
    const oldDate = new Date(2026, 8, 11);
    expect(getWisdomForDate(oldDate)).toBeUndefined();
    expect(getDailyWisdom(oldDate)).toEqual(getQuoteForDay(getDayOfYear(oldDate), 2026));
  });

  it('rotates by local calendar day, including DST and leap days', () => {
    expect(getWisdomForDate(new Date(2026, 8, 12))).toEqual(wisdom);
    expect(getWisdomForDate(new Date(2026, 8, 12, 23, 59))).toEqual(wisdom);
    expect(getWisdomForDate(new Date(2026, 8, 18))).toEqual(wisdom);
    expect(getWisdomForDate(new Date(2026, 8, 21))).toEqual(DAILY_WISDOM[3]);
    expect(getWisdomForDate(new Date(2026, 8, 22))).toEqual(DAILY_WISDOM_EXPANDED[0]);
    expect(getWisdomForDate(new Date(2026, 8, 25))).toEqual(DAILY_WISDOM_STATESMEN[0]);
    const collectionFor = (item: WisdomItem) => (DAILY_WISDOM.includes(item) ? DAILY_WISDOM : WISDOM_ROTATION);
    for (const [a, b] of [[new Date(2026, 10, 1), new Date(2026, 10, 2)], [new Date(2028, 1, 29), new Date(2028, 2, 1)]]) {
      const first = getWisdomForDate(a)!;
      const collection = collectionFor(first);
      expect(getWisdomForDate(b)).toBe(collection[(collection.indexOf(first) + 1) % collection.length]);
    }
    const seen = new Set<string>();
    for (let i = 0; i < 366; i += 1) seen.add(getWisdomForDate(new Date(2026, 8, 22 + i))!.id);
    expect(seen.size).toBe(366);
  });

  it('handles optional metadata and labels adaptations instead of claiming a quote', () => {
    const minimal = { id: 'minimal', text: 'A thought', author: 'A writer' };
    expect(wisdomItemSchema.safeParse(minimal).success).toBe(true);
    expect(getWisdomPrompt(minimal)).toMatch(/your life today/);
    expect(wisdomWording(minimal)).toMatch(/not yet verified/);
    expect(wisdomWording({ ...wisdom, provenance: { ...wisdom.provenance!, wording: 'adaptation' } })).toMatch(/Adapted by Grateful Day/);
    expect(wisdomItemSchema.safeParse({ ...wisdom, provenance: { ...wisdom.provenance, url: 'javascript:alert(1)' } }).success).toBe(false);
  });
});

describe('passages replaced from 2027-01-14', () => {
  /** Date, the passage it showed before, the one it shows now, and where that comes from. */
  const replaced = [
    ['2027-01-14', 'epictetus-xxx-v2', 'epictetus-li-v2', 'Section LI'],
    ['2027-02-17', 'marcus-x-26-v2', 'marcus-vii-22-v2', 'Book VII, 22'],
    ['2027-03-07', 'laozi-28-v2', 'laozi-79-v2', 'Chapter 79'],
    ['2027-03-09', 'marcus-ix-37-v2', 'marcus-vii-27-v2', 'Book VII, 27'],
    ['2027-03-10', 'dhammapada-242-v2', 'dhammapada-118-v2', 'Verse 118'],
    ['2027-05-06', 'marcus-vii-36-v2', 'marcus-vii-15-v2', 'Book VII, 15'],
    ['2027-05-10', 'dhammapada-211-v2', 'dhammapada-223-v2', 'Verse 223'],
    ['2027-06-13', 'dhammapada-284-v2', 'dhammapada-6-v2', 'Verse 6'],
    ['2027-08-09', 'marcus-x-25-v2', 'marcus-xii-17-v2', 'Book XII, 17'],
    ['2027-08-11', 'marcus-x-28-v2', 'marcus-vii-73-v2', 'Book VII, 73'],
    ['2027-08-26', 'dhammapada-308-v2', 'dhammapada-163-v2', 'Verse 163'],
    ['2027-09-14', 'marcus-iv-28-v2', 'marcus-iii-7-v2', 'Book III, 7'],
    ['2028-02-18', 'epictetus-xx-v2', 'epictetus-xx-v3', 'Section XX'],
    ['2028-03-13', 'marcus-v-30-v2', 'marcus-viii-59-v2', 'Book VIII, 59'],
    ['2028-03-22', 'epictetus-xl-v2', 'epictetus-xxxv-v2', 'Section XXXV'],
  ];
  const day = (index: number) => new Date(2026, 8, 22 + index);
  const first = 114; // 2027-01-14

  it('keeps every earlier item and their order exactly as they were', () => {
    // SHA-256 of the 471 items and their order at 58a06e1, before the change.
    // Saved Wisdom history refers to these ids: never edit them to make this pass.
    expect(createHash('sha256').update(JSON.stringify([DAILY_WISDOM, WISDOM_ROTATION]), 'utf8').digest('hex'))
      .toBe('a69448ba5701501b419ea9ce15160e6a9b404fb8b408d6c2507bb8e1b73717b0');
  });

  it('shows what it showed before on every date before 2027-01-14', () => {
    for (let i = 0; i < 10; i += 1) expect(getWisdomForDate(new Date(2026, 8, 12 + i))).toBe(DAILY_WISDOM[i % DAILY_WISDOM.length]);
    for (let i = 0; i < first; i += 1) expect(getWisdomForDate(day(i))).toBe(WISDOM_ROTATION[i]);
    expect(formatDateString(day(first - 1))).toBe('2027-01-13');
  });

  it('changes only the 15 passages in the rotation from 2027-01-14, each on its own date, and in the next one', () => {
    const changes = (from: number) => {
      const found: string[][] = [];
      for (let i = from; i < from + WISDOM_ROTATION.length; i += 1) {
        const before = WISDOM_ROTATION[i % WISDOM_ROTATION.length];
        const now = getWisdomForDate(day(i))!;
        if (now !== before) found.push([formatDateString(day(i)), before.id, now.id, now.provenance!.location]);
      }
      return found;
    };
    expect(WISDOM_ROTATION).toHaveLength(465);
    // The iOS app starts the same schedule on the same date.
    expect(WISDOM_REPLACEMENTS_START_DATE).toBe(formatDateString(day(first)));
    expect(changes(first)).toEqual(replaced);
    expect(changes(first + 465).map(([, ...rest]) => rest)).toEqual(replaced.map(([, ...rest]) => rest));
  });

  it('keeps the old reading, question, theme, author and book, and cites its own section', () => {
    expect(DAILY_WISDOM_REPLACEMENTS).toHaveLength(15);
    for (const { replaces, item } of DAILY_WISDOM_REPLACEMENTS) {
      const old = WISDOM_ROTATION.find(({ id }) => id === replaces)!;
      const location = replaced.find(([, id]) => id === replaces)![3];
      expect(item).toEqual({ ...old, id: item.id, text: item.text, provenance: { ...old.provenance, location } });
    }
  });
});

describe('wisdom history persistence', () => {
  beforeEach(() => { localStorage.clear(); });

  it('starts empty, records explicit opens separately, and deduplicates repeated opens', () => {
    expect(getWisdomHistory('alice')).toEqual([]);
    recordWisdomInteraction('alice', wisdom, date, 'opened');
    recordWisdomInteraction('alice', wisdom, date, 'opened');
    expect(getWisdomHistory('alice')).toHaveLength(1);
    expect(getWisdomHistory('alice')[0]).toMatchObject({ active: false, date });
    expect(getWisdomHistory('alice')[0].addedAt).toBeUndefined();
    expect(getWisdomHistory('alice')[0].reflection).toBeUndefined();
  });

  it('persists additions and references without copying writing or crossing accounts', async () => {
    recordWisdomInteraction('alice', wisdom, date, 'added');
    linkWisdomReflection('alice', date, 'saved-event', [wisdom.id], true);
    const raw = localStorage.getItem(wisdomStorageKey('alice'))!;
    expect(parseWisdomHistory(raw)[0].reflection).toMatchObject({ address: `36669:alice:${date}`, eventId: 'saved-event' });
    expect(getWisdomHistory('bob')).toEqual([]);
    vi.resetModules();
    const reloaded = await import('./wisdomStore');
    expect(reloaded.getWisdomHistory('alice')[0].reflection?.eventId).toBe('saved-event');
    expect(Object.keys(parseWisdomHistory(raw)[0])).toEqual(expect.arrayContaining(['wisdom', 'date', 'openedAt', 'addedAt', 'active', 'reflection']));
    expect(raw).not.toContain('content');
  });

  it('does not link a mere open or attach an unchanged existing entry', () => {
    recordWisdomInteraction('alice', wisdom, date, 'opened');
    linkWisdomReflection('alice', date, 'event', [wisdom.id], true);
    expect(getWisdomHistory('alice')[0].reflection).toBeUndefined();
    recordWisdomInteraction('alice', wisdom, date, 'added');
    linkWisdomReflection('alice', date, 'event', [wisdom.id], false);
    expect(getWisdomHistory('alice')[0].reflection).toBeUndefined();
  });

  it('retains separate days, updates saved references, and removes deleted associations', () => {
    recordWisdomInteraction('alice', wisdom, date, 'added');
    recordWisdomInteraction('alice', wisdom, '2026-09-13', 'opened');
    linkWisdomReflection('alice', date, 'first', [wisdom.id], true);
    linkWisdomReflection('alice', date, 'edited', [wisdom.id], false);
    expect(getWisdomHistory('alice')[0].date).toBe('2026-09-13');
    expect(getWisdomHistory('alice')[1].reflection?.eventId).toBe('edited');
    unlinkWisdomReflections('alice', date);
    expect(getWisdomHistory('alice')[1].active).toBe(false);
    expect(getWisdomHistory('alice')[1].reflection).toBeUndefined();
    expect(getWisdomHistory('alice')).toHaveLength(2);
  });

  it('allows removing context without erasing the deliberate interaction', () => {
    recordWisdomInteraction('alice', wisdom, date, 'added');
    removeWisdomContext('alice', date, wisdom.id);
    linkWisdomReflection('alice', date, 'event', [wisdom.id], true);
    expect(getWisdomHistory('alice')[0].active).toBe(false);
    expect(getWisdomHistory('alice')[0].reflection).toBeUndefined();
    expect(getWisdomHistory('alice')[0].addedAt).toBeDefined();
  });

  it('rejects corrupted data and invalid dates while tolerating optional metadata', () => {
    for (const raw of ['[]', 'null', '{broken', '{"version":2,"interactions":[]}']) expect(parseWisdomHistory(raw)).toEqual([]);
    recordWisdomInteraction('alice', wisdom, '2026-02-30', 'added');
    expect(getWisdomHistory('alice')).toEqual([]);
    const item = { wisdom: { id: 'old', text: 'Old thought', author: 'Writer' }, date, openedAt: 1 };
    expect(parseWisdomHistory(JSON.stringify({ version: 1, interactions: [null, item, { ...item, date: 'bad' }] }))).toHaveLength(1);
  });

  it('keeps guests in memory and gracefully handles unavailable browser storage', () => {
    recordWisdomInteraction(undefined, wisdom, date, 'opened');
    expect(getWisdomHistory()).toHaveLength(1);
    expect(localStorage.getItem(wisdomStorageKey())).toBeNull();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    recordWisdomInteraction('limited', wisdom, date, 'added');
    expect(getWisdomHistory('limited')).toHaveLength(1);
    expect(wisdomStorageUnavailable('limited')).toBe(true);
    spy.mockRestore();
  });
});
