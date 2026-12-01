import { describe, expect, it } from 'vitest';
import { chapterOf, checkFill, wordCount } from './fill-check.ts';

const words = (n: number, seed = 'w') => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ');

const item = (id: number, over: Partial<{ tradition: string; work: string; reference: string; text: string; selection: boolean; status: string }> = {}) => ({
  id,
  tradition: over.tradition ?? 'Stoic',
  scriptureQuote: over.text ?? words(20, `i${id}x`),
  quoteSource: { work: over.work ?? `Work${id}`, reference: over.reference ?? '1' },
  verification: { status: over.status ?? 'verified', ...(over.selection === false ? {} : { selection: 'P274' }) },
});

const rules = (items: ReturnType<typeof item>[]) => checkFill(items).problems.map((p) => `${p.id ?? '-'}:${p.rule}`);

describe('fill check', () => {
  it('passes a clean fill', () => {
    expect(rules([item(1), item(2), item(3)])).toEqual([]);
  });

  it('enforces 10–60 words on a selection, and never over 80', () => {
    expect(rules([item(1, { text: words(9) }), item(2, { work: 'A' }), item(3, { work: 'B' })])).toEqual(['1:length']);
    expect(rules([item(1, { text: words(61) }), item(2, { work: 'A' }), item(3, { work: 'B' })])).toEqual(['1:length']);
    expect(rules([item(1, { text: words(81) }), item(2, { work: 'A' }), item(3, { work: 'B' })])).toEqual(['1:length']);
  });

  it('leaves the length of an older verified Reader alone', () => {
    expect(rules([item(1, { text: words(5), selection: false }), item(2), item(3)])).toEqual([]);
  });

  it('fails a work holding more than half of a tradition', () => {
    const r = rules([item(1, { work: 'M' }), item(2, { work: 'M' }), item(3, { work: 'E' })]);
    expect(r).toEqual(['-:spread']);
    expect(rules([item(1, { work: 'M' }), item(2, { work: 'M' }), item(3, { work: 'E' }), item(4, { work: 'E' })])).toEqual([]);
  });

  it('limits a one-work tradition to 3 per chapter, failing only a selection', () => {
    const q = (id: number, ref: string, selection = true) =>
      item(id, { tradition: 'Islamic', work: 'Quran', reference: ref, selection });
    expect(rules([q(1, '2:1', false), q(2, '2:2', false), q(3, '2:3', false), q(4, '2:4')])).toEqual(['4:spread']);
    const before = checkFill([q(1, '2:1', false), q(2, '2:2', false), q(3, '2:3', false), q(4, '2:4', false), q(5, '3:1')]);
    expect(before.problems).toEqual([]);
    expect(before.notes).toHaveLength(1);
  });

  it('fails a selection sharing an 8-word run with another Reader', () => {
    const shared = 'one two three four five six seven eight';
    expect(rules([item(1, { text: `${shared} a b c` }), item(2, { text: `z y ${shared}`, selection: false }), item(3)])).toEqual(['1:duplicate']);
    expect(rules([item(1, { text: 'one two three four five six seven nine ten eleven' }), item(2, { text: `${shared} x y` }), item(3)])).toEqual([]);
  });

  it('counts a short Reader wholly inside a selection as a duplicate', () => {
    expect(rules([item(1, { text: 'alpha beta gamma delta epsilon zeta eta theta iota kappa' }), item(2, { text: 'gamma delta epsilon', selection: false }), item(3)])).toEqual(['1:duplicate']);
  });

  it('ignores flagged Readers', () => {
    expect(rules([item(1), item(2, { status: 'flagged', text: words(3) }), item(3)])).toEqual([]);
  });

  it('reads chapters and counts words', () => {
    expect(chapterOf('2:153')).toBe('2');
    expect(chapterOf('VII.27')).toBe('VII');
    expect(chapterOf('94:5–6')).toBe('94');
    expect(wordCount('Look within. Within is the fountain of good.')).toBe(8);
  });
});
