/**
 * Daily Readers fill check (Prep's fill rules, PLANS/…READERS_FILL… §(a);
 * Chief P274/P275). Enforces the rules that a script can decide:
 *
 * - rule 6, length: a P274 selection has 10–60 words; up to 80 only for an id
 *   listed in DYNAMIC_TYPE_CHECKED; never more than 80;
 * - rule 7, spread: no work holds more than half of a tradition's verified
 *   pool; where a tradition has one work, a P274 selection may not sit in a
 *   chapter (surah, book) that then holds more than 3 verified Readers;
 * - rule 8, duplicates: no P274 selection shares a run of 8 or more words
 *   with any other verified Reader. References are not compared: several
 *   editions cite only a chapter (Giles's Zhuangzi), so two different
 *   passages can carry the same reference.
 *
 * Rules 3–5 (theme, stands alone, what to leave out) are for reviewers.
 * A chapter already over 3 before the fill is reported, not failed, because
 * the fill never replaces a verified Reader (rule 1).
 *
 * Output is ids, works and counts only.
 *
 * Usage: node scripts/teachings/fill-check.ts <teachings.json>
 */
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.ts';
import { longestCommonRun, normalizeLoose, words } from './text.ts';

export const MIN_WORDS = 10;
export const MAX_WORDS = 60;
export const HARD_MAX_WORDS = 80;
export const MAX_PER_CHAPTER = 3;
export const DUPLICATE_RUN = 8;

/** Ids over 60 words whose card passed the Dynamic Type check. None yet. */
export const DYNAMIC_TYPE_CHECKED: ReadonlySet<number> = new Set<number>();

type Item = {
  id: number;
  tradition: string;
  scriptureQuote?: string;
  quoteSource?: { work: string; reference: string };
  verification: { status: string; selection?: string };
};

export interface FillProblem {
  id: number | null;
  rule: 'length' | 'spread' | 'duplicate';
  detail: string;
}

export interface FillReport {
  problems: FillProblem[];
  /** Chapters over the limit that hold no P274 selection (pre-existing). */
  notes: string[];
  verifiedByTradition: Record<string, number>;
}

/** The chapter part of a reference: "2:153" → "2", "VII.27" → "VII", "56.11" → "56". */
export function chapterOf(reference: string): string {
  return reference.split(/[:.–-]/)[0].trim();
}

export function wordCount(text: string): number {
  return words(normalizeLoose(text)).length;
}

export function checkFill(items: readonly Item[]): FillReport {
  const problems: FillProblem[] = [];
  const notes: string[] = [];
  const verified = items.filter((i) => i.verification.status === 'verified' && i.scriptureQuote && i.quoteSource);
  const isSelection = (i: Item) => i.verification.selection === 'P274';

  for (const i of verified.filter(isSelection)) {
    const n = wordCount(i.scriptureQuote!);
    if (n < MIN_WORDS) problems.push({ id: i.id, rule: 'length', detail: `${n} words, under ${MIN_WORDS}` });
    else if (n > HARD_MAX_WORDS) problems.push({ id: i.id, rule: 'length', detail: `${n} words, over ${HARD_MAX_WORDS}` });
    else if (n > MAX_WORDS && !DYNAMIC_TYPE_CHECKED.has(i.id)) {
      problems.push({ id: i.id, rule: 'length', detail: `${n} words, over ${MAX_WORDS} without a Dynamic Type check` });
    }
  }

  const verifiedByTradition: Record<string, number> = {};
  const traditions = [...new Set(verified.map((i) => i.tradition))];
  for (const t of traditions) {
    const pool = verified.filter((i) => i.tradition === t);
    verifiedByTradition[t] = pool.length;
    const byWork = new Map<string, Item[]>();
    for (const i of pool) byWork.set(i.quoteSource!.work, [...(byWork.get(i.quoteSource!.work) ?? []), i]);
    for (const [work, list] of byWork) {
      if (byWork.size > 1 && list.length * 2 > pool.length) {
        problems.push({ id: null, rule: 'spread', detail: `${t}: ${work} holds ${list.length} of ${pool.length}` });
      }
    }
    if (byWork.size === 1) {
      const byChapter = new Map<string, Item[]>();
      for (const i of pool) {
        const c = chapterOf(i.quoteSource!.reference);
        byChapter.set(c, [...(byChapter.get(c) ?? []), i]);
      }
      for (const [c, list] of byChapter) {
        if (list.length <= MAX_PER_CHAPTER) continue;
        const sel = list.filter(isSelection);
        const label = `${t}: chapter ${c} holds ${list.length} (ids ${list.map((i) => i.id).join(', ')})`;
        if (sel.length) for (const i of sel) problems.push({ id: i.id, rule: 'spread', detail: label });
        else notes.push(`${label}, before the fill`);
      }
    }
  }

  const norm = verified.map((i) => words(normalizeLoose(i.scriptureQuote!)));
  for (let a = 0; a < verified.length; a++) {
    for (let b = a + 1; b < verified.length; b++) {
      const A = verified[a];
      const B = verified[b];
      if (!isSelection(A) && !isSelection(B)) continue;
      const run = longestCommonRun(norm[a], norm[b]);
      if (run >= Math.min(DUPLICATE_RUN, norm[a].length, norm[b].length)) {
        problems.push({
          id: isSelection(B) ? B.id : A.id,
          rule: 'duplicate',
          detail: `ids ${A.id} and ${B.id}: ${run}-word shared run`,
        });
      }
    }
  }
  return { problems, notes, verifiedByTradition };
}

function main(): void {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: node scripts/teachings/fill-check.ts <teachings.json>');
    process.exit(2);
  }
  const report = checkFill(JSON.parse(readFileSync(path, 'utf8')) as Item[]);
  for (const [t, n] of Object.entries(report.verifiedByTradition)) console.log(`${t}: ${n} verified`);
  for (const n of report.notes) console.log(`note: ${n}`);
  for (const p of report.problems) console.log(`id ${p.id ?? '-'} ${p.rule}: ${p.detail}`);
  console.log(`fill problems: ${report.problems.length}`);
  process.exit(report.problems.length ? 1 : 0);
}

if (isMain(import.meta.url)) main();
