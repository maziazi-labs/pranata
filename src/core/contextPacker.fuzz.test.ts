import { describe, expect, it } from 'vitest';

import { packContext, type PackerFile } from './contextPacker';
import { rankByRisk, type DiffstatEntry } from './riskRank';

/**
 * A pull request of a given shape, drawn from a seed.
 *
 * The seed is fixed, so the same pull requests come back on every run and a
 * failure can be looked at again.
 */
function pullRequest(seed: number): {
  files: PackerFile[];
  diffstat: DiffstatEntry[];
  budget: number;
} {
  let state = seed;
  const next = (max: number): number => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state % max;
  };

  const fileCount = 1 + next(12);
  const files: PackerFile[] = Array.from({ length: fileCount }, (_unused, index) => {
    const lineCount = next(40);
    const lineLength = 1 + next(300);
    return {
      path: `src/file-${index}.ts`,
      lines: Array.from({ length: lineCount }, () => `+${'x'.repeat(lineLength)}`),
    };
  });
  const diffstat: DiffstatEntry[] = files.map((file) => ({
    path: file.path,
    status: 'modified',
    linesAdded: file.lines.length,
    linesRemoved: 0,
  }));

  return { files, diffstat, budget: 1 + next(900) };
}

/** The characters the text holds for one file. */
function charsHeld(text: string, path: string): number {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `### ${path}`);
  if (start === -1) return -1;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('### '));
  let total = 0;
  for (const line of (end === -1 ? rest : rest.slice(0, end))) {
    if (line.startsWith('+')) total += line.length + 1;
  }
  return total;
}

/** The characters the whole diff of a file is worth. */
function charsOfWholeFile(file: PackerFile): number {
  return file.lines.reduce((total, line) => total + line.length + 1, 0);
}

describe('packContext — drawn pull requests', () => {
  it('never exceeds the budget', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const { files, diffstat, budget } = pullRequest(seed);
      const ranked = rankByRisk({ diffstat, bugHistory: [], now: '2026-11-30T12:00:00.000Z' });

      const packed = packContext({ files, diffstat, ranked, budget });

      expect(packed.tokens).toBeLessThanOrEqual(budget);
    }
  });

  it('keeps the risk order in the characters that are left', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const { files, diffstat, budget } = pullRequest(seed);
      const ranked = rankByRisk({ diffstat, bugHistory: [], now: '2026-11-30T12:00:00.000Z' });

      const packed = packContext({ files, diffstat, ranked, budget });

      // A file that has a diff never appears in the text as an empty
      // section: a file the text does not cover is named in the diffstat
      // instead.
      for (const path of packed.includedFiles) {
        const file = files.find((one) => one.path === path);
        if (file === undefined || file.lines.length === 0) continue;
        expect(charsHeld(packed.text, path)).toBeGreaterThan(0);
      }

      if (packed.tier !== 1) continue;

      const order = packed.includedFiles;
      for (let index = 1; index < order.length; index += 1) {
        const above = files.find((file) => file.path === order[index - 1]);
        const below = files.find((file) => file.path === order[index]);
        if (above === undefined || below === undefined) continue;

        const aboveChars = charsHeld(packed.text, above.path);
        const belowChars = charsHeld(packed.text, below.path);

        // Every file that has a diff keeps a line: a file with no line at
        // all is a file the text does not cover, and that is Tier 2's job.
        if (below.lines.length > 0) {
          expect(belowChars).toBeGreaterThan(0);
        }

        // The file below holds no more than the file above, unless the file
        // above is whole, or its first line is longer than everything the
        // file above holds.
        const firstLine = below.lines[0];
        const floor = firstLine === undefined ? 0 : firstLine.length + 1;
        const aboveIsWhole = aboveChars >= charsOfWholeFile(above);
        const belowCannotFit = aboveChars < floor;
        if (!aboveIsWhole && !belowCannotFit) {
          expect(belowChars).toBeLessThanOrEqual(aboveChars);
        }
      }
    }
  });
});
