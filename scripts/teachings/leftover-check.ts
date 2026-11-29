/**
 * Daily Readers no-leftover check (parent plan §5; Audit checklist F4).
 *
 * Fails when any new passage survives from the old (possibly restricted)
 * quotes at the base commit, exactly or lightly edited. Ids on the §9 kept
 * list are exempt. It reports ids and scores only, never text.
 *
 * Checks, per new item with passage text:
 * - exact: sha256 of the leftover-normalised new text equals that of any old quote;
 * - near: word 5-gram Jaccard >= 0.3 with any old quote;
 * - run: a shared run of 8 or more consecutive words with any old quote.
 *
 * A near or run flag may be cleared in a clearances file, which records the
 * public-domain URL the new text was checked against (never the old text).
 * An exact match can't be cleared.
 *
 * Usage:
 *   node scripts/teachings/leftover-check.ts --old <base teachings.json> --new <teachings.json> [--cleared <clearances.json>] [--out <report.json>]
 *
 * clearances.json: { "<id>": { "pdUrl": "https://...", "note": "..." } }
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { KEPT_IDS } from './strip-restricted.ts';
import { jaccard, longestCommonRun, normalizeForLeftover, sha256, shingles, words } from './text.ts';

export const NEAR_JACCARD = 0.3;
export const RUN_WORDS = 8;

export interface Flag {
  id: number;
  check: 'exact' | 'near' | 'run';
  againstId: number;
  score: number;
  cleared: boolean;
}

export interface Clearance {
  pdUrl: string;
  note?: string;
}

/** Errors whose messages this script wrote: ids only. */
export class LeftoverError extends Error {}

type Item = { id: number; scriptureQuote?: string };

export function check(
  oldItems: Item[],
  newItems: Item[],
  cleared: Record<string, Clearance> = {},
  kept: ReadonlySet<number> = KEPT_IDS,
): Flag[] {
  const old = oldItems
    .filter((t) => typeof t.scriptureQuote === 'string' && t.scriptureQuote.trim() !== '')
    .map((t) => {
      const ws = words(normalizeForLeftover(t.scriptureQuote!));
      return { id: t.id, hash: sha256(ws.join(' ')), ws, sh: shingles(ws, 5) };
    });

  const flags: Flag[] = [];
  for (const n of newItems) {
    if (kept.has(n.id)) continue;
    if (typeof n.scriptureQuote !== 'string' || n.scriptureQuote.trim() === '') continue;
    const ws = words(normalizeForLeftover(n.scriptureQuote));
    const hash = sha256(ws.join(' '));
    const sh = shingles(ws, 5);
    const c = cleared[String(n.id)];
    const isCleared = !!c && typeof c.pdUrl === 'string' && /^https:\/\//.test(c.pdUrl);
    for (const o of old) {
      if (o.hash === hash) {
        flags.push({ id: n.id, check: 'exact', againstId: o.id, score: 1, cleared: false });
        continue;
      }
      const j = jaccard(sh, o.sh);
      if (j >= NEAR_JACCARD) {
        flags.push({ id: n.id, check: 'near', againstId: o.id, score: Math.round(j * 1000) / 1000, cleared: isCleared });
      }
      const run = longestCommonRun(ws, o.ws);
      if (run >= RUN_WORDS) {
        flags.push({ id: n.id, check: 'run', againstId: o.id, score: run, cleared: isCleared });
      }
    }
  }
  return flags;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): void {
  const oldPath = arg('--old');
  const newPath = arg('--new');
  const clearedPath = arg('--cleared');
  const outPath = arg('--out');
  if (!oldPath || !newPath) {
    console.error('usage: node scripts/teachings/leftover-check.ts --old <file> --new <file> [--cleared <file>] [--out <file>]');
    process.exit(2);
  }
  try {
    const oldItems = JSON.parse(readFileSync(oldPath, 'utf8')) as Item[];
    const newItems = JSON.parse(readFileSync(newPath, 'utf8')) as Item[];
    const cleared = clearedPath ? (JSON.parse(readFileSync(clearedPath, 'utf8')) as Record<string, Clearance>) : {};
    const flags = check(oldItems, newItems, cleared);
    if (outPath) writeFileSync(outPath, JSON.stringify(flags, null, 2) + '\n');
    const open = flags.filter((f) => !f.cleared);
    for (const f of open) console.log(`FLAG id ${f.id} ${f.check} vs id ${f.againstId} score ${f.score}`);
    console.log(`flags: ${flags.length}; cleared: ${flags.length - open.length}; open: ${open.length}`);
    process.exit(open.length ? 1 : 0);
  } catch (e) {
    console.error(e instanceof LeftoverError ? `leftover-check failed: ${e.message}` : 'leftover-check failed: unexpected error (details suppressed)');
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
