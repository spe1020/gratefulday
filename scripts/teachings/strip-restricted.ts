/**
 * Daily Readers remediation, step 0 (plan §1.3): write a working copy of
 * teachings.json with the restricted text removed, before anyone works on
 * the content.
 *
 * This script uses no AI tool. It keeps `scriptureQuote` only for the ids on
 * the §9 "usable as is" list (public-domain translations), and removes
 * `scriptureQuote` and `body` from every other item. `body` is commentary,
 * which r2 §0.1 removes from the data anyway, so it is dropped for every item.
 *
 * It prints only ids and counts, never quote text.
 *
 * Usage:
 *   node scripts/teachings/strip-restricted.ts <input teachings.json> <output working-copy.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isMain } from './is-main.ts';

/**
 * §9 of RESEARCH/GRATEFUL_DAY_PHASE1_RISK_RECONCILIATION_AND_TEACHINGS_LICENSING_2026_11_25.md:
 * quotes in a US public-domain translation. Being on this list does not make a
 * quote verified: each one is still checked word for word against its edition.
 */
export const KEPT_IDS: ReadonlySet<number> = new Set([
  // Stoic: Long
  80, 232, 233, 235, 236, 244, 245, 248, 250,
  // Stoic: Carter, Higginson (blend), Gummere, Basore I, Miller.
  // Not 247 or 251: Basore vol. II (1932) isn't confirmed PD; they stay flagged
  // until Seth decides on Stewart (1889), and then get the normal checks (Audit #53 finding 3).
  72, 25, 83, 252, 71, 241, 240,
  // Tanakh: JPS 1917 (edited)
  160,
  // Bible: same wording in KJV
  8, 140,
]);

interface Teaching {
  id: number;
  tradition: string;
  category: string;
  title: string;
  body?: string;
  scripture: string;
  scriptureQuote?: string;
}

interface WorkingItem {
  id: number;
  tradition: string;
  category: string;
  title: string;
  scripture: string;
  /** Present only for ids in KEPT_IDS. */
  keptQuote?: string;
}

export function strip(items: Teaching[]): WorkingItem[] {
  return items.map((t) => {
    const out: WorkingItem = {
      id: t.id,
      tradition: t.tradition,
      category: t.category,
      title: t.title,
      scripture: t.scripture,
    };
    if (KEPT_IDS.has(t.id) && typeof t.scriptureQuote === 'string') {
      out.keptQuote = t.scriptureQuote;
    }
    return out;
  });
}

function main(): void {
  try {
    mainUnguarded();
  } catch (e) {
    // A parser error can quote its input, so only this script's own messages are printed.
    console.error(e instanceof StripError ? `strip failed: ${e.message}` : 'strip failed: unexpected error (details suppressed)');
    process.exit(1);
  }
}

/** Errors whose messages this script wrote: ids and key names only. */
export class StripError extends Error {}

function mainUnguarded(): void {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: node scripts/teachings/strip-restricted.ts <input> <output>');
    process.exit(2);
  }
  const items = JSON.parse(readFileSync(input, 'utf8')) as Teaching[];
  const working = strip(items);

  const allowedKeys = new Set(['id', 'tradition', 'category', 'title', 'scripture', 'keptQuote']);
  for (const w of working) {
    for (const k of Object.keys(w)) {
      if (!allowedKeys.has(k)) throw new StripError(`unexpected key ${k} on id ${w.id}`);
    }
    if (w.keptQuote !== undefined && !KEPT_IDS.has(w.id)) {
      throw new StripError(`quote kept on id ${w.id}, which is not on the kept list`);
    }
  }
  const missing = [...KEPT_IDS].filter((id) => !working.some((w) => w.id === id && w.keptQuote));
  if (missing.length) throw new StripError(`kept ids without a quote: ${missing.join(', ')}`);

  writeFileSync(output, JSON.stringify(working, null, 2) + '\n');
  const kept = working.filter((w) => w.keptQuote !== undefined).length;
  console.log(`items: ${working.length}; quotes kept: ${kept}; quotes removed: ${working.length - kept}; bodies removed: ${working.length}`);
  console.log(`kept ids: ${[...KEPT_IDS].sort((a, b) => a - b).join(', ')}`);
}

if (isMain(import.meta.url)) main();
