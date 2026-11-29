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
 * Every other string field of a new item (reference, notes, provenance) gets
 * the run check too, so old text can't ride in a field that isn't the passage.
 *
 * Clearing a flag (Chief P268; Audit #53 finding 5). A flag of any kind,
 * exact included, is cleared only when all of these hold:
 * 1. the clearances file has an entry for the id whose pdUrl equals the
 *    item's quoteSource.url;
 * 2. the item's translator is on APPROVED_TRANSLATORS (editions.ts);
 * 3. the verify-quotes report passes the item in strict mode, against a
 *    non-OCR pinned copy, for that same url.
 * The PR body lists every exact clearance (condition 4) for Audit to check.
 * Flags on fields other than the passage are never cleared.
 *
 * Usage:
 *   node scripts/teachings/leftover-check.ts --old <base teachings.json> --new <teachings.json>
 *     [--cleared <clearances.json> --verified <verify-quotes report.json>] [--out <report.json>]
 *
 * clearances.json: { "<id>": { "pdUrl": "https://...", "note": "..." } }
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { KEPT_IDS } from './strip-restricted.ts';
import { jaccard, longestCommonRun, normalizeForLeftover, sha256, shingles, words } from './text.ts';
import { isMain } from './is-main.ts';
import { APPROVED_TRANSLATORS } from './editions.ts';

export const NEAR_JACCARD = 0.3;
export const RUN_WORDS = 8;

export interface Flag {
  id: number;
  check: 'exact' | 'near' | 'run' | 'field-run';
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

type Item = { id: number; scriptureQuote?: string; quoteSource?: { url?: string; translator?: string } } & Record<string, unknown>;

/** The fields of a verify-quotes result this check relies on. */
export interface VerifyResult {
  id: number;
  url: string | null;
  ok: boolean;
  strict: boolean;
  ocr: boolean;
}

function otherStrings(item: Record<string, unknown>): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key: string) => {
    if (key === 'scriptureQuote') return;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, ''));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  for (const [k, v] of Object.entries(item)) walk(v, k);
  return out;
}

/** Whether the item meets P268 conditions 1-3. */
export function clearable(
  n: Item,
  cleared: Record<string, Clearance>,
  verified: ReadonlyMap<number, VerifyResult>,
  approved: ReadonlySet<string> = APPROVED_TRANSLATORS,
): boolean {
  const c = cleared[String(n.id)];
  const url = n.quoteSource?.url;
  if (!c || typeof c.pdUrl !== 'string' || !url || c.pdUrl !== url) return false;
  if (!approved.has(n.quoteSource?.translator ?? '')) return false;
  const v = verified.get(n.id);
  return !!v && v.ok && v.strict && !v.ocr && v.url === url;
}

export function check(
  oldItems: Item[],
  newItems: Item[],
  cleared: Record<string, Clearance> = {},
  kept: ReadonlySet<number> = KEPT_IDS,
  verified: ReadonlyMap<number, VerifyResult> = new Map(),
  approved: ReadonlySet<string> = APPROVED_TRANSLATORS,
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

    for (const str of otherStrings(n)) {
      const ws = words(normalizeForLeftover(str));
      for (const o of old) {
        const run = longestCommonRun(ws, o.ws);
        if (run >= RUN_WORDS) flags.push({ id: n.id, check: 'field-run', againstId: o.id, score: run, cleared: false });
      }
    }

    if (typeof n.scriptureQuote !== 'string' || n.scriptureQuote.trim() === '') continue;
    const ws = words(normalizeForLeftover(n.scriptureQuote));
    const hash = sha256(ws.join(' '));
    const sh = shingles(ws, 5);
    const isCleared = clearable(n, cleared, verified, approved);
    for (const o of old) {
      if (o.hash === hash) {
        flags.push({ id: n.id, check: 'exact', againstId: o.id, score: 1, cleared: isCleared });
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
  const verifiedPath = arg('--verified');
  const outPath = arg('--out');
  if (!oldPath || !newPath || (clearedPath && !verifiedPath)) {
    console.error('usage: node scripts/teachings/leftover-check.ts --old <file> --new <file> [--cleared <file> --verified <file>] [--out <file>]');
    process.exit(2);
  }
  try {
    const oldItems = JSON.parse(readFileSync(oldPath, 'utf8')) as Item[];
    const newItems = JSON.parse(readFileSync(newPath, 'utf8')) as Item[];
    const cleared = clearedPath ? (JSON.parse(readFileSync(clearedPath, 'utf8')) as Record<string, Clearance>) : {};
    const verified = new Map<number, VerifyResult>();
    if (verifiedPath) {
      for (const v of JSON.parse(readFileSync(verifiedPath, 'utf8')) as VerifyResult[]) verified.set(v.id, v);
    }
    const flags = check(oldItems, newItems, cleared, KEPT_IDS, verified);
    if (outPath) writeFileSync(outPath, JSON.stringify(flags, null, 2) + '\n');
    const open = flags.filter((f) => !f.cleared);
    for (const f of open) console.log(`FLAG id ${f.id} ${f.check} vs id ${f.againstId} score ${f.score}`);
    const exactCleared = [...new Set(flags.filter((f) => f.check === 'exact' && f.cleared).map((f) => f.id))];
    if (exactCleared.length) console.log(`exact clearances (list each in the PR, P268): ids ${exactCleared.join(', ')}`);
    console.log(`flags: ${flags.length}; cleared: ${flags.length - open.length}; open: ${open.length}`);
    process.exit(open.length ? 1 : 0);
  } catch (e) {
    console.error(e instanceof LeftoverError ? `leftover-check failed: ${e.message}` : 'leftover-check failed: unexpected error (details suppressed)');
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main();
