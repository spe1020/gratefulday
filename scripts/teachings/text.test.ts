import { describe, expect, it } from 'vitest';
import {
  containsInOrder,
  contentWords,
  jaccard,
  longestCommonRun,
  normalizeForLeftover,
  normalizeForVerify,
  quoteParts,
  shingles,
  words,
} from './text.ts';

describe('normalizeForVerify', () => {
  it('folds quotation marks, dashes, case and spacing, and keeps other punctuation', () => {
    expect(normalizeForVerify('“Be still,”  he said — and\nwas.')).toBe('be still, he said - and was.');
  });
  it('re-joins a word hyphenated across a line break', () => {
    expect(normalizeForVerify('right-\n  eousness')).toBe('righteousness');
  });
});

describe('normalizeForLeftover', () => {
  it('maps Allah to God and folds LORD/Lord', () => {
    expect(normalizeForLeftover('Allah, the LORD!')).toBe(normalizeForLeftover('god the lord'));
  });
});

describe('quoteParts and containsInOrder', () => {
  it('splits at marked omissions and needs every part, in order', () => {
    const hay = normalizeForVerify('one two three four five six');
    const parts = quoteParts('one two … five six').map(normalizeForVerify);
    expect(parts).toEqual(['one two', 'five six']);
    expect(containsInOrder(hay, parts).ok).toBe(true);
    expect(containsInOrder(hay, ['five six', 'one two']).ok).toBe(false);
  });
  it('treats three dots as an ellipsis too', () => {
    expect(quoteParts('a b ... c')).toEqual(['a b', 'c']);
  });
  it('matches whole words only (Audit #53 finding 4)', () => {
    const hay = normalizeForVerify('the beloved disciple went home');
    expect(containsInOrder(hay, ['eloved disciple went ho']).ok).toBe(false);
    expect(containsInOrder(hay, ['beloved disciple went home']).ok).toBe(true);
    expect(containsInOrder(hay, ['the']).ok).toBe(true);
  });
  it('finds a later whole-word occurrence after a mid-word one', () => {
    expect(containsInOrder('thereafter there', ['there']).ok).toBe(true);
  });
  it('limits how far apart an ellipsis may join two parts', () => {
    const hay = 'alpha beta ' + 'x '.repeat(100) + 'gamma delta';
    expect(containsInOrder(hay, ['alpha beta', 'gamma delta'], 1000).ok).toBe(true);
    expect(containsInOrder(hay, ['alpha beta', 'gamma delta'], 50).ok).toBe(false);
    expect(containsInOrder('alpha beta ' + 'x '.repeat(1000) + 'gamma delta', ['alpha beta', 'gamma delta']).ok).toBe(false);
  });
  it('fails on an empty quote', () => {
    expect(containsInOrder('abc', []).ok).toBe(false);
  });
});

describe('similarity helpers', () => {
  it('jaccard and shingles', () => {
    const a = shingles(words('a b c d e f'), 5);
    const b = shingles(words('a b c d e g'), 5);
    expect(a.size).toBe(2);
    expect(jaccard(a, b)).toBeCloseTo(1 / 3);
  });
  it('longestCommonRun', () => {
    expect(longestCommonRun(words('x a b c y'), words('a b c z'))).toBe(3);
    expect(longestCommonRun([], words('a'))).toBe(0);
  });
  it('contentWords drops stopwords and folds plurals', () => {
    expect(contentWords('The rivers of the world')).toEqual(['river', 'world']);
  });
});
