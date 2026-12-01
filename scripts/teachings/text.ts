/**
 * Text helpers shared by the Daily Readers scripts. Pure functions, no I/O.
 *
 * Nothing here prints. The scripts that read restricted text (locate,
 * leftover-check) only ever emit ids, coordinates and numbers.
 */
import { createHash } from 'node:crypto';

const QUOTE_CHARS = /["'‘’‚‛“”„‟«»‹›`]/g;
const DASHES = /[‐-―−]/g;

/**
 * Verbatim-check normalisation (plan §1.4: quotation marks and spacing may be
 * modernised, nothing else). Lower-cases, folds quotation marks away, unifies
 * dashes, re-joins words hyphenated across a line break, and collapses
 * whitespace. Other punctuation is kept.
 */
export function normalizeForVerify(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/­/g, '')
    .replace(/(\w)-\s*\n\s*(\w)/g, '$1$2')
    .replace(QUOTE_CHARS, '')
    .replace(DASHES, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Looser form for OCR'd scans: also drops all punctuation. */
export function normalizeLoose(s: string): string {
  return normalizeForVerify(s)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * OCR comparison (verify-quotes' loose mode only). On top of normalizeLoose:
 * drops diacritics (OCR often loses the circumflex in "Qur'ân") and deletes
 * hyphens without a space, so a compound split across a line ("All-\nKnowing",
 * re-joined to "AllKnowing") compares equal to "All-Knowing".
 */
export function normalizeOcr(s: string): string {
  return normalizeLoose(
    s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/(\w)-\s*\n\s*(\w)/g, '$1$2').replace(/-/g, ''),
  );
}

/**
 * Leftover-check normalisation (parent plan §5): lower-case, strip
 * punctuation and quotation marks, collapse whitespace, and map Allah/God to
 * one token (LORD/Lord already fold by lower-casing).
 */
export function normalizeForLeftover(s: string): string {
  return normalizeLoose(s).replace(/\ballah\b/g, 'god');
}

export function words(normalized: string): string[] {
  return normalized.length ? normalized.split(' ') : [];
}

export function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** Word n-gram shingles as a set of joined strings. */
export function shingles(ws: readonly string[], n: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(' '));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Length in words of the longest run of consecutive words shared by a and b. */
export function longestCommonRun(a: readonly string[], b: readonly string[]): number {
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

const STOPWORDS = new Set(
  ('a an and are as at be but by for from has have he her his i in is it its me my not of on or our so ' +
    'that the their them they this to us was we were what which who will with you your thee thou thy ye ' +
    'shall unto hath doth')
    .split(' '),
);

/** Content words for cross-translation alignment: no stopwords, crude plural fold. */
export function contentWords(s: string): string[] {
  return words(normalizeForLeftover(s))
    .filter((w) => !STOPWORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/**
 * Split a quote at marked omissions. Each part must appear, in order, in the
 * source (plan §1.4: omissions are marked with an ellipsis).
 */
export function quoteParts(quote: string): string[] {
  return quote
    .split(/…|\.\s?\.\s?\./)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Longest gap, in normalised characters, that one ellipsis may stand for.
 * Roughly 250 words: enough for an omitted verse or sentence, not enough to
 * join passages from different parts of a work (Audit #53 finding 4).
 */
export const MAX_ELLIPSIS_GAP = 1500;

const WORD_CHAR = /[\p{L}\p{N}]/u;

function atBoundary(hay: string, start: number, end: number): boolean {
  const before = start === 0 ? '' : hay[start - 1];
  const after = end >= hay.length ? '' : hay[end];
  return !(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after));
}

function occurrences(hay: string, part: string, from: number, until: number): number[] {
  const out: number[] = [];
  for (let at = hay.indexOf(part, from); at >= 0 && at <= until; at = hay.indexOf(part, at + 1)) {
    if (atBoundary(hay, at, at + part.length)) out.push(at);
  }
  return out;
}

/**
 * True when every part occurs in `haystack`, in order, each starting and
 * ending on a word boundary, with at most `maxGap` characters between one
 * part and the next. Both already normalised.
 */
export function containsInOrder(
  haystack: string,
  parts: readonly string[],
  maxGap = MAX_ELLIPSIS_GAP,
): { ok: boolean; offset: number } {
  if (parts.length === 0) return { ok: false, offset: -1 };
  const rest = (k: number, from: number): boolean => {
    if (k === parts.length) return true;
    return occurrences(haystack, parts[k], from, from + maxGap).some((at) => rest(k + 1, at + parts[k].length));
  };
  for (const at of occurrences(haystack, parts[0], 0, haystack.length)) {
    if (rest(1, at + parts[0].length)) return { ok: true, offset: at };
  }
  return { ok: false, offset: -1 };
}
