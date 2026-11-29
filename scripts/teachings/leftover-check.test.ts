import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check, type VerifyResult } from './leftover-check.ts';

const OLD = 'Indeed God is with the patient ones who wait in the long night for the dawn to come';
const old = [{ id: 1, scriptureQuote: OLD }, { id: 2, scriptureQuote: 'Something else entirely about mountains and seas' }];
const none = new Set<number>();

describe('leftover check', () => {
  it('catches an exact leftover after normalising (Allah/God, case, punctuation)', () => {
    const f = check(old, [{ id: 3, scriptureQuote: '"Indeed, ALLAH is with the patient ones who wait in the long night for the dawn to come."' }], {}, none);
    expect(f.some((x) => x.check === 'exact' && x.againstId === 1 && !x.cleared)).toBe(true);
  });

  it('catches a lightly edited leftover against any old quote, not only its own', () => {
    const f = check(old, [{ id: 9, scriptureQuote: 'Truly God is with the patient ones who wait in the long night for the sunrise' }], {}, none);
    expect(f.filter((x) => x.againstId === 1).map((x) => x.check).sort()).toEqual(['near', 'run']);
  });

  it('passes a genuinely different translation', () => {
    expect(check(old, [{ id: 1, scriptureQuote: 'Lo! Allah is with the steadfast.' }], {}, none)).toEqual([]);
  });

  it('exempts kept ids and items with no passage', () => {
    expect(check(old, [{ id: 1, scriptureQuote: OLD }, { id: 5 }], {}, new Set([1]))).toEqual([]);
  });

  describe('clearing (Chief P268)', () => {
    const URL = 'https://ebible.org/kjv/PSA023.htm';
    const item = (id: number, quote: string, translator = 'King James Version', url = URL) => ({
      id,
      scriptureQuote: quote,
      quoteSource: { url, translator },
    });
    const pass = (id: number, over: Partial<VerifyResult> = {}): [number, VerifyResult] => [
      id,
      { id, url: URL, ok: true, strict: true, ocr: false, ...over },
    ];
    const near = 'Truly God is with the patient ones who wait in the long night for the sunrise';
    const clr = (id: number, pdUrl = URL) => ({ [String(id)]: { pdUrl } });
    const run = (n: ReturnType<typeof item>, cleared: Record<string, { pdUrl: string }>, verified: [number, VerifyResult][]) =>
      check(old, [n], cleared, none, new Map(verified));

    it('clears an exact or near flag when all three conditions hold', () => {
      const exact = run(item(3, OLD), clr(3), [pass(3)]);
      expect(exact.some((f) => f.check === 'exact')).toBe(true);
      expect(exact.every((f) => f.cleared)).toBe(true);
      expect(run(item(9, near), clr(9), [pass(9)]).every((f) => f.cleared)).toBe(true);
    });

    it('does not clear when the clearance URL differs from quoteSource.url', () => {
      expect(run(item(3, OLD), clr(3, 'https://example.org/other'), [pass(3)]).some((f) => !f.cleared)).toBe(true);
    });

    it('does not clear an edition that is not approved', () => {
      expect(run(item(3, OLD, 'English Standard Version'), clr(3), [pass(3)]).some((f) => !f.cleared)).toBe(true);
    });

    it('does not clear without a strict, non-OCR verify pass for the same url', () => {
      for (const v of [
        pass(3, { ok: false }),
        pass(3, { strict: false }),
        pass(3, { ocr: true }),
        pass(3, { url: 'https://example.org/other' }),
      ]) {
        expect(run(item(3, OLD), clr(3), [v]).some((f) => !f.cleared)).toBe(true);
      }
      expect(run(item(3, OLD), clr(3), []).some((f) => !f.cleared)).toBe(true);
    });
  });

  it('run-checks every other string field, and never clears those flags', () => {
    const f = check(old, [{ id: 4, verification: { status: 'flagged', note: OLD } }], {}, none);
    expect(f.map((x) => [x.check, x.againstId, x.cleared])).toEqual([['field-run', 1, false]]);
  });

  it('reports ids and scores only', () => {
    const f = check(old, [{ id: 3, scriptureQuote: OLD }], {}, none);
    expect(Object.keys(f[0]).sort()).toEqual(['againstId', 'check', 'cleared', 'id', 'score']);
    expect(JSON.stringify(f)).not.toMatch(/patient|dawn/i);
  });
});

describe('leftover-check CLI', () => {
  it('exits 1 on an open flag and prints no text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'readers-leftover-'));
    const o = join(dir, 'old.json');
    const n = join(dir, 'new.json');
    writeFileSync(o, JSON.stringify(old));
    writeFileSync(n, JSON.stringify([{ id: 3, scriptureQuote: OLD }]));
    const p = spawnSync('node', [join(__dirname, 'leftover-check.ts'), '--old', o, '--new', n], { encoding: 'utf8' });
    expect(p.status).toBe(1);
    expect(p.stdout).toContain('FLAG id 3 exact vs id 1');
    expect(p.stdout + p.stderr).not.toMatch(/patient|dawn/i);
  });

  it('refuses clearances without a verify report', () => {
    const dir = mkdtempSync(join(tmpdir(), 'readers-leftover-'));
    const o = join(dir, 'old.json');
    writeFileSync(o, JSON.stringify(old));
    const c = join(dir, 'c.json');
    writeFileSync(c, '{}');
    const p = spawnSync('node', [join(__dirname, 'leftover-check.ts'), '--old', o, '--new', o, '--cleared', c], { encoding: 'utf8' });
    expect(p.status).toBe(2);
  });
});
