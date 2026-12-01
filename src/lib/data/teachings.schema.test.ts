/** The bundled Daily Readers data must satisfy the r2 schema (scripts/teachings/schema.ts). */
import { describe, expect, it } from 'vitest';
import { validateReaders } from '../../../scripts/teachings/schema.ts';
import teachingsData from './teachings.json';

describe('teachings.json', () => {
  it('has no schema errors', () => {
    expect(validateReaders(teachingsData as unknown[])).toEqual([]);
  });
});
