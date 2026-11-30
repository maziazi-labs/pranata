import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { elisionMarker, filterCleanDiff, MAX_LINES_PER_FILE } from './filterCleanDiff';

/**
 * The diff the tests read: the change set of the demo repository, taken from
 * a real commit of a local working copy of it. It holds one file of every kind
 * the filter removes, and one file that is longer than the per-file budget.
 * The fixtures and where they came from are described in
 * `src/core/__fixtures__/README.md`.
 */
const demoDiff = readFileSync(new URL('./__fixtures__/demo-changes.diff', import.meta.url), 'utf8');

/** The sections of a filtered diff, split at their `diff --git` lines. */
function sectionsOf(diff: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let path: string | undefined;

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      path = line.replace(/^diff --git a\/(.*) b\/.*$/, '$1');
      sections.set(path ?? '', []);
      continue;
    }
    if (path !== undefined) sections.get(path)?.push(line);
  }

  return sections;
}

describe('filterCleanDiff', () => {
  const filtered = filterCleanDiff(demoDiff);

  it('keeps the files that carry the change', () => {
    expect(filtered.files).toEqual([
      'src/locales.js',
      'src/pr-title.js',
      'src/summary.js',
      'tests/pr-title.test.js',
    ]);
  });

  it('drops every lockfile', () => {
    const dropped = filtered.dropped.filter((entry) => entry.reason === 'lockfile');
    expect(dropped.map((entry) => entry.path)).toEqual(['package-lock.json', 'yarn.lock']);
  });

  it('drops generated code, by directory and by file name', () => {
    const dropped = filtered.dropped
      .filter((entry) => entry.reason === 'generated')
      .map((entry) => entry.path);

    expect(dropped).toEqual([
      'assets/widget.g.dart',
      'build/flags.generated.js',
      'dist/app.min.js',
      'generated/api/client.ts',
      'out/scratch.txt',
      'src/schema.generated.ts',
      'target/report.txt',
    ]);
  });

  it('drops vendored directories', () => {
    const dropped = filtered.dropped
      .filter((entry) => entry.reason === 'vendored')
      .map((entry) => entry.path);

    expect(dropped).toEqual([
      'node_modules/mini-lru/index.js',
      'third_party/legacy/parser.py',
      'thirdparty/old/thing.js',
      'vendor/mini-lru.js',
    ]);
  });

  it('drops binary assets', () => {
    const dropped = filtered.dropped.filter((entry) => entry.reason === 'binary');
    expect(dropped.map((entry) => entry.path)).toEqual(['assets/mark.png']);
  });

  it('leaves nothing of a dropped file in the diff itself', () => {
    for (const entry of filtered.dropped) {
      expect(filtered.diff).not.toContain(entry.path);
    }
  });

  it('truncates a long file to the budget and says how much was removed', () => {
    const truncated = filtered.truncated;
    expect(truncated).toHaveLength(1);
    expect(truncated[0]?.path).toBe('src/summary.js');
    expect(truncated[0]?.keptLines).toBe(MAX_LINES_PER_FILE);
    expect(truncated[0]?.elidedLines).toBeGreaterThan(0);

    const section = sectionsOf(filtered.diff).get('src/summary.js') ?? [];
    const content = section.filter(
      (line) =>
        (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) &&
        !line.startsWith('+++ ') &&
        !line.startsWith('--- '),
    ).length;
    expect(content).toBe(MAX_LINES_PER_FILE);
    expect(section).toContain(elisionMarker(truncated[0]?.elidedLines ?? 0, MAX_LINES_PER_FILE));
  });

  it('names the budget in the marker, so the reader knows what was removed', () => {
    const marker = filtered.diff
      .split('\n')
      .find((line) => line.includes('elided'));

    expect(marker).toBeDefined();
    expect(marker).toContain('150');
    expect(marker).toMatch(/\d+ diff lines elided/);
  });

  it('produces the same result for the same input', () => {
    expect(filterCleanDiff(demoDiff)).toEqual(filtered);
  });

  it('returns an empty result for an empty diff', () => {
    const empty = filterCleanDiff('');
    expect(empty.diff).toBe('');
    expect(empty.files).toEqual([]);
    expect(empty.dropped).toEqual([]);
    expect(empty.truncated).toEqual([]);
  });
});

