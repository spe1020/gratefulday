/**
 * Daily Readers verbatim check (parent plan §5; Audit checklist F3).
 *
 * For every verified Reader, fetches its edition (as pinned in a sources
 * manifest) and confirms the passage is a contiguous excerpt of it, with
 * omissions only where an ellipsis marks them. Run locally, not in CI,
 * because it fetches from the network. Audit re-runs it on the PR head.
 *
 * Only public-domain and CC0 text is read here. Output is ids and results.
 *
 * Usage:
 *   node scripts/teachings/verify-quotes.ts --data <teachings.json> --sources <sources.json> [--cache <dir>] [--out <report.json>]
 *
 * sources.json, keyed by the item's quoteSource.url:
 *   { "<url>": { "fetch": "<url actually fetched>", "sha256": "<hex sha256 of the fetched body, as UTF-8>",
 *                "format": "text" | "html" | "json", "jsonKey"?: "translation_text" | "versions.0.text", "ocr"?: true } }
 * - sha256 pins the copy. A mismatch fails the item (the edition changed under us).
 * - strip: apparatus patterns removed after the sha256 check (verse numbers, footnote marks).
 * - ocr: the copy is OCR of a scan, so the loose comparison (no punctuation) decides
 *   and the item's page must have been checked by hand against the image.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containsInOrder, normalizeForVerify, normalizeLoose, normalizeOcr, quoteParts } from './text.ts';
import { isMain } from './is-main.ts';

export interface SourceEntry {
  fetch: string;
  sha256: string;
  format: 'text' | 'html' | 'json';
  jsonKey?: string;
  ocr?: boolean;
  /**
   * Regular expressions (source strings, applied globally) for apparatus to
   * remove before extraction, such as inline verse numbers and footnote
   * markers: `<span class="verse"[^>]*>[^<]*</span>`. Each pattern is listed
   * in the manifest, so a reviewer can see exactly what is removed.
   */
  strip?: string[];
  /** Free text for reviewers, e.g. that the copy was pinned from a mirror. Not read by the check. */
  note?: string;
}

export interface Result {
  id: number;
  url: string | null;
  ok: boolean;
  strict: boolean;
  loose: boolean;
  /** The pinned copy is OCR, so only the loose match decided. Never clears a leftover flag. */
  ocr: boolean;
  /** sha256 of the pinned copy the item was checked against. */
  sha256: string | null;
  reason?: string;
}

type Reader = {
  id: number;
  scriptureQuote?: string;
  quoteSource?: { url?: string };
  verification?: { status?: string };
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    // Inline spans (e.g. eBible's small caps for LORD) add no space of their own.
    .replace(/<\/?span\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out));
}

export function extractText(rawBody: string, entry: SourceEntry): string {
  let body = rawBody;
  for (const pattern of entry.strip ?? []) body = body.replace(new RegExp(pattern, 'g'), ' ');
  if (entry.format === 'html') return htmlToText(body);
  if (entry.format === 'json') {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    // jsonKey is a dotted path; numeric parts index arrays ("versions.0.text").
    let root: unknown = parsed;
    for (const part of entry.jsonKey ? entry.jsonKey.split('.') : []) {
      root = root && typeof root === 'object' ? (root as Record<string, unknown>)[part] : undefined;
    }
    const parts: string[] = [];
    collectStrings(root, parts);
    return parts.join(' ');
  }
  return body;
}

/** Pure check of one quote against one source text. */
export function verifyQuote(quote: string, sourceText: string, ocr = false): { strict: boolean; loose: boolean; ok: boolean } {
  const strictParts = quoteParts(quote).map(normalizeForVerify);
  const strict = containsInOrder(normalizeForVerify(sourceText), strictParts).ok;
  // Loose decides only for OCR copies, so it uses the OCR normalisation.
  const norm = ocr ? normalizeOcr : normalizeLoose;
  const loose = containsInOrder(norm(sourceText), quoteParts(quote).map(norm)).ok;
  return { strict, loose, ok: ocr ? loose : strict };
}

export function verifyAll(
  items: Reader[],
  sources: Record<string, SourceEntry>,
  bodyFor: (entry: SourceEntry) => string,
): Result[] {
  const out: Result[] = [];
  const textCache = new Map<string, string>();
  for (const it of items) {
    if (it.verification?.status !== 'verified') continue;
    const url = it.quoteSource?.url ?? null;
    const base = { id: it.id, url, strict: false, loose: false, ocr: false, sha256: null as string | null };
    if (!it.scriptureQuote || !url) {
      out.push({ ...base, ok: false, reason: 'verified item without passage or url' });
      continue;
    }
    const entry = sources[url];
    if (!entry) {
      out.push({ ...base, ok: false, reason: 'url not in sources manifest' });
      continue;
    }
    let text = textCache.get(url);
    if (text === undefined) {
      const body = bodyFor(entry);
      const got = createHash('sha256').update(body, 'utf8').digest('hex');
      if (got !== entry.sha256) {
        out.push({ ...base, ok: false, reason: `pinned sha256 mismatch (got ${got})` });
        continue;
      }
      text = extractText(body, entry);
      textCache.set(url, text);
    }
    const r = verifyQuote(it.scriptureQuote, text, entry.ocr);
    out.push({ ...base, ...r, ocr: !!entry.ocr, sha256: entry.sha256, ...(r.ok ? {} : { reason: 'passage not found in edition' }) });
  }
  return out;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const dataPath = arg('--data');
  const sourcesPath = arg('--sources');
  const cacheDir = arg('--cache') ?? join(tmpdir(), 'gratefulday-readers-sources');
  const outPath = arg('--out');
  if (!dataPath || !sourcesPath) {
    console.error('usage: node scripts/teachings/verify-quotes.ts --data <file> --sources <file> [--cache <dir>] [--out <file>]');
    process.exit(2);
  }
  const items = JSON.parse(readFileSync(dataPath, 'utf8')) as Reader[];
  const sources = JSON.parse(readFileSync(sourcesPath, 'utf8')) as Record<string, SourceEntry>;
  mkdirSync(cacheDir, { recursive: true });

  // Fetch every pinned copy first (sequentially, to be polite), then check offline.
  const bodies = new Map<string, string>();
  for (const entry of Object.values(sources)) {
    if (bodies.has(entry.fetch)) continue;
    const file = join(cacheDir, createHash('sha256').update(entry.fetch).digest('hex'));
    if (existsSync(file)) {
      bodies.set(entry.fetch, readFileSync(file, 'utf8'));
      continue;
    }
    const res = await fetch(entry.fetch, { headers: { 'user-agent': 'gratefulday-readers-verify' } });
    if (!res.ok) throw new Error(`fetch ${entry.fetch}: HTTP ${res.status}`);
    const body = await res.text();
    writeFileSync(file, body);
    bodies.set(entry.fetch, body);
  }

  const results = verifyAll(items, sources, (e) => bodies.get(e.fetch) ?? '');
  if (outPath) writeFileSync(outPath, JSON.stringify(results, null, 2) + '\n');
  for (const r of results.filter((x) => !x.ok)) console.log(`FAIL id ${r.id}: ${r.reason}`);
  const ok = results.filter((r) => r.ok).length;
  console.log(`verified items checked: ${results.length}; ok: ${ok}; failed: ${results.length - ok}`);
  process.exit(ok === results.length ? 0 : 1);
}

if (isMain(import.meta.url)) main();
