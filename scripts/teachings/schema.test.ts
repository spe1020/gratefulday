import { describe, expect, it } from 'vitest';
import { validateReader, validateReaders } from './schema.ts';

const verified = () => ({
  id: 80,
  tradition: 'Stoic',
  category: 'Virtues',
  scripture: 'Meditations VII.73',
  scriptureQuote: 'When thou hast done a good act and another has received it,',
  quoteSource: {
    work: 'Meditations',
    author: 'Marcus Aurelius',
    tradition: 'Stoic',
    reference: 'VII.73',
    edition: 'The Thoughts of the Emperor Marcus Aurelius Antoninus',
    translator: 'George Long',
    year: 1862,
    rightsBasis: 'public-domain-us',
    url: 'https://www.gutenberg.org/ebooks/15877',
  },
  verification: { status: 'verified', note: '' },
});

const flagged = () => ({
  id: 91,
  tradition: 'Islamic',
  category: 'Practices',
  scripture: 'Hadith',
  verification: { status: 'flagged', note: 'No public-domain or CC0 English translation found.' },
});

const fields = (r: Record<string, unknown>) => validateReader(r).map((e) => e.field);

describe('Reader schema', () => {
  it('accepts a complete verified Reader and a flagged one', () => {
    expect(validateReader(verified())).toEqual([]);
    expect(validateReader(flagged())).toEqual([]);
  });

  it('rejects commentary fields', () => {
    expect(fields({ ...verified(), title: 'x', body: 'y' })).toEqual(['title', 'body']);
  });

  it('rejects passage text on a flagged Reader, and a flag without a reason', () => {
    expect(fields({ ...flagged(), scriptureQuote: 'text' })).toEqual(['scriptureQuote']);
    expect(fields({ ...flagged(), verification: { status: 'flagged', note: '' } })).toEqual(['verification.note']);
  });

  it('needs every provenance field on a verified Reader', () => {
    const r = verified();
    r.quoteSource.translator = '';
    expect(fields(r)).toEqual(['quoteSource.translator']);
    expect(fields({ ...verified(), quoteSource: undefined })).toEqual(['quoteSource']);
  });

  it('allows only public-domain-us (published 1930 or earlier) or cc0', () => {
    const nc = verified();
    (nc.quoteSource as { rightsBasis: string }).rightsBasis = 'cc-by-nc';
    expect(fields(nc)).toEqual(['quoteSource.rightsBasis']);
    const late = verified();
    late.quoteSource.year = 1932;
    expect(fields(late)).toEqual(['quoteSource.year']);
    const cc0 = verified();
    (cc0.quoteSource as { rightsBasis: string }).rightsBasis = 'cc0';
    cc0.quoteSource.year = 2018;
    expect(fields(cc0)).toEqual([]);
  });

  it('allows a later year only for an edition dedicated to the public domain', () => {
    const web = verified();
    web.quoteSource = { ...web.quoteSource, translator: 'World English Bible', year: 2026 };
    expect(fields(web)).toEqual([]);
    const other = verified();
    other.quoteSource = { ...other.quoteSource, translator: 'Someone Else', year: 2026 };
    expect(fields(other)).toEqual(['quoteSource.year']);
  });

  it('needs scripture to equal work + reference', () => {
    expect(fields({ ...verified(), scripture: 'Meditations VI.39' })).toEqual(['scripture']);
  });

  it('rejects unknown keys anywhere, so no text can ride in an unchecked field (Audit #53 finding 2)', () => {
    expect(fields({ ...flagged(), passage: 'text' })).toEqual(['passage']);
    expect(fields({ ...verified(), quoteSource: { ...verified().quoteSource, excerpt: 'text' } })).toEqual(['quoteSource.excerpt']);
    expect(fields({ ...verified(), verification: { status: 'verified', note: '', extra: 'text' } })).toEqual(['verification.extra']);
  });

  it('rejects a quoteSource on a flagged Reader', () => {
    expect(fields({ ...flagged(), quoteSource: verified().quoteSource })).toEqual(['quoteSource']);
  });

  it('rejects an unknown status and duplicate ids', () => {
    expect(fields({ ...verified(), verification: { status: 'maybe', note: '' } })).toEqual(['verification.status']);
    expect(validateReaders([verified(), verified()]).map((e) => e.problem)).toEqual(['duplicate']);
  });

  it('accepts the P274 selection marker only as P274 and only on a verified Reader', () => {
    expect(fields({ ...verified(), verification: { status: 'verified', note: '', selection: 'P274' } })).toEqual([]);
    expect(fields({ ...verified(), verification: { status: 'verified', note: '', selection: 'P999' } })).toEqual(['verification.selection']);
    expect(fields({ ...flagged(), verification: { status: 'flagged', note: 'why', selection: 'P274' } })).toEqual(['verification.selection']);
  });
});
