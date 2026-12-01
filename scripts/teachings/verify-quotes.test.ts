import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractText, htmlToText, verifyAll, verifyQuote, type SourceEntry } from './verify-quotes.ts';

const SOURCE = 'In the beginning God created the heaven and the earth. And the earth was without form, and void; and darkness was upon the face of the deep.';
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('verifyQuote', () => {
  it('accepts an exact contiguous excerpt with modernised quotation marks and spacing', () => {
    expect(verifyQuote('“In the beginning  God created the heaven”', SOURCE).ok).toBe(true);
  });
  it('accepts an omission only where an ellipsis marks it', () => {
    expect(verifyQuote('In the beginning God created … the face of the deep.', SOURCE).ok).toBe(true);
    expect(verifyQuote('In the beginning God created the face of the deep.', SOURCE).ok).toBe(false);
  });
  it('rejects a quote that starts or ends mid-word', () => {
    expect(verifyQuote('n the beginning God created the heav', SOURCE).ok).toBe(false);
  });
  it('rejects a reworded passage', () => {
    expect(verifyQuote('In the beginning God made the heavens and the earth.', SOURCE).ok).toBe(false);
  });
  it('rejects changed punctuation unless the copy is OCR', () => {
    const q = 'And the earth was without form and void';
    expect(verifyQuote(q, SOURCE).ok).toBe(false);
    expect(verifyQuote(q, SOURCE, true).ok).toBe(true);
  });
});

describe('OCR loose mode', () => {
  it('ignores lost diacritics and a compound hyphen split across a line, only for OCR copies', () => {
    const ocrText = 'the Qur\u2019an at dawn. Allah is All-Embracing, All-\nKnowing. 262. Those';
    const q = 'the Qur\u2019\u00e2n at dawn. Allah is All-Embracing, All-Knowing.';
    expect(verifyQuote(q, ocrText, true).ok).toBe(true);
    expect(verifyQuote(q, ocrText, false).ok).toBe(false);
    expect(verifyQuote('Allah is All-Embracing, All-Wise.', ocrText, true).ok).toBe(false);
  });
});

describe('extractText', () => {
  it('strips HTML and decodes entities', () => {
    expect(htmlToText('<p>Faith &amp; hope&#8212;love</p><script>x()</script>')).toContain('Faith & hope—love');
  });
  it('drops inline spans without adding a space', () => {
    expect(htmlToText("O <span class='nd'>LORD</span>? The <span class='nd'>LORD</span> <span class='add'>is</span> my")).toBe('O LORD? The LORD is my');
  });
  it('reads one JSON key', () => {
    const body = JSON.stringify({ translation_text: { 'dhp1:1': 'Mind is the forerunner', 'dhp1:2': 'of all things.' }, comment_text: { x: 'not this' } });
    const text = extractText(body, { fetch: '', sha256: '', format: 'json', jsonKey: 'translation_text' });
    expect(text).toBe('Mind is the forerunner of all things.');
  });
});

describe('strip patterns', () => {
  it('remove inline verse numbers and footnote marks so a multi-verse passage matches', () => {
    const body = '<p><span class="verse" id="V8">8&#160;</span>Remember the sabbath day, to keep it holy. <span class="verse" id="V9">9&#160;</span>Six days<a href="#FN1" class="notemark">*<span class="popup">note</span></a> shalt thou labour</p>';
    const entry: SourceEntry = { fetch: '', sha256: '', format: 'html' };
    const q = 'Remember the sabbath day, to keep it holy. Six days shalt thou labour';
    expect(verifyQuote(q, extractText(body, entry)).ok).toBe(false);
    const stripped = extractText(body, { ...entry, strip: ['<span class="verse"[^>]*>[^<]*</span>', '<a [^>]*class="notemark"[^>]*>.*?</span></a>'] });
    expect(verifyQuote(q, stripped).ok).toBe(true);
  });
});

describe('extractText with a dotted jsonKey', () => {
  it('reads only the text at that path, not notes beside it', () => {
    const body = JSON.stringify({ versions: [{ versionNotes: 'notes here', text: ['Hear, O Israel', 'and thou shalt love'] }] });
    const text = extractText(body, { fetch: '', sha256: '', format: 'json', jsonKey: 'versions.0.text' });
    expect(text).toBe('Hear, O Israel and thou shalt love');
  });
});

describe('verifyAll', () => {
  const url = 'https://example.org/genesis-1';
  const entry: SourceEntry = { fetch: 'https://example.org/raw', sha256: sha(SOURCE), format: 'text' };
  const verified = (id: number, quote: string, u = url) => ({
    id,
    scriptureQuote: quote,
    quoteSource: { url: u },
    verification: { status: 'verified' },
  });

  it('checks verified items and skips flagged ones', () => {
    const r = verifyAll(
      [verified(1, 'God created the heaven and the earth.'), { id: 2, verification: { status: 'flagged' } }],
      { [url]: entry },
      () => SOURCE,
    );
    expect(r.map((x) => [x.id, x.ok])).toEqual([[1, true]]);
    expect(r[0]).toMatchObject({ strict: true, ocr: false, sha256: entry.sha256 });
  });

  it('fails when the pinned copy has changed', () => {
    const r = verifyAll([verified(1, 'God created')], { [url]: entry }, () => SOURCE + ' extra');
    expect(r[0]).toMatchObject({ ok: false });
    expect(r[0].reason).toContain('sha256 mismatch');
  });

  it('fails a verified item whose url is not pinned, or that has no passage', () => {
    const r = verifyAll([verified(1, 'God created', 'https://example.org/other'), { id: 3, verification: { status: 'verified' } }], { [url]: entry }, () => SOURCE);
    expect(r.map((x) => x.ok)).toEqual([false, false]);
  });
});
