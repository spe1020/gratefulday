import { describe, expect, it } from 'vitest';
import { KEPT_IDS, strip } from './strip-restricted.ts';

const item = (id: number) => ({
  id,
  tradition: 'Stoic',
  category: 'Virtues',
  title: `t${id}`,
  body: `commentary ${id}`,
  scripture: `ref ${id}`,
  scriptureQuote: `quote ${id}`,
});

describe('strip', () => {
  it('keeps the quote only for kept ids and drops every body', () => {
    const out = strip([item(80), item(1)]);
    expect(out[0]).toEqual({ id: 80, tradition: 'Stoic', category: 'Virtues', title: 't80', scripture: 'ref 80', keptQuote: 'quote 80' });
    expect(out[1]).toEqual({ id: 1, tradition: 'Stoic', category: 'Virtues', title: 't1', scripture: 'ref 1' });
    expect(JSON.stringify(out)).not.toContain('commentary');
    expect(JSON.stringify(out)).not.toContain('quote 1"');
  });
  it('holds the 19 confirmed-PD §9 ids, without Basore II (247, 251)', () => {
    expect(KEPT_IDS.size).toBe(19);
    expect(KEPT_IDS.has(247)).toBe(false);
    expect(KEPT_IDS.has(251)).toBe(false);
  });
});
