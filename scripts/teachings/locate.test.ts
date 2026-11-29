import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertNoOldText, locate, LocateError, run, scope } from './locate.ts';
import { normalizeLoose, shingles, words } from './text.ts';

// A stand-in for a restricted translation: it must never reach any output.
const CANARY = 'Quietly the heron waits beside the silver reeds until the morning river remembers its name';

const segments = {
  keys: ['4:1', '4:2', '4:3', '4:4', '4:5'],
  texts: [
    'The ox knows its owner and the ass its master.',
    'A heron waits among the reeds of silver,',
    'and the river in the morning remembers its own name.',
    'Wash yourselves, make yourselves clean.',
    'Learn to do good; seek justice.',
  ],
};

function hasCanaryRun(s: string): boolean {
  const hay = normalizeLoose(s);
  return [...shingles(words(normalizeLoose(CANARY)), 4)].some((g) => hay.includes(g));
}

describe('locate', () => {
  it('finds the passage another translation renders', () => {
    const r = locate(CANARY, segments);
    expect([r.start, r.end]).toEqual(['4:2', '4:3']);
    expect(r.f1).toBeGreaterThan(0.5);
  });

  it('honours from/to scope and rejects unknown keys', () => {
    const s = scope(segments, '4:4', '4:5');
    expect(s.keys).toEqual(['4:4', '4:5']);
    expect(() => scope(segments, 'nope')).toThrow(LocateError);
  });

  it('returns only ids, segment keys and numbers', () => {
    const out = run([{ id: 7, scriptureQuote: CANARY }], [{ id: 7, segments: 'pd.json' }], () => segments);
    expect(Object.keys(out[0]).sort()).toEqual(['end', 'f1', 'id', 'precision', 'recall', 'segments', 'start', 'windowSegments']);
    expect(hasCanaryRun(JSON.stringify(out))).toBe(false);
  });

  it('refuses to emit output that contains old text', () => {
    expect(() => assertNoOldText(JSON.stringify({ start: CANARY }), [CANARY])).toThrow(LocateError);
    expect(() => assertNoOldText('{"start":"4:2"}', [CANARY])).not.toThrow();
  });
});

describe('locate CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'readers-locate-'));
  const script = join(__dirname, 'locate.ts');
  const pd = join(dir, 'pd.json');
  writeFileSync(pd, JSON.stringify(Object.fromEntries(segments.keys.map((k, i) => [k, segments.texts[i]]))));
  const targets = join(dir, 'targets.json');
  writeFileSync(targets, JSON.stringify([{ id: 7, segments: pd }]));

  it('writes coordinates and prints counts, with no old text anywhere', () => {
    const old = join(dir, 'old.json');
    writeFileSync(old, JSON.stringify([{ id: 7, scriptureQuote: CANARY, body: CANARY }]));
    const out = join(dir, 'out.json');
    const p = spawnSync('node', [script, '--old', old, '--targets', targets, '--out', out], { encoding: 'utf8' });
    expect(p.status).toBe(0);
    expect(hasCanaryRun(p.stdout + p.stderr)).toBe(false);
    const written = readFileSync(out, 'utf8');
    expect(hasCanaryRun(written)).toBe(false);
    expect(JSON.parse(written)[0].start).toBe('4:2');
  });

  it('suppresses parser errors, which can quote their input', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, `[{"id": 7, "scriptureQuote": "${CANARY}" oops`);
    const p = spawnSync('node', [script, '--old', bad, '--targets', targets, '--out', join(dir, 'x.json')], { encoding: 'utf8' });
    expect(p.status).toBe(1);
    // Exactly our own line, apart from Node's warnings: a JSON.parse message
    // quotes a few characters of its input, too short for the 4-word check.
    const lines = p.stderr.split('\n').filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));
    expect(lines).toEqual(['locate failed: unexpected error (details suppressed)']);
    expect(p.stdout).toBe('');
  });
});
