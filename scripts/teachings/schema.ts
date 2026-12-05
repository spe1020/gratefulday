/**
 * Daily Readers data schema (remediation plan §0 r2 items 1–4, §3; Audit F1, F5a, F9).
 *
 * PR-A adds this validator and its tests only. The live teachings.json still
 * has the old shape and is checked against this schema from PR-B on.
 *
 * Usage (prints ids and field names only):
 *   node scripts/teachings/schema.ts <teachings.json>
 */
import { readFileSync } from 'node:fs';
import { PD_BY_DEDICATION } from './editions.ts';
import { isMain } from './is-main.ts';

export const TRADITIONS = ['Christian', 'Jewish', 'Islamic', 'Buddhist', 'Taoist', 'Stoic'] as const;
export const RIGHTS_BASES = ['public-domain-us', 'cc0'] as const;
export const STATUSES = ['verified', 'flagged'] as const;

/**
 * Latest publication year that is public domain in the US in 2026: works
 * published in 1930 entered the public domain on 2026-01-01 (95-year term).
 */
export const PD_US_LATEST_YEAR = 1930;

export const SOURCE_FIELDS = ['work', 'author', 'tradition', 'reference', 'edition', 'translator', 'url'] as const;

/**
 * The only keys a Reader, its quoteSource and its verification may carry.
 * Anything else fails, so no text can ride in a field the leftover check
 * doesn't read (Audit #53 finding 2).
 */
export const READER_KEYS = ['id', 'tradition', 'category', 'scripture', 'scriptureQuote', 'quoteSource', 'verification'] as const;
export const QUOTE_SOURCE_KEYS = [...SOURCE_FIELDS, 'year', 'rightsBasis'] as const;
export const VERIFICATION_KEYS = ['status', 'note', 'selection'] as const;

/**
 * Marks a verified Reader whose passage is a new choice for its slot (Chief
 * P274/P275), not a re-sourcing of the slot's old line, so reviewers can tell
 * the two apart. The only allowed value is 'P274'.
 */
export const SELECTIONS = ['P274'] as const;

/** Commentary fields that r2 §0.1 removes; a Reader must not carry them. */
export const FORBIDDEN_FIELDS = ['title', 'body'] as const;

export interface QuoteSource {
  work: string;
  /** The author (Marcus Aurelius, Laozi…) or, for scripture with none, the tradition. */
  author: string;
  tradition: string;
  reference: string;
  edition: string;
  translator: string;
  year: number;
  rightsBasis: (typeof RIGHTS_BASES)[number];
  url: string;
}

export interface Reader {
  id: number;
  tradition: (typeof TRADITIONS)[number];
  category: string;
  /** Display reference; for a verified Reader, equals `${quoteSource.work} ${quoteSource.reference}`. */
  scripture: string;
  /** The passage, verbatim. Absent on a flagged Reader. */
  scriptureQuote?: string;
  quoteSource?: QuoteSource;
  verification: { status: (typeof STATUSES)[number]; note: string; selection?: (typeof SELECTIONS)[number] };
}

export interface SchemaError {
  id: number | null;
  field: string;
  problem: string;
}

const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim() !== '';

export function validateReader(r: Record<string, unknown>): SchemaError[] {
  const id = typeof r.id === 'number' ? r.id : null;
  const errs: SchemaError[] = [];
  const err = (field: string, problem: string) => errs.push({ id, field, problem });

  if (id === null || !Number.isInteger(id)) err('id', 'not an integer');
  if (!TRADITIONS.includes(r.tradition as never)) err('tradition', 'not a known tradition');
  if (!nonEmpty(r.category)) err('category', 'empty');
  for (const f of FORBIDDEN_FIELDS) if (f in r) err(f, 'commentary field must be removed');
  for (const k of Object.keys(r)) {
    if (!READER_KEYS.includes(k as never) && !FORBIDDEN_FIELDS.includes(k as never)) err(k, 'unknown field');
  }
  const unknownIn = (obj: unknown, allowed: readonly string[], prefix: string) => {
    if (obj === undefined) return;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      err(prefix, 'must be an object');
      return;
    }
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) err(`${prefix}.${k}`, 'unknown field');
  };
  unknownIn(r.quoteSource, QUOTE_SOURCE_KEYS, 'quoteSource');
  unknownIn(r.verification, VERIFICATION_KEYS, 'verification');

  const v = r.verification as Record<string, unknown> | undefined;
  if (!v || !STATUSES.includes(v.status as never)) {
    err('verification.status', 'must be verified or flagged');
    return errs;
  }
  if (typeof v.note !== 'string') err('verification.note', 'missing');
  if ('selection' in v) {
    if (!SELECTIONS.includes(v.selection as never)) err('verification.selection', 'must be P274');
    if (v.status !== 'verified') err('verification.selection', 'only a verified Reader is a selection');
  }

  if (v.status === 'flagged') {
    if ('scriptureQuote' in r) err('scriptureQuote', 'a flagged Reader carries no passage text');
    if ('quoteSource' in r) err('quoteSource', 'a flagged Reader has no verified source');
    if (!nonEmpty(v.note)) err('verification.note', 'a flagged Reader must say why');
    return errs;
  }

  // verified
  if (!nonEmpty(r.scriptureQuote)) err('scriptureQuote', 'a verified Reader needs its passage');
  const s = r.quoteSource as Record<string, unknown> | undefined;
  if (!s) {
    err('quoteSource', 'missing');
    return errs;
  }
  for (const f of SOURCE_FIELDS) if (!nonEmpty(s[f])) err(`quoteSource.${f}`, 'empty');
  if (s.tradition !== r.tradition) err('quoteSource.tradition', 'differs from item tradition');
  if (!RIGHTS_BASES.includes(s.rightsBasis as never)) err('quoteSource.rightsBasis', 'must be public-domain-us or cc0');
  if (typeof s.year !== 'number' || !Number.isInteger(s.year)) err('quoteSource.year', 'not an integer');
  else if (s.rightsBasis === 'public-domain-us' && s.year > PD_US_LATEST_YEAR && !PD_BY_DEDICATION.has(s.translator as string)) {
    err('quoteSource.year', `public-domain-us needs publication in ${PD_US_LATEST_YEAR} or earlier`);
  }
  if (nonEmpty(s.url) && !/^https:\/\//.test(s.url as string)) err('quoteSource.url', 'must be https');
  if (nonEmpty(s.work) && nonEmpty(s.reference) && r.scripture !== `${s.work} ${s.reference}`) {
    err('scripture', 'must equal quoteSource.work + " " + quoteSource.reference');
  }
  return errs;
}

export function validateReaders(items: unknown[]): SchemaError[] {
  const errs: SchemaError[] = [];
  const seen = new Set<number>();
  for (const it of items) {
    const r = (it ?? {}) as Record<string, unknown>;
    errs.push(...validateReader(r));
    if (typeof r.id === 'number') {
      if (seen.has(r.id)) errs.push({ id: r.id, field: 'id', problem: 'duplicate' });
      seen.add(r.id);
    }
  }
  return errs;
}

function main(): void {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: node scripts/teachings/schema.ts <teachings.json>');
    process.exit(2);
  }
  const errs = validateReaders(JSON.parse(readFileSync(path, 'utf8')) as unknown[]);
  for (const e of errs) console.log(`id ${e.id ?? '?'} ${e.field}: ${e.problem}`);
  console.log(`schema errors: ${errs.length}`);
  process.exit(errs.length ? 1 : 0);
}

if (isMain(import.meta.url)) main();
