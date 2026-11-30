/** THIRD_PARTY_NOTICES' Daily Readers counts must match the data (Audit F7). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import teachingsData from './teachings.json';

type Item = { verification: { status: string }; quoteSource?: { translator: string } };

describe('THIRD_PARTY_NOTICES Daily Readers', () => {
  it('lists every edition in use with the right count', () => {
    const md = readFileSync(join(__dirname, '../../../THIRD_PARTY_NOTICES.md'), 'utf8');
    const section = md.slice(md.indexOf('## Daily Readers'));
    const rows = [...section.matchAll(/^\| ([^|]+?) \|[^|]+\| (\d+) \|$/gm)].map((m) => [m[1], Number(m[2])] as const);
    const counts = new Map<string, number>();
    for (const t of teachingsData as Item[]) {
      if (t.verification.status !== 'verified' || !t.quoteSource) continue;
      counts.set(t.quoteSource.translator, (counts.get(t.quoteSource.translator) ?? 0) + 1);
    }
    const listed = new Map<string, number>();
    for (const [edition, n] of rows) {
      const translator = [...counts.keys()].find((k) => edition.startsWith(k));
      expect(translator, `no data for notices row: ${edition}`).toBeDefined();
      listed.set(translator!, n);
    }
    expect(listed).toEqual(counts);
  });
});
