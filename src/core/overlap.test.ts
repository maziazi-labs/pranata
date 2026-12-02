import { describe, expect, it } from 'vitest';

import { overlappingFiles } from './overlap';

describe('the overlap rule', () => {
  it('names the files two pull requests have in common', () => {
    const shared = overlappingFiles(
      ['src/gate.ts', 'src/api/jira.ts'],
      ['src/api/jira.ts', 'src/core/types.ts'],
    );

    expect(shared).toEqual(['src/api/jira.ts']);
  });

  it('says that two pull requests do not overlap when they touch other files', () => {
    expect(overlappingFiles(['src/gate.ts'], ['src/core/types.ts'])).toEqual([]);
  });

  it('compares the paths in the spelling every module compares by', () => {
    // `./src/gate.ts` and `src/gate.ts` are one file, and a pull request
    // that spells its path the other way still overlaps.
    const shared = overlappingFiles(['./src/gate.ts'], ['src/gate.ts']);

    expect(shared).toEqual(['src/gate.ts']);
  });

  it('names a file once, however often it is spelled', () => {
    const shared = overlappingFiles(
      ['src/gate.ts', './src/gate.ts', 'src/gate.ts'],
      ['src/gate.ts'],
    );

    expect(shared).toEqual(['src/gate.ts']);
  });

  it('answers the same list every time', () => {
    const files = ['src/b.ts', 'src/a.ts', 'src/c.ts'];

    expect(overlappingFiles(files, files)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
  });

  it('says that nothing overlaps when there is nothing to compare', () => {
    expect(overlappingFiles([], ['src/gate.ts'])).toEqual([]);
    expect(overlappingFiles(['src/gate.ts'], [])).toEqual([]);
  });
});
