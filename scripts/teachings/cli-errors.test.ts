/**
 * Every script that reads the old (possibly restricted) data must print only
 * its own messages when the input is malformed: a JSON.parse error quotes a
 * few characters of its input.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'readers-cli-'));
const bad = join(dir, 'bad.json');
writeFileSync(bad, '[{"id": 7, "scriptureQuote": "canary heron silver reeds" oops');
const good = join(dir, 'good.json');
writeFileSync(good, '[]');

const ownLines = (stderr: string) =>
  stderr.split('\n').filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));

describe.each([
  ['strip-restricted.ts', [bad, join(dir, 'out.json')], 'strip failed: unexpected error (details suppressed)'],
  ['leftover-check.ts', ['--old', bad, '--new', good], 'leftover-check failed: unexpected error (details suppressed)'],
  ['leftover-check.ts', ['--old', good, '--new', bad], 'leftover-check failed: unexpected error (details suppressed)'],
])('%s on malformed input', (script, args, expected) => {
  it('prints only its own message', () => {
    const p = spawnSync('node', [join(__dirname, script), ...args], { encoding: 'utf8' });
    expect(p.status).toBe(1);
    expect(ownLines(p.stderr)).toEqual([expected]);
    expect(p.stdout).not.toMatch(/canary|heron|reeds|oops/);
  });
});
