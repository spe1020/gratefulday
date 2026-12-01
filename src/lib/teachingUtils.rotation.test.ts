/**
 * Daily Readers remediation: rotation pin (remediation plan §1.1, §5; Audit F5).
 *
 * The remediation edits passage text and provenance only. Item ids, their
 * traditions and their file order must stay exactly as at main 2b15ce6, and
 * so must the rotation slot for every date from 2026 to 2028 (1,096 dates).
 * The slot is the item rotation lands on before the flagged-item fallback
 * (spec R7); the fallback's own effect is listed by
 * teachingUtils.fallback.test.ts.
 *
 * The fixture was generated from 2b15ce6's teachings.json (byte-identical at
 * 1b1ac3b) with:
 *   UPDATE_ROTATION_PIN=1 npx vitest run src/lib/teachingUtils.rotation.test.ts
 * Never regenerate it in a content PR: a change to it is a rotation change,
 * which r2 requires to be an explicit, listed exception.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getTotalDaysInYear } from './gratitudeUtils';
import { getReaderSlotForDay, getTeachings } from './teachingUtils';

const FIXTURE = join(__dirname, '../../scripts/teachings/fixtures/rotation-2b15ce6.json');
const YEARS = [2026, 2027, 2028];

interface Pin {
  base: string;
  order: [number, string][];
  /** `${year}-${dayOfYear}` -> id, default preferences, no shuffle. */
  days: Record<string, number>;
}

function current(): Pin {
  const days: Record<string, number> = {};
  for (const year of YEARS) {
    for (let d = 1; d <= getTotalDaysInYear(year); d++) {
      // The slot, before the flagged-item fallback: flagging never moves the rotation.
      const slot = getReaderSlotForDay(d, undefined, 0, year);
      days[`${year}-${d}`] = slot ? slot.item.id : -1;
    }
  }
  return { base: '2b15ce6', order: getTeachings().map((t) => [t.id, t.tradition]), days };
}

describe('Daily Readers rotation pin (2b15ce6)', () => {
  if (process.env.UPDATE_ROTATION_PIN === '1') {
    it('writes the fixture', () => {
      writeFileSync(FIXTURE, JSON.stringify(current()) + '\n');
    });
    return;
  }

  const pin = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Pin;
  const now = current();

  it('pins 252 items and 1,096 dates', () => {
    expect(existsSync(FIXTURE)).toBe(true);
    expect(pin.order).toHaveLength(252);
    expect(Object.keys(pin.days)).toHaveLength(1096);
  });

  it('keeps id, tradition and file order', () => {
    expect(now.order).toEqual(pin.order);
  });

  it('chooses the same item on every date from 2026 to 2028', () => {
    const changed = Object.keys(pin.days).filter((k) => now.days[k] !== pin.days[k]);
    expect(changed).toEqual([]);
  });
});
