import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TOKEN_BUDGET,
  estimateTokens,
  packContext,
  type PackerFile,
} from './contextPacker';
import { rankByRisk, type DiffstatEntry, type RankedFile } from './riskRank';

/** Builds a file whose diff lines are all additions. */
function makeFile(path: string, lines: number): PackerFile {
  return {
    path,
    lines: Array.from(
      { length: lines },
      (_unused, index) => `+const value${index} = compute(${index});`,
    ),
  };
}

/** Builds a diffstat out of the files. */
function diffstatFor(files: PackerFile[]): DiffstatEntry[] {
  return files.map((file) => ({
    path: file.path,
    linesAdded: file.lines.filter((line) => line.startsWith('+')).length,
    linesRemoved: file.lines.filter((line) => line.startsWith('-')).length,
  }));
}

/** Builds a ranking out of the files. */
function rankedFor(
  files: PackerFile[],
  scoreOf?: (path: string) => number,
): RankedFile[] {
  return files.map((file) => {
    const churn = file.lines.length;
    return {
      path: file.path,
      score: scoreOf?.(file.path) ?? churn,
      churn,
      pastBugCount: 0,
      criterionHits: 0,
      decay: 1,
      decayBand: null,
    };
  });
}

/** The lines of one file's section that the packed text holds. */
function sectionOf(text: string, path: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `### ${path}`);
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('### '));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** How many diff lines of a file the packed text holds. */
function linesHeld(text: string, path: string): number {
  return sectionOf(text, path)
    .split('\n')
    .filter((line) => line.startsWith('+')).length;
}

describe('packContext — a pull request that fits', () => {
  it('keeps every file whole and says nothing is missing', () => {
    const files = [
      makeFile('src/a.ts', 8),
      makeFile('src/b.ts', 8),
      makeFile('src/c.ts', 8),
    ];

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
    });

    expect(packed.tier).toBe(1);
    expect(packed.state).toBe('complete');
    expect(packed.text).not.toContain('[ELIDED');
    expect(packed.text).not.toContain('[COMPACTED');
    expect(packed.includedFiles).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(packed.compactedFiles).toEqual([]);
    expect(packed.elidedFiles).toEqual([]);
    expect(packed.note).toBeNull();
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('keeps the files in the order the ranking gives', () => {
    const files = [makeFile('src/low.ts', 5), makeFile('src/high.ts', 5)];
    const ranked = rankedFor(files, (path) => (path === 'src/high.ts' ? 100 : 1));

    const packed = packContext({ files, diffstat: diffstatFor(files), ranked });

    expect(packed.includedFiles).toEqual(['src/high.ts', 'src/low.ts']);
    expect(packed.text.indexOf('src/high.ts')).toBeLessThan(
      packed.text.indexOf('src/low.ts'),
    );
  });

  it('has nothing to pack when no file changed', () => {
    const packed = packContext({ files: [], diffstat: [], ranked: [] });

    expect(packed.tier).toBe(1);
    expect(packed.text).toBe('');
    expect(packed.tokens).toBe(0);
  });
});

describe('packContext — a pull request that does not fit', () => {
  it('shortens the files and says which ones were shortened', () => {
    const files = Array.from({ length: 8 }, (_unused, index) =>
      makeFile(`src/file-${index}.ts`, 120),
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
    });

    expect(packed.tier).toBe(1);
    expect(packed.state).toBe('compacted');
    expect(packed.text).toContain('[ELIDED:');
    expect(packed.elidedFiles).toHaveLength(8);
    expect(packed.compactedFiles).toEqual([]);
    expect(packed.note).toContain('8');
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('keeps the riskiest file longer than the trivial one', () => {
    const files = [makeFile('src/trivial.ts', 200), makeFile('src/risky.ts', 200)];
    const ranked = rankedFor(files, (path) => (path === 'src/risky.ts' ? 100 : 20));

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked,
      budget: 400,
    });

    expect(packed.tier).toBe(1);
    expect(linesHeld(packed.text, 'src/risky.ts')).toBeGreaterThan(
      linesHeld(packed.text, 'src/trivial.ts'),
    );
  });

  it('never lets a trivial file crowd out a risky one', () => {
    const files = [makeFile('src/trivial.ts', 200), makeFile('src/risky.ts', 200)];
    const ranked = rankedFor(files, (path) => (path === 'src/risky.ts' ? 100 : 1));

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked,
      budget: 400,
    });

    expect(linesHeld(packed.text, 'src/risky.ts')).toBeGreaterThan(0);
  });
});

