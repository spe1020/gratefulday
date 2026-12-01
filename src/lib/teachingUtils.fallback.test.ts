/**
 * Flagged-item fallback (spec R7 option (a); remediation plan §0 r2 item 4;
 * Audit F5a). Fixtures: one flagged item, two flagged in a row, a whole
 * tradition flagged (test-only data override), wrapping, and the list of
 * dates on which the fallback changes what the real data shows.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getTotalDaysInYear } from './gratitudeUtils';
import {
  __setTeachingsForTest,
  getReaderSlotForDay,
  getTeachingForDay,
  resolveVerified,
  type Teaching,
  type TeachingTradition,
} from './teachingUtils';

const reader = (id: number, tradition: TeachingTradition, flagged = false): Teaching =>
  flagged
    ? { id, tradition, category: 'Virtues', scripture: `ref ${id}`, verification: { status: 'flagged', note: 'test' } }
    : { id, tradition, category: 'Virtues', scripture: `ref ${id}`, scriptureQuote: `passage ${id}`, verification: { status: 'verified', note: '' } };

describe('resolveVerified', () => {
  const pool = [reader(1, 'Stoic'), reader(2, 'Stoic', true), reader(3, 'Stoic', true), reader(4, 'Stoic'), reader(5, 'Stoic', true)];

  it('keeps a verified slot', () => {
    expect(resolveVerified(pool, 0)?.id).toBe(1);
  });
  it('skips one flagged item to the next verified one', () => {
    expect(resolveVerified(pool, 2)?.id).toBe(4);
  });
  it('skips two flagged items in a row', () => {
    expect(resolveVerified(pool, 1)?.id).toBe(4);
  });
  it('wraps round within the tradition', () => {
    expect(resolveVerified(pool, 4)?.id).toBe(1);
  });
  it('returns null, without looping, when every item is flagged', () => {
    expect(resolveVerified([reader(1, 'Stoic', true), reader(2, 'Stoic', true)], 1)).toBeNull();
    expect(resolveVerified([], 0)).toBeNull();
  });
  it('treats a "verified" item with no passage as flagged', () => {
    const empty = { ...reader(9, 'Stoic'), scriptureQuote: '' };
    expect(resolveVerified([empty, reader(10, 'Stoic')], 0)?.id).toBe(10);
  });
});

describe('getTeachingForDay with flagged items', () => {
  afterEach(() => __setTeachingsForTest(undefined));

  const traditions: TeachingTradition[] = ['Christian', 'Stoic', 'Buddhist', 'Taoist', 'Jewish', 'Islamic'];
  const data = (flag: (t: TeachingTradition, i: number) => boolean) =>
    traditions.flatMap((t, ti) => Array.from({ length: 7 }, (_, i) => reader(ti * 100 + i, t, flag(t, i))));

  it('shows the same tradition as the slot, never another one', () => {
    __setTeachingsForTest(data((_, i) => i % 2 === 0));
    for (let d = 1; d <= 60; d++) {
      const slot = getReaderSlotForDay(d, undefined, 0, 2026)!;
      const shown = getTeachingForDay(d, undefined, 0, 2026)!;
      expect(shown.tradition).toBe(slot.item.tradition);
      expect(shown.verification.status).toBe('verified');
    }
  });

  it('shows no Reader on the days of a tradition whose items are all flagged', () => {
    __setTeachingsForTest(data((t) => t === 'Islamic'));
    let islamicDays = 0;
    for (let d = 1; d <= 60; d++) {
      const slot = getReaderSlotForDay(d, undefined, 0, 2026)!;
      const shown = getTeachingForDay(d, undefined, 0, 2026);
      if (slot.item.tradition === 'Islamic') {
        islamicDays++;
        expect(shown).toBeNull();
      } else {
        expect(shown?.id).toBe(slot.item.id);
      }
    }
    expect(islamicDays).toBe(10);
  });
});

/**
 * The dates in 2026-2028 (default preferences) on which the real data shows a
 * different Reader from its slot, or none. Attached to the PR (r2 item 4).
 * Regenerate when flagging changes: UPDATE_FALLBACK_DAYS=1 npx vitest run src/lib/teachingUtils.fallback.test.ts
 */
describe('fallback days on the real data', () => {
  const FIXTURE = join(__dirname, '../../scripts/teachings/fixtures/fallback-days.json');
  const current = () => {
    const days: Record<string, [number, number | null]> = {};
    for (const year of [2026, 2027, 2028]) {
      for (let d = 1; d <= getTotalDaysInYear(year); d++) {
        const slot = getReaderSlotForDay(d, undefined, 0, year)!;
        const shown = getTeachingForDay(d, undefined, 0, year);
        if (shown?.id !== slot.item.id) days[`${year}-${d}`] = [slot.item.id, shown?.id ?? null];
      }
    }
    return days;
  };

  if (process.env.UPDATE_FALLBACK_DAYS === '1') {
    it('writes the list', () => writeFileSync(FIXTURE, JSON.stringify(current(), null, 1) + '\n'));
    return;
  }
  it('matches the committed list', () => {
    expect(current()).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
  });
});

describe('formatReaderAttribution', () => {
  it('shows a translator key that carries its year only once (Prep)', async () => {
    const { formatReaderAttribution } = await import('./teachingUtils');
    const t: Teaching = {
      id: 1, tradition: 'Jewish', category: 'Virtues', scripture: 'Psalm 23:1', scriptureQuote: 'x',
      quoteSource: { work: 'Psalm', author: 'Jewish', tradition: 'Jewish', reference: '23:1', edition: 'JPS 1917', translator: 'Jewish Publication Society (1917)', year: 1917, rightsBasis: 'public-domain-us', url: 'https://example.org' },
      verification: { status: 'verified', note: '' },
    };
    expect(formatReaderAttribution(t)).toBe('Psalm 23:1 (Jewish Publication Society, 1917)');
    expect(formatReaderAttribution({ ...t, tradition: 'Stoic', scripture: 'Meditations 4.3', quoteSource: { ...t.quoteSource!, author: 'Marcus Aurelius', translator: 'George Long', year: 1862 } }))
      .toBe('Marcus Aurelius, Meditations 4.3 (George Long, 1862)');
  });
});
