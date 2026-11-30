/**
 * Daily Readers locator (Chief P267, condition 1).
 *
 * For each target item, aligns the OLD quote (which may be restricted text)
 * against a public-domain edition's segments and reports where in that
 * edition the passage is. It never outputs text: only the item id, segment
 * keys taken from the public-domain file, and scores.
 *
 * Guarantees, each tested in locate.test.ts:
 * - Output records are built from a fixed set of fields. Keys come from the
 *   public-domain segments file, never from the old data.
 * - Before writing, the serialised output is checked against every 4-word
 *   run of every old quote it read. If one is found, nothing is written and
 *   the script exits non-zero.
 * - Error messages carry ids and file names only.
 *
 * Usage:
 *   node scripts/teachings/locate.ts --old <base teachings.json> --targets <targets.json> --out <result.json>
 *
 * targets.json: [{ "id": 12, "segments": "<path to segments json>", "from"?: "<key>", "to"?: "<key>" }]
 * segments json: an object of key -> public-domain text, in reading order.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { contentWords, normalizeLoose, shingles, words } from './text.ts';
import { isMain } from './is-main.ts';

export interface Target {
  id: number;
  segments: string;
  from?: string;
  to?: string;
}

export interface Segments {
  keys: string[];
  texts: string[];
}

export interface Location {
  id: number;
  segments: string;
  start: string | null;
  end: string | null;
  /** Share of the old quote's content words found in the window. */
  recall: number;
  /** Share of the window's content words found in the old quote. */
  precision: number;
  f1: number;
  windowSegments: number;
}

/** Errors whose messages this script wrote: ids and file names only. */
export class LocateError extends Error {}

const round = (x: number) => Math.round(x * 1000) / 1000;

export function scope(seg: Segments, from?: string, to?: string): Segments {
  let a = 0;
  let b = seg.keys.length - 1;
  if (from !== undefined) {
    a = seg.keys.indexOf(from);
    if (a < 0) throw new LocateError(`scope start key not in segments`);
  }
  if (to !== undefined) {
    b = seg.keys.indexOf(to);
    if (b < 0) throw new LocateError(`scope end key not in segments`);
  }
  return { keys: seg.keys.slice(a, b + 1), texts: seg.texts.slice(a, b + 1) };
}

/** Best contiguous window of up to maxWindow segments, by F1 over content words. */
export function locate(oldQuote: string, seg: Segments, maxWindow = 8): Omit<Location, 'id' | 'segments'> {
  const q = contentWords(oldQuote);
  const qCount = new Map<string, number>();
  for (const w of q) qCount.set(w, (qCount.get(w) ?? 0) + 1);
  const segWords = seg.texts.map(contentWords);

  let best = { start: -1, end: -1, recall: 0, precision: 0, f1: 0 };
  for (let i = 0; i < segWords.length; i++) {
    const wCount = new Map<string, number>();
    let wTotal = 0;
    for (let j = i; j < Math.min(segWords.length, i + maxWindow); j++) {
      for (const w of segWords[j]) {
        wCount.set(w, (wCount.get(w) ?? 0) + 1);
        wTotal++;
      }
      let overlap = 0;
      for (const [w, c] of qCount) overlap += Math.min(c, wCount.get(w) ?? 0);
      const recall = q.length ? overlap / q.length : 0;
      const precision = wTotal ? overlap / wTotal : 0;
      const f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
      if (f1 > best.f1) best = { start: i, end: j, recall, precision, f1 };
    }
  }
  return {
    start: best.start >= 0 ? seg.keys[best.start] : null,
    end: best.end >= 0 ? seg.keys[best.end] : null,
    recall: round(best.recall),
    precision: round(best.precision),
    f1: round(best.f1),
    windowSegments: best.start >= 0 ? best.end - best.start + 1 : 0,
  };
}

/** Throws if any 4-word run of any old quote appears in `serialized`. Names no text. */
export function assertNoOldText(serialized: string, oldQuotes: readonly string[]): void {
  const hay = normalizeLoose(serialized);
  for (const q of oldQuotes) {
    for (const g of shingles(words(normalizeLoose(q)), 4)) {
      if (hay.includes(g)) throw new LocateError('output would contain old quote text; nothing written');
    }
  }
}

export function loadSegments(path: string): Segments {
  const obj = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const keys: string[] = [];
  const texts: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'string') throw new LocateError(`segments file ${path}: non-string value`);
    keys.push(k);
    texts.push(v);
  }
  return { keys, texts };
}

export function run(
  oldItems: { id: number; scriptureQuote?: string }[],
  targets: Target[],
  segmentsFor: (path: string) => Segments,
  maxWindow = 8,
): Location[] {
  const byId = new Map(oldItems.map((t) => [t.id, t]));
  const out: Location[] = [];
  for (const t of targets) {
    const old = byId.get(t.id);
    if (!old || typeof old.scriptureQuote !== 'string') throw new LocateError(`id ${t.id}: no old quote`);
    const seg = scope(segmentsFor(t.segments), t.from, t.to);
    out.push({ id: t.id, segments: t.segments, ...locate(old.scriptureQuote, seg, maxWindow) });
  }
  return out;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): void {
  const oldPath = arg('--old');
  const targetsPath = arg('--targets');
  const outPath = arg('--out');
  const maxWindow = Number(arg('--max-window') ?? 8);
  if (!oldPath || !targetsPath || !outPath) {
    console.error('usage: node scripts/teachings/locate.ts --old <file> --targets <file> --out <file> [--max-window n]');
    process.exit(2);
  }
  try {
    const oldItems = JSON.parse(readFileSync(oldPath, 'utf8')) as { id: number; scriptureQuote?: string }[];
    const targets = JSON.parse(readFileSync(targetsPath, 'utf8')) as Target[];
    const cache = new Map<string, Segments>();
    const segmentsFor = (p: string) => {
      if (!cache.has(p)) cache.set(p, loadSegments(p));
      return cache.get(p)!;
    };
    const result = run(oldItems, targets, segmentsFor, maxWindow);
    const serialized = JSON.stringify(result, null, 2) + '\n';
    assertNoOldText(serialized, oldItems.map((t) => t.scriptureQuote ?? ''));
    writeFileSync(outPath, serialized);
    const low = result.filter((r) => r.f1 < 0.3).map((r) => r.id);
    console.log(`located: ${result.length}; f1 < 0.3: ${low.length}${low.length ? ` (ids ${low.join(', ')})` : ''}`);
  } catch (e) {
    // Only this script's own messages are printed. A parser or runtime error
    // can quote its input (e.g. JSON.parse), so its message is suppressed.
    console.error(e instanceof LocateError ? `locate failed: ${e.message}` : 'locate failed: unexpected error (details suppressed)');
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main();
