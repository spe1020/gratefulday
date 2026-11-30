/**
 * Audit #53 finding 1: a CLI run through a path with a space or a symlink
 * must still run main(), not exit 0 silently.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const OLD = [{ id: 1, scriptureQuote: 'alpha beta gamma delta epsilon zeta eta theta iota kappa' }];

describe('CLIs run main() from any path', () => {
  const root = mkdtempSync(join(tmpdir(), 'readers-ismain-'));
  const spaced = join(root, 'with space', 'teachings');
  mkdirSync(join(root, 'with space'), { recursive: true });
  cpSync(__dirname, spaced, { recursive: true });
  const linked = join(root, 'linked');
  symlinkSync(__dirname, linked);
  const data = join(root, 'old.json');
  writeFileSync(data, JSON.stringify(OLD));

  it.each([
    ['a path with a space', spaced],
    ['a symlinked directory', linked],
  ])('leftover-check fails an exact leftover through %s', (_, dir) => {
    const p = spawnSync('node', [join(dir, 'leftover-check.ts'), '--old', data, '--new', data], { encoding: 'utf8' });
    expect(p.status).toBe(1);
    expect(p.stdout).toContain('FLAG id 1 exact vs id 1');
  });

  it.each([
    ['a path with a space', spaced],
    ['a symlinked directory', linked],
  ])('schema reports errors through %s', (_, dir) => {
    const p = spawnSync('node', [join(dir, 'schema.ts'), data], { encoding: 'utf8' });
    expect(p.status).toBe(1);
    expect(p.stdout).toMatch(/schema errors: [1-9]/);
  });
});
