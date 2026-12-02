import { describe, expect, it } from 'vitest';

import { MAX_TIER_2_FILES, packContext, type PackerFile } from './contextPacker';
import { rankByRisk, type DiffstatEntry } from './riskRank';

/**
 * The three tiers of the packer, on a pull request that is far too big.
 *
 * The packer is what keeps a giant pull request inside the budget of one
 * model call, and it degrades in three steps: every file whole, then the
 * diffstat and the riskiest files, and finally the file list alone. Each
 * step says what it left out — a reader of the message must never mistake a
 * compacted message for the whole change.
 *
 * This file is the regression of that ladder on a pull request of a realistic
 * giant shape: a hundred and twenty files of two hundred lines each.
 */

/** How many files the giant pull request changes. */
const FILES = 120;

/** How many lines each of them changes. */
const LINES = 200;

/**
 * A pull request of a given size, as the packer reads it.
 *
 * The seed is fixed — the shape of the pull request is written down, not
 * drawn — so a failure can be looked at again and again.
 */
function giantPullRequest(): { files: PackerFile[]; diffstat: DiffstatEntry[] } {
  const files: PackerFile[] = Array.from({ length: FILES }, (_unused, index) => ({
    path: `src/big/file-${String(index).padStart(3, '0')}.ts`,
    lines: Array.from(
      { length: LINES },
      (_alsoUnused, line) => `+${String(line).padStart(4, '0')} ${'x'.repeat(40)}`,
    ),
  }));

  const diffstat: DiffstatEntry[] = files.map((file) => ({
    path: file.path,
    status: 'modified',
    linesAdded: file.lines.length,
    linesRemoved: 0,
  }));

  return { files, diffstat };
}

/** The ranking of the giant pull request, with no bug history to weight it. */
function ranking(diffstat: DiffstatEntry[]): ReturnType<typeof rankByRisk> {
  return rankByRisk({ diffstat, bugHistory: [], now: '2026-12-01T00:00:00.000Z' });
}

describe('the packer, on a pull request of a hundred and twenty files', () => {
  it('keeps every file whole when the budget holds them all', () => {
    const { files, diffstat } = giantPullRequest();

    const packed = packContext({
      files,
      diffstat,
      ranked: ranking(diffstat),
      budget: 400_000,
    });

    // Tier 1: every changed file is in the text, in full, and nothing is
    // said about what is missing — because nothing is.
    expect(packed.tier).toBe(1);
    expect(packed.state).toBe('complete');
    expect(packed.note).toBeNull();
    expect(packed.includedFiles).toHaveLength(FILES);
    expect(packed.elidedFiles).toHaveLength(0);
    expect(packed.compactedFiles).toHaveLength(0);
    expect(packed.text).not.toContain('[ELIDED');
    expect(packed.text).not.toContain('[COMPACTED');
  });

  it('shortens the files, and says how many lines of each are missing', () => {
    const { files, diffstat } = giantPullRequest();

    const packed = packContext({
      files,
      diffstat,
      ranked: ranking(diffstat),
      budget: 4_000,
    });

    // Tier 1 still covers every file — every file keeps at least one line of
    // its diff — but the content of the files is shortened, and the marker
    // says how much of each file is not there.
    expect(packed.tier).toBe(1);
    expect(packed.state).toBe('compacted');
    expect(packed.includedFiles).toHaveLength(FILES);
    expect(packed.elidedFiles.length).toBeGreaterThan(0);
    expect(packed.text).toMatch(/\[ELIDED: \d+ lines\]/);
    // The text never exceeds the budget, however big the pull request is.
    expect(packed.tokens).toBeLessThanOrEqual(4_000);
  });

  it('falls back to the diffstat and the riskiest files', () => {
    const { files, diffstat } = giantPullRequest();

    const packed = packContext({
      files,
      diffstat,
      ranked: ranking(diffstat),
      budget: 2_000,
    });

    // Tier 2: the whole diffstat is kept, so every changed file is still
    // accounted for, and the content of the riskiest files is kept.
    expect(packed.tier).toBe(2);
    expect(packed.state).toBe('compacted');
    expect(packed.text).toContain('### Diffstat');
    expect(packed.includedFiles).toHaveLength(MAX_TIER_2_FILES);
    expect(packed.compactedFiles).toHaveLength(FILES - MAX_TIER_2_FILES);
    // Every changed file is named by the diffstat, so none of them is lost.
    for (const file of files) {
      expect(packed.text).toContain(`${file.path} +${LINES} -0`);
    }
    // The files whose content is not in the text are named by a marker.
    expect(packed.text).toContain(
      `[COMPACTED: ${FILES - MAX_TIER_2_FILES} other files summarized in diffstat]`,
    );
    expect(packed.note).toContain('is not in the text');
    expect(packed.tokens).toBeLessThanOrEqual(2_000);
  });

  it('falls back to the file list alone, and does not claim a summary that is not there', () => {
    const { files, diffstat } = giantPullRequest();

    const packed = packContext({
      files,
      diffstat,
      ranked: ranking(diffstat),
      budget: 1_000,
    });

    // Tier 3: not even the diffstat and the riskiest files fit. The packer
    // keeps what it can and says plainly that the rest is missing.
    expect(packed.tier).toBe(3);
    expect(packed.state).toBe('degraded');
    expect(packed.includedFiles).toHaveLength(0);
    expect(packed.note).toContain('The diff content of every changed file is missing.');
    // The marker names the files that are not listed at all, and it does not
    // claim that a diffstat stands for them.
    expect(packed.text).toContain('[COMPACTED: 15 other files not listed]');
    expect(packed.text).not.toContain('summarized in diffstat');
    expect(packed.tokens).toBeLessThanOrEqual(1_000);
  });

  it('says that nothing of the change is in the text when the budget is almost nothing', () => {
    const { files, diffstat } = giantPullRequest();

    const packed = packContext({
      files,
      diffstat,
      ranked: ranking(diffstat),
      budget: 20,
    });

    expect(packed.tier).toBe(3);
    expect(packed.state).toBe('degraded');
    expect(packed.text).toContain('[COMPACTED: 120 other files not listed]');
    expect(packed.note).toContain('The diff content of every changed file is missing.');
    expect(packed.tokens).toBeLessThanOrEqual(20);
  });

  it('never exceeds the budget, whatever the size of the pull request', () => {
    const { files, diffstat } = giantPullRequest();
    const ranked = ranking(diffstat);

    for (const budget of [1, 20, 100, 1_000, 2_000, 4_000, 20_000, 200_000, 400_000]) {
      const packed = packContext({ files, diffstat, ranked, budget });

      expect(packed.tokens).toBeLessThanOrEqual(budget);
      // Every tier is reachable, and every one of them says something about
      // what it left out — the text is never quietly the whole change.
      if (packed.state !== 'complete') {
        expect(packed.note).not.toBeNull();
      }
    }
  });
});