describe('filterCleanDiff — the rules on their own', () => {
  it('drops a lockfile by its name, wherever it sits', () => {
    const diff = [
      'diff --git a/package-lock.json b/package-lock.json',
      'index 1111111..2222222 100644',
      '--- a/package-lock.json',
      '+++ b/package-lock.json',
      '@@ -1 +1 @@',
      '-  "version": "0.4.0",',
      '+  "version": "0.4.1",',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual([]);
    expect(filtered.dropped).toEqual([{ path: 'package-lock.json', reason: 'lockfile' }]);
  });

  it('drops a git binary patch', () => {
    const diff = [
      'diff --git a/assets/mark.png b/assets/mark.png',
      'index 1111111..2222222 100644',
      'GIT binary patch',
      'literal 8',
      'Pc$@(O0000',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual([]);
    expect(filtered.dropped).toEqual([{ path: 'assets/mark.png', reason: 'binary' }]);
  });

  it('keeps a file that is only a near miss of a generated one', () => {
    const diff = [
      'diff --git a/src/build-tools.js b/src/build-tools.js',
      'index 1111111..2222222 100644',
      '--- a/src/build-tools.js',
      '+++ b/src/build-tools.js',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['src/build-tools.js']);
    expect(filtered.dropped).toEqual([]);
  });

  it('reads the path of a deleted file from the old side', () => {
    const diff = [
      'diff --git a/src/gone.js b/src/gone.js',
      'deleted file mode 100644',
      'index 1111111..0000000',
      '--- a/src/gone.js',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-const a = 1;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['src/gone.js']);
  });

  it('honours a budget that the caller sets', () => {
    const diff = [
      'diff --git a/src/summary.js b/src/summary.js',
      'index 1111111..2222222 100644',
      '--- a/src/summary.js',
      '+++ b/src/summary.js',
      '@@ -1,0 +1,4 @@',
      '+const a = 1;',
      '+const b = 2;',
      '+const c = 3;',
      '+const d = 4;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff, { maxLinesPerFile: 2 });
    expect(filtered.truncated).toEqual([
      { path: 'src/summary.js', keptLines: 2, elidedLines: 2 },
    ]);
    expect(filtered.diff).toContain(elisionMarker(2, 2));
  });

  it('reads a path that git quoted because it holds a space', () => {
    const diff = [
      'diff --git "a/src/my file.ts" "b/src/my file.ts"',
      'index 1111111..2222222 100644',
      '--- "a/src/my file.ts"',
      '+++ "b/src/my file.ts"',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['src/my file.ts']);
    expect(filtered.dropped).toEqual([]);
  });

  it('reads a quoted path of a file that carries no marker of its own', () => {
    const diff = [
      'diff --git "a/assets/my icon.png" "b/assets/my icon.png"',
      'index 1111111..2222222 100644',
      'Binary files "a/assets/my icon.png" and "b/assets/my icon.png" differ',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.dropped).toEqual([{ path: 'assets/my icon.png', reason: 'binary' }]);
  });

  it('keeps nothing of a diff whose every file was dropped', () => {
    const diff = [
      'From 4c521ce967af97a3e85a4db372125a9f0db6e505 Mon Sep 17 00:00:00 2001',
      'Subject: [PATCH] chore: bump the dependency tree',
      '',
      'diff --git a/package-lock.json b/package-lock.json',
      'index 1111111..2222222 100644',
      '--- a/package-lock.json',
      '+++ b/package-lock.json',
      '@@ -1 +1 @@',
      '-  "version": "0.4.0",',
      '+  "version": "0.4.1",',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual([]);
    expect(filtered.diff).toBe('');
  });
});
