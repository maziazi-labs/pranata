import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CHAR_PER_TOKEN,
  DEFAULT_TOKEN_BUDGET,
  estimateTokens,
  MAX_TIER_2_FILES,
  packContext,
  type PackerFile,
} from './contextPacker';
import { filterCleanDiff } from './filterCleanDiff';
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
    status: 'modified',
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

/** How many characters of a file the packed text holds. */
function charsHeld(text: string, path: string): number {
  let total = 0;
  for (const line of sectionOf(text, path).split('\n')) {
    if (line.startsWith('+')) total += line.length + 1;
  }
  return total;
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
      budget: DEFAULT_TOKEN_BUDGET,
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

    const packed = packContext({ files, diffstat: diffstatFor(files), ranked , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.includedFiles).toEqual(['src/high.ts', 'src/low.ts']);
    expect(packed.text.indexOf('src/high.ts')).toBeLessThan(
      packed.text.indexOf('src/low.ts'),
    );
  });

  it('has nothing to pack when no file changed', () => {
    const packed = packContext({ files: [], diffstat: [], ranked: [] , budget: DEFAULT_TOKEN_BUDGET });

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
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.tier).toBe(1);
    expect(packed.state).toBe('compacted');
    expect(packed.text).toContain('[ELIDED:');
    expect(packed.elidedFiles).toHaveLength(8);
    expect(packed.compactedFiles).toEqual([]);
    expect(packed.note).toBe(
      '8 of the changed files were shortened to fit the 2000-token budget.',
    );
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('says in the note that one file was shortened, in the singular', () => {
    const files = [makeFile('src/only.ts', 40)];

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: 100,
    });

    expect(packed.tier).toBe(1);
    expect(packed.elidedFiles).toHaveLength(1);
    expect(packed.note).toBe(
      '1 of the changed files was shortened to fit the 100-token budget.',
    );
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

  it('does not cut a risky file short while a trivial one keeps more', () => {
    const risky = {
      path: 'src/risky.ts',
      lines: Array.from({ length: 100 }, () => `+${'x'.repeat(300)}`),
    };
    const trivial = {
      path: 'src/trivial.ts',
      lines: Array.from({ length: 90 }, () => `+${'y'.repeat(5)}`),
    };
    const files = [risky, trivial];
    const ranked = rankedFor(files, (path) => (path === 'src/risky.ts' ? 100 : 90));

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked,
      budget: 400,
    });

    expect(charsHeld(packed.text, 'src/risky.ts')).toBeGreaterThanOrEqual(
      charsHeld(packed.text, 'src/trivial.ts'),
    );
  });

  it('holds the risk order in the characters that are left', () => {
    // Six files of the same churn, so the ranking orders them by path, and
    // lines of very different lengths. Before the repair of the order, the
    // second file kept more characters than the first.
    const lengths = [195, 105, 60, 300, 195, 105];
    const files = lengths.map((length, index) => ({
      path: `src/file-${index}.ts`,
      lines: Array.from({ length: 80 }, () => `+${'x'.repeat(length - 1)}`),
    }));

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: 900,
    });

    expect(packed.tier).toBe(1);
    const held = files.map((file) => charsHeld(packed.text, file.path));
    for (let index = 1; index < held.length; index++) {
      expect(held[index - 1]).toBeGreaterThanOrEqual(held[index] ?? 0);
    }
  });

  it('keeps the budget busy while it shortens the files', () => {
    const files = Array.from({ length: 3 }, (_unused, index) => ({
      path: `src/file-${index}.ts`,
      lines: Array.from({ length: 10 }, () => `+${'z'.repeat(1000)}`),
    }));

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.tier).toBe(1);
    // No file holds more than the file above it in the risk order, and no
    // file is cut to nothing.
    expect(linesHeld(packed.text, 'src/file-0.ts')).toBeGreaterThanOrEqual(
      linesHeld(packed.text, 'src/file-1.ts'),
    );
    expect(linesHeld(packed.text, 'src/file-1.ts')).toBeGreaterThanOrEqual(
      linesHeld(packed.text, 'src/file-2.ts'),
    );
    expect(linesHeld(packed.text, 'src/file-2.ts')).toBeGreaterThan(0);
    // What the budget cannot buy is shorter than the longest line, and a
    // line is never split to fit.
    expect(packed.tokens * CHAR_PER_TOKEN).toBeGreaterThan(
      DEFAULT_TOKEN_BUDGET * CHAR_PER_TOKEN - 1001,
    );
  });

  it('gives a file with no churn in the diffstat its content', () => {
    const files = [
      { path: 'src/huge.ts', lines: Array.from({ length: 100 }, () => `+${'h'.repeat(100)}`) },
      { path: 'src/zero.ts', lines: ['+tiny'] },
    ];
    const diffstat: DiffstatEntry[] = [
      { path: 'src/huge.ts', status: 'modified', linesAdded: 100, linesRemoved: 0 },
      { path: 'src/zero.ts', status: 'modified', linesAdded: 0, linesRemoved: 0 },
    ];
    const ranked = rankedFor(files);

    const packed = packContext({ files, diffstat, ranked , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.tier).toBe(1);
    expect(packed.includedFiles).toContain('src/zero.ts');
  });

  it('says that a file only the diffstat knows about is not in the text', () => {
    const files = [makeFile('src/a.ts', 5)];
    const diffstat: DiffstatEntry[] = [
      ...diffstatFor(files),
      { path: 'src/only-stat.ts', status: 'modified', linesAdded: 3, linesRemoved: 1 },
    ];

    const packed = packContext({ files, diffstat, ranked: rankedFor(files) , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.tier).toBe(1);
    expect(packed.includedFiles).toEqual(['src/a.ts']);
    expect(packed.compactedFiles).toEqual(['src/only-stat.ts']);
    expect(packed.state).toBe('compacted');
    expect(packed.note).toContain('1 changed files');
  });

  it('counts a file that appears twice once, and keeps its content', () => {
    const files = [
      { path: 'src/a.ts', lines: ['+one'] },
      { path: 'src/a.ts', lines: ['+two'] },
    ];
    const diffstat: DiffstatEntry[] = [
      { path: 'src/a.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
      { path: 'src/a.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
    ];

    const packed = packContext({ files, diffstat, ranked: rankedFor(files) , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.includedFiles).toEqual(['src/a.ts']);
    expect(packed.text).toContain('+one');
    expect(packed.text).toContain('+two');
  });

  it('reads the files in the order the ranking gives, not in the order they arrive', () => {
    const files = [makeFile('src/first.ts', 5), makeFile('src/second.ts', 5)];
    const ranked = rankedFor(files, (path) => (path === 'src/second.ts' ? 100 : 1));

    const packed = packContext({ files, diffstat: diffstatFor(files), ranked , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.includedFiles).toEqual(['src/second.ts', 'src/first.ts']);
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
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.tier).toBe(2);
    expect(packed.state).toBe('compacted');
    expect(packed.text).toContain('### Diffstat');
    expect(packed.text).toContain('[COMPACTED:');
    expect(packed.text).toContain('summarized in diffstat');
    expect(packed.includedFiles).toEqual([
      'src/file-000.ts',
      'src/file-001.ts',
      'src/file-002.ts',
      'src/file-003.ts',
      'src/file-004.ts',
    ]);
    expect(packed.includedFiles).toHaveLength(MAX_TIER_2_FILES);
    expect(packed.compactedFiles).toHaveLength(200 - packed.includedFiles.length);
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('lists every changed file in the diffstat', () => {
    const packed = packContext({
      files: manyFiles,
      diffstat: diffstatFor(manyFiles),
      ranked: rankedFor(manyFiles),
      budget: DEFAULT_TOKEN_BUDGET,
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
      budget: DEFAULT_TOKEN_BUDGET,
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
      budget: DEFAULT_TOKEN_BUDGET,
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
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.text).not.toContain('summarized in diffstat');
    expect(packed.text).toContain('not listed');
  });

  it('says that the files are not listed when the diffstat does not list them', () => {
    const files = Array.from({ length: 120 }, (_unused, index) =>
      makeFile(`src/file-${String(index).padStart(3, '0')}.ts`, 5),
    );

    const packed = packContext({
      files,
      diffstat: [],
      ranked: rankedFor(files),
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.tier).toBe(2);
    expect(packed.compactedFiles).toHaveLength(120 - packed.includedFiles.length);
    expect(packed.text).toContain('not listed');
    expect(packed.text).not.toContain('summarized in diffstat');
  });

  it('does not claim that the riskiest files fit when no file content fits', () => {
    const files = Array.from({ length: 2_000 }, (_unused, index) =>
      makeFile(`src/deeply/nested/file-${String(index).padStart(4, '0')}.ts`, 5),
    );

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: DEFAULT_TOKEN_BUDGET,
    });

    expect(packed.tier).toBe(3);
    expect(packed.includedFiles).toEqual([]);
    expect(packed.note).not.toContain('riskiest changed files fit');
    expect(packed.note).toContain('missing');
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
        budget: DEFAULT_TOKEN_BUDGET,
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

  it('keeps the text inside a budget that is almost nothing', () => {
    const files = [makeFile('src/a.ts', 10)];

    for (let budget = 1; budget <= 30; budget += 1) {
      const packed = packContext({
        files,
        diffstat: diffstatFor(files),
        ranked: rankedFor(files),
        budget,
      });

      expect(packed.tokens).toBeLessThanOrEqual(budget);
    }
  });

  it('falls back to the default budget when the budget is not a number', () => {
    const files = [makeFile('src/a.ts', 10)];

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: Number.NaN,
    });

    expect(packed.budget).toBe(DEFAULT_TOKEN_BUDGET);
    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('says that the change is missing when the budget is not a number of tokens', () => {
    const files = [makeFile('src/a.ts', 10)];

    const packed = packContext({
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: -5,
    });

    expect(packed.budget).toBe(0);
    expect(packed.tokens).toBe(0);
    expect(packed.state).toBe('degraded');
    expect(packed.note).toContain('missing');
  });

  it('packs the same text every time', () => {
    const files = Array.from({ length: 30 }, (_unused, index) =>
      makeFile(`src/file-${index}.ts`, 30),
    );
    const input = {
      files,
      diffstat: diffstatFor(files),
      ranked: rankedFor(files),
      budget: DEFAULT_TOKEN_BUDGET,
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

  /** The diff of every file the pipeline keeps, and the diffstat of them all. */
  function pipeline(raw: string): {
    files: PackerFile[];
    diffstat: DiffstatEntry[];
    ranked: RankedFile[];
  } {
    const everyFile = splitDiff(raw);
    const diffstat = diffstatFor(everyFile);
    const filtered = filterCleanDiff(raw);
    const files = splitDiff(filtered.diff);
    const ranked = rankByRisk({
      diffstat,
      bugHistory: [],
      now: '2026-11-30T12:00:00.000Z',
    });
    return { files, diffstat, ranked };
  }

  it('packs the recorded diff of the demo repository inside the budget', () => {
    const { files, diffstat, ranked } = pipeline(rawDiff);

    const packed = packContext({ files, diffstat, ranked , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.tokens).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
    // The four files the diff filter keeps do not fit whole, so the packer
    // falls back to the diffstat and the riskiest files.
    expect(packed.tier).toBe(2);
    expect(packed.includedFiles).toEqual(['src/summary.js', 'src/pr-title.js']);
  });

  it('keeps the file that changed most at the top', () => {
    const { files, diffstat, ranked } = pipeline(rawDiff);

    const packed = packContext({ files, diffstat, ranked , budget: DEFAULT_TOKEN_BUDGET });

    expect(packed.includedFiles[0]).toBe(ranked[0]?.path);
  });

  it('says that the files the diff filter left out are not in the text', () => {
    const { files, diffstat, ranked } = pipeline(rawDiff);

    const packed = packContext({ files, diffstat, ranked , budget: DEFAULT_TOKEN_BUDGET });

    const changed = diffstat.map((entry) => entry.path);
    const notIncluded = changed.filter((path) => !packed.includedFiles.includes(path));
    expect(notIncluded).toContain('yarn.lock');
    expect(packed.compactedFiles.slice().sort()).toEqual(notIncluded.slice().sort());
    expect(packed.state).toBe('compacted');
    expect(packed.note).toContain('not in the text');
  });

  it('counts the tokens of a text the way the budget does', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcdef')).toBe(2);
  });
});
