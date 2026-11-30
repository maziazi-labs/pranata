import { describe, expect, it } from 'vitest';

import { comparePaths, normalizePath } from './pathOrder';

describe('normalizePath — one spelling for a path', () => {
  it('leaves a plain path as it is', () => {
    expect(normalizePath('src/core/riskRank.ts')).toBe('src/core/riskRank.ts');
  });

  it('takes away a leading `./`', () => {
    expect(normalizePath('./src/core/riskRank.ts')).toBe('src/core/riskRank.ts');
  });

  it('takes away every leading `./`', () => {
    expect(normalizePath('././src/a.ts')).toBe('src/a.ts');
  });

  it('takes away a leading `/`', () => {
    expect(normalizePath('/src/a.ts')).toBe('src/a.ts');
  });

  it('joins a doubled separator', () => {
    expect(normalizePath('src//core//a.ts')).toBe('src/core/a.ts');
  });

  it('takes away the space around the path', () => {
    expect(normalizePath('  src/a.ts  ')).toBe('src/a.ts');
  });

  it('leaves a path that is only a dot', () => {
    expect(normalizePath('.')).toBe('.');
  });

  it('leaves an empty path empty', () => {
    expect(normalizePath('')).toBe('');
  });
});

describe('comparePaths — the order that does not move', () => {
  it('says that a path is the same as itself', () => {
    expect(comparePaths('src/a.ts', 'src/a.ts')).toBe(0);
  });

  it('orders two paths by their code points', () => {
    expect(comparePaths('src/B.ts', 'src/a.ts')).toBeLessThan(0);
    expect(comparePaths('src/a.ts', 'src/B.ts')).toBeGreaterThan(0);
  });

  it('orders by the code points, not by the letters of the alphabet', () => {
    // The code point of 'B' is below the code point of 'a', so 'B' comes
    // first. The rules of a locale may say otherwise, and they belong to
    // the machine the app runs on.
    expect('B'.codePointAt(0)).toBeLessThan('a'.codePointAt(0) ?? 0);
    expect(comparePaths('src/B.ts', 'src/a.ts')).toBeLessThan(0);
  });

  it('orders a path before a longer path that starts with it', () => {
    expect(comparePaths('src/a.ts', 'src/a.tsx')).toBeLessThan(0);
  });
});
