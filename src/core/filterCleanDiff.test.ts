import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { filterCleanDiff, MAX_LINES_PER_FILE } from './filterCleanDiff';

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

/**
 * The content lines of a section.
 *
 * The two lines that name a file are not content, and a removed line whose
 * text begins with two dashes is written `--- …` — so a `---` line is a
 * marker only when the line after it is its `+++` counterpart.
 */
function contentLinesOf(section: string[]): string[] {
  const lines: string[] = [];
  let pendingMarker: string | undefined;

  for (const line of section) {
    if (pendingMarker !== undefined) {
      if (line.startsWith('+++ ')) {
        pendingMarker = undefined;
        continue;
      }
      lines.push(pendingMarker);
      pendingMarker = undefined;
    }

    if (line.startsWith('--- ')) {
      pendingMarker = line;
      continue;
    }
    lines.push(line);
  }

  if (pendingMarker !== undefined) lines.push(pendingMarker);

  return lines.filter((line) => line.startsWith('+') || line.startsWith('-') || line.startsWith(' '));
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
    expect(contentLinesOf(section)).toHaveLength(MAX_LINES_PER_FILE);
  });

  it('names the file and the budget in the marker', () => {
    const marker = filtered.diff.split('\n').find((line) => line.includes('elided'));

    expect(marker).toBe(
      `… ${filtered.truncated[0]?.elidedLines} diff lines elided from src/summary.js (per-file budget: 150 lines) …`,
    );
  });

  it('cuts a hunk whole or not at all, so that no header names a range that is gone', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      '+const b = 2;',
      '@@ -10,2 +11,4 @@',
      ' const c = 3;',
      '+const d = 4;',
      '+const e = 5;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff, { maxLinesPerFile: 2 });
    const headers = filtered.diff.split('\n').filter((line) => line.startsWith('@@ '));

    // The first hunk fits and is kept whole; the second one is cut, and its
    // header — which would name a range the lines below it no longer cover —
    // goes with the content that was lost.
    expect(headers).toEqual(['@@ -1,2 +1,3 @@']);
    expect(filtered.diff).toContain('+const b = 2;');
    expect(filtered.diff).not.toContain('+const d = 4;');
    expect(filtered.truncated).toEqual([{ path: 'src/a.ts', keptLines: 2, elidedLines: 4 }]);
  });

  it('leaves no header of its own on a file whose only hunk was cut', () => {
    const section = sectionsOf(filtered.diff).get('src/summary.js') ?? [];

    expect(section.filter((line) => line.startsWith('@@ '))).toEqual([]);
  });

  it('names every file it kept, and holds the lines of it', () => {
    // The blocks are the files of the diff, one by one: the path the filter
    // resolved and the lines that survived in it.
    expect(filtered.fileBlocks.map((block) => block.path)).toEqual(filtered.files);
    for (const block of filtered.fileBlocks) {
      expect(block.lines.length).toBeGreaterThan(0);
      expect(block.lines.some((line) => line.startsWith('+') || line.startsWith('-'))).toBe(true);
    }
  });

  it('holds the lines of a file it kept, without the lines that name its two sides', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      '+const b = 2;',
      ' const c = 3;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    const block = filtered.fileBlocks[0];

    expect(block?.path).toBe('src/a.ts');
    expect(block?.lines).toEqual([
      'index 1111111..2222222 100644',
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      '+const b = 2;',
      ' const c = 3;',
    ]);
  });

  it('names a file it kept by the path git had to quote', () => {
    const diff = [
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      'index 1111111..2222222 100644',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.fileBlocks.map((block) => block.path)).toEqual(['café.txt']);
  });

  it('holds no block of a file it dropped', () => {
    expect(filtered.fileBlocks.map((block) => block.path)).not.toContain('package-lock.json');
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
    expect(empty.unsupported).toBe(false);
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
      { path: 'src/summary.js', keptLines: 2, elidedLines: 3 },
    ]);
    expect(filtered.diff).toContain(
      '… 3 diff lines elided from src/summary.js (per-file budget: 2 lines) …',
    );
  });

  it('reads a path that holds a space, the way git writes it', () => {
    // Git does not quote a path that holds a space: it writes it as it is and
    // marks the end of the file marker with a tab.
    const diff = [
      'diff --git a/src dir/my file.ts b/src dir/my file.ts',
      'index 1111111..2222222 100644',
      '--- a/src dir/my file.ts\t',
      '+++ b/src dir/my file.ts\t',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['src dir/my file.ts']);
    expect(filtered.dropped).toEqual([]);
  });

  it('reads a path that holds a space from the header of a file with no marker', () => {
    const diff = [
      'diff --git a/src dir/my icon.png b/src dir/my icon.png',
      'index 1111111..2222222 100644',
      'Binary files a/src dir/my icon.png and b/src dir/my icon.png differ',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.dropped).toEqual([{ path: 'src dir/my icon.png', reason: 'binary' }]);
  });

  it('reads a path that git quoted because it holds a character outside ASCII', () => {
    // Git writes the bytes of such a path as octal escapes.
    const diff = [
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      'index 1111111..2222222 100644',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['café.txt']);
  });

  it('reads the path of a rename, which carries no marker of its own', () => {
    const diff = [
      'diff --git a/src/old name.ts b/src/new name.ts',
      'similarity index 100%',
      'rename from src/old name.ts',
      'rename to src/new name.ts',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual(['src/new name.ts']);
  });

  it('drops a file that was renamed into a vendored directory', () => {
    const diff = [
      'diff --git a/src/keep.ts b/vendor/keep.ts',
      'similarity index 100%',
      'rename from src/keep.ts',
      'rename to vendor/keep.ts',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.files).toEqual([]);
    expect(filtered.dropped).toEqual([{ path: 'vendor/keep.ts', reason: 'vendored' }]);
  });

  it('drops the header of a patch, which carries the commit it came from', () => {
    const diff = [
      'From 4c521ce967af97a3e85a4db372125a9f0db6e505 Mon Sep 17 00:00:00 2001',
      'Subject: [PATCH] chore: bump the dependency tree',
      '',
      'diff --git a/src/keep.ts b/src/keep.ts',
      'index 1111111..2222222 100644',
      '--- a/src/keep.ts',
      '+++ b/src/keep.ts',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.diff).not.toContain('4c521ce967af97a3e85a4db372125a9f0db6e505');
    expect(filtered.diff).not.toContain('Subject:');
    expect(filtered.files).toEqual(['src/keep.ts']);
  });

  it('says that it does not read a diff it does not understand', () => {
    // A combined merge diff carries no `diff --git` line.
    const diff = [
      'diff --cc src/keep.ts',
      'index 1111111,2222222..3333333',
      '--- a/src/keep.ts',
      '+++ b/src/keep.ts',
      '@@ -1,1 +1,2 @@',
      ' const a = 1;',
      '+const b = 2;',
      '',
    ].join('\n');

    const filtered = filterCleanDiff(diff);
    expect(filtered.unsupported).toBe(true);
    expect(filtered.diff).toBe('');
    expect(filtered.files).toEqual([]);
  });

  it('keeps nothing of a diff whose every file was dropped', () => {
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
    expect(filtered.diff).toBe('');
    expect(filtered.unsupported).toBe(false);
  });
});