describe('packContext — a pull request with more files than a prompt can hold', () => {
  const manyFiles = Array.from({ length: 200 }, (_unused, index) =>
    makeFile(`src/file-${String(index).padStart(3, '0')}.ts`, 20),
  );

  it('falls back to the diffstat and the riskiest files', () => {
    const packed = packContext({
      files: manyFiles,
      diffstat: diffstatFor(manyFiles),
      ranked: rankedFor(manyFiles),
    });

    expect(packed.tier).toBe(2);
    expect(packed.state).toBe('compacted');
    expect(packed.text).toContain('### Diffstat');
    expect(packed.text).toContain('[COMPACTED:');
    expect(packed.text).toContain('summarized in diffstat');
    expect(packed.includedFiles.length).toBeGreaterThan(0);
    expect(packed.includedFiles.length).toBeLessThanOrEqual(5);
    expect(packed.compactedFiles).toHaveLength(200 - packed.includedFiles.length);
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('lists every changed file in the diffstat', () => {
    const packed = packContext({
      files: manyFiles,
      diffstat: diffstatFor(manyFiles),
      ranked: rankedFor(manyFiles),
    });

    for (const file of manyFiles) {
      expect(packed.text).toContain(file.path);
    }
  });

  it('keeps the riskiest files, not the first ones it meets', () => {
    const files = Array.from({ length: 200 }, (_unused, index) =>
      makeFile(`src/file-${String(index).padStart(3, '0')}.ts`, 20),
    );
    const ranked = rankedFor(files, (path) =>
      path === 'src/file-199.ts' ? 10_000 : 1,
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked,
    });

    expect(packed.includedFiles).toContain('src/file-199.ts');
  });

  it('says plainly that the content is missing when even the file list does not fit', () => {
    const files = Array.from({ length: 2_000 }, (_unused, index) =>
      makeFile(`src/deeply/nested/file-${String(index).padStart(4, '0')}.ts`, 5),
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
    });

    expect(packed.tier).toBe(3);
    expect(packed.state).toBe('degraded');
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
    expect(packed.note).toContain('missing');
    expect(packed.includedFiles).toEqual([]);
  });

  it('does not claim that a file is summarised when it is not listed', () => {
    const files = Array.from({ length: 2_000 }, (_unused, index) =>
      makeFile(`src/deeply/nested/file-${String(index).padStart(4, '0')}.ts`, 5),
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
    });

    expect(packed.text).not.toContain('summarized in diffstat');
    expect(packed.text).toContain('not listed');
  });
});

describe('packContext — the budget it promises', () => {
  it('keeps the text inside the budget at every size', () => {
    for (const count of [1, 5, 40, 400]) {
      const files = Array.from({ length: count }, (_unused, index) =>
        makeFile(`src/file-${String(index).padStart(4, '0')}.ts`, 60),
      );

      const packed = packContext({
        files,
        diffstat: diffstatFor(files),
        ranked: rankedFor(files),
      });

      expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
    }
  });

  it('keeps the text inside a budget the caller sets', () => {
    const files = Array.from({ length: 20 }, (_unused, index) =>
      makeFile(`src/file-${index}.ts`, 40),
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: 300,
    });

    expect(packed.tokens).toBeLessThanOrEqual(300);
  });

  it('packs the same text every time', () => {
    const files = Array.from({ length: 30 }, (_unused, index) =>
      makeFile(`src/file-${index}.ts`, 30),
    );
    const input = {
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
    };

    expect(packContext(input)).toEqual(packContext(input));
  });
});

describe('packContext — the recorded diff of the demo repository', () => {
  const rawDiff = readFileSync(
    new URL('./__fixtures__/demo-changes.diff', import.meta.url),
    'utf8',
  );

  /** Splits a raw unified diff into one file per changed path. */
  function splitDiff(raw: string): PackerFile[] {
    const files: PackerFile[] = [];
    let current: PackerFile | undefined;
    for (const line of raw.split('\n')) {
      const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (header !== null) {
        current = { path: header[2] ?? '', lines: [] };
        files.push(current);
        continue;
      }
      if (current === undefined) continue;
      if (
        line.startsWith('@@') ||
        line.startsWith('index ') ||
        line.startsWith('---') ||
        line.startsWith('+++')
      ) {
        continue;
      }
      current.lines.push(line);
    }
    return files;
  }

  it('packs the recorded diff of the demo repository inside the budget', () => {
    const files = splitDiff(rawDiff);
    const diffstat = diffstatFor(files);
    const ranked = rankByRisk({ diffstat, bugHistory: [], now: '2026-11-30T12:00:00.000Z' });

    const packed = packContext({ files, diffstat, ranked });

    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
    expect(packed.tier).toBeGreaterThanOrEqual(1);
  });

  it('keeps the file that changed most at the top', () => {
    const files = splitDiff(rawDiff);
    const diffstat = diffstatFor(files);
    const ranked = rankByRisk({ diffstat, bugHistory: [], now: '2026-11-30T12:00:00.000Z' });

    const packed = packContext({ files, diffstat, ranked });

    expect(packed.includedFiles[0]).toBe(ranked[0]?.path);
  });

  it('counts the tokens of a text the way the budget does', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcdef')).toBe(2);
  });
});
