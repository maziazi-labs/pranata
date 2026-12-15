/**
 * Strips a unified diff down to what may reach the model or the cache key.
 *
 * Two budgets are enforced here, and they exist for the same reason: a Forge
 * LLM call bills for the tokens it reads and for the seconds it waits, so a
 * patch that is 12,000 lines of lockfile is not twelve times more informative
 * than the 2,000 lines that carry the change.
 *
 * The first budget removes whole files that carry no signal: lockfiles,
 * generated output, vendored code and binary assets. The second budget
 * truncates the files that survive to {@link MAX_LINES_PER_FILE} content lines
 * and says, in the diff itself, how many lines were removed — a silent
 * truncation reads to the model as a complete file.
 *
 * The function is pure: the same input always produces the same output, so
 * the hash taken over its result is a stable cache key. Nothing that belongs
 * to the commit rather than to the change is kept: the header of a patch
 * carries the commit SHA and the commit message, and a SHA in the filtered
 * diff would give every commit its own cache key.
 */

/** The number of diff content lines kept per file. */
export const MAX_LINES_PER_FILE = 150;

/** Why a changed file was removed from the diff. */
export type DropReason = 'lockfile' | 'generated' | 'vendored' | 'binary';

/** A changed file that was removed, and the rule that removed it. */
export interface DroppedFile {
  path: string;
  reason: DropReason;
}

/** A file whose diff was truncated, and how much of it was kept. */
export interface TruncatedFile {
  path: string;
  /** The content lines kept — the budget counts content, not hunk headers. */
  keptLines: number;
  /** The lines removed from the diff, hunk headers among them. */
  elidedLines: number;
}

/**
 * One file of a filtered diff: the path the diff resolves, and its lines.
 *
 * The header of the file is not in the lines: whoever packs them writes the
 * header itself, and the header of a file is the one part of a diff that says
 * nothing about the change.
 */
export interface FilteredFile {
  /** The path of the file, as the diff resolves it. */
  path: string;
  /** The lines of the file that survived, without the header of the file. */
  lines: string[];
}

/** What a filtered diff is made of: the diff itself and what it left out. */
export interface FilteredDiff {
  /** The filtered unified diff, safe to hash and to send to the model. */
  diff: string;
  /** The paths of the changed files that survived, in the order of the diff. */
  files: string[];
  /**
   * The content of every file that survived, with the path the diff resolves.
   *
   * The blocks are here so that a caller never has to read the path of a file
   * out of the diff a second time: the path of a file that git quoted, or one
   * that holds a space, is only read right once — here. A caller that reads
   * the paths again gets a different answer for a file with a space in its
   * name, and the file the model is told about is not the file in the diff.
   */
  fileBlocks: FilteredFile[];
  /** The paths that were removed, and why each one was removed. */
  dropped: DroppedFile[];
  /** The files whose diff was shortened, and by how much. */
  truncated: TruncatedFile[];
  /**
   * Whether the diff was in a format this filter does not read.
   *
   * A combined merge diff, for one, carries no `diff --git` line. Such a
   * diff is not an empty change set, and a caller that reads it as one would
   * treat a change it never looked at as a change that passed. The flag says
   * so, and the caller reports it as unknown.
   */
  unsupported: boolean;
}

/** Settings for a single filtering pass. */
export interface FilterCleanDiffOptions {
  /** The number of content lines kept per file. Defaults to {@link MAX_LINES_PER_FILE}. */
  maxLinesPerFile?: number;
}

/**
 * The lockfiles: files that change on almost every install and that describe
 * the dependency tree rather than the change.
 */
const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'poetry.lock',
  'Cargo.lock',
  'go.sum',
  'composer.lock',
]);

/** Directories whose content is produced by a tool rather than written. */
const GENERATED_DIRECTORIES = new Set(['build', 'dist', 'out', 'target', 'generated']);

/** Directories that hold code the project did not write. */
const VENDORED_DIRECTORIES = new Set(['vendor', 'node_modules', 'third_party', 'thirdparty']);

/** The file name patterns that mark generated output. */
const GENERATED_SUFFIXES = ['.generated.', '.min.js', '.g.dart'];

/** A hunk header: it carries the range of the change, not the change itself. */
const HUNK_HEADER = /^@@ /;

/** The line git writes when a file ends without a newline. */
const NO_NEWLINE = /^\\ No newline at end of file$/;

/** The two lines a git diff writes when a file holds binary content. */
const BINARY_MARKERS = [/^Binary files .* differ$/, /^GIT binary patch$/];

/** One file's part of a unified diff. */
interface DiffSection {
  path: string;
  header: string[];
  body: string[];
  binary: boolean;
  /** The old path of a rename, when the diff names one. */
  renameFrom?: string;
  /** The new path of a rename, when the diff names one. */
  renameTo?: string;
}

/** One hunk of a file: its header and the lines it carries. */
interface Hunk {
  header: string;
  content: string[];
}

/**
 * Filters a unified diff.
 *
 * @param rawDiff the diff as it arrived, in unified format
 * @param options the settings for this pass
 * @returns the filtered diff, the paths that survived and what was dropped
 */
export function filterCleanDiff(
  rawDiff: string,
  options?: FilterCleanDiffOptions,
): FilteredDiff {
  const budget = options?.maxLinesPerFile ?? MAX_LINES_PER_FILE;
  const { preamble, sections } = parseSections(rawDiff);

  const kept: string[] = [];
  const files: string[] = [];
  const fileBlocks: FilteredFile[] = [];
  const dropped: DroppedFile[] = [];
  const truncated: TruncatedFile[] = [];

  for (const section of sections) {
    const reason = dropReasonFor(section.path, section.binary);
    if (reason !== undefined) {
      dropped.push({ path: section.path, reason });
      continue;
    }

    const result = truncateHunks(readHunks(section.body), budget);
    const lines = [...section.header, ...result.lines];
    const block = [...contentLines(section.header), ...result.lines];
    if (result.elidedLines > 0) {
      const marker = elisionMarker(section.path, result.elidedLines, budget);
      lines.push(marker);
      block.push(marker);
      truncated.push({
        path: section.path,
        keptLines: result.keptLines,
        elidedLines: result.elidedLines,
      });
    }

    kept.push(lines.join('\n'));
    if (!files.includes(section.path)) files.push(section.path);
    fileBlocks.push({ path: section.path, lines: block });
  }

  // The header of a patch is not part of the change: it carries the commit
  // SHA and the commit message, and a SHA in the filtered diff would give
  // every commit its own cache key. It is dropped, not kept.
  void preamble;

  const body = kept.join('\n');

  return {
    diff: body === '' ? '' : `${body}\n`,
    files,
    fileBlocks,
    dropped,
    truncated,
    unsupported: sections.length === 0 && rawDiff.trim() !== '',
  };
}

/**
 * The lines of a file's header that are about the file and not about the
 * change.
 *
 * The `diff --git` line names the file twice, and the `---`/`+++` pair names
 * its two sides: none of them says anything about what changed in it.
 */
function contentLines(header: string[]): string[] {
  return header.filter(
    (line) =>
      !line.startsWith('diff --git ') && !line.startsWith('--- ') && !line.startsWith('+++ '),
  );
}

/**
 * The marker that stands where content was removed.
 *
 * It names the file, the number of lines that were taken out of it and the
 * budget they were measured against, so that both the model and a reader of
 * the diff can tell that content is missing rather than unchanged.
 */
export function elisionMarker(path: string, elidedLines: number, budget: number): string {
  return `… ${elidedLines} diff lines elided from ${path} (per-file budget: ${budget} lines) …`;
}

/**
 * Why a file is removed from the diff, or `undefined` when it survives.
 *
 * The path rules come first: a file that is both vendored and binary is
 * dropped as vendored, because that is the rule a reader can act on.
 */
function dropReasonFor(path: string, binary: boolean): DropReason | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const segments = path.split('/');

  if (LOCKFILE_NAMES.has(name)) return 'lockfile';
  if (segments.some((segment) => GENERATED_DIRECTORIES.has(segment))) return 'generated';
  if (segments.some((segment) => VENDORED_DIRECTORIES.has(segment))) return 'vendored';
  if (GENERATED_SUFFIXES.some((suffix) => name.includes(suffix))) return 'generated';
  if (binary) return 'binary';

  return undefined;
}

/**
 * Splits a unified diff into one section per changed file.
 *
 * A section starts at its `diff --git` line and holds the file's headers up
 * to its first hunk header, then the hunks themselves. Anything that comes
 * before the first file header is the header of a patch — it is not a file,
 * and it is dropped rather than guessed at.
 */
function parseSections(rawDiff: string): { preamble: string[]; sections: DiffSection[] } {
  const sections: DiffSection[] = [];
  const preamble: string[] = [];

  let current: DiffSection | undefined;
  let inBody = false;

  for (const line of splitLines(rawDiff)) {
    if (line.startsWith('diff --git ')) {
      if (current) sections.push(current);
      current = { path: '', header: [line], body: [], binary: false };
      inBody = false;
      continue;
    }

    if (current === undefined) {
      preamble.push(line);
      continue;
    }

    if (BINARY_MARKERS.some((marker) => marker.test(line))) current.binary = true;

    if (HUNK_HEADER.test(line)) inBody = true;

    if (inBody) current.body.push(line);
    else current.header.push(line);
  }

  if (current) sections.push(current);

  for (const section of sections) {
    readRename(section);
    section.path = resolvePath(section);
  }

  return { preamble, sections };
}

/**
 * The path of a file, taken from the first line that names it.
 *
 * The `---`/`+++` pair is the best source, because it tells the old file
 * from the new one. A rename names its paths on its own. The `diff --git`
 * line is the last resort: its two paths are ambiguous when a path holds a
 * space.
 */
function resolvePath(section: DiffSection): string {
  const marker = pathOfFileMarker(section.header);
  if (marker !== undefined && marker !== '') return marker;
  if (section.renameTo !== undefined && section.renameTo !== '') return section.renameTo;
  if (section.renameFrom !== undefined && section.renameFrom !== '') return section.renameFrom;

  const gitHeader = section.header[0];
  if (gitHeader === undefined) return '';
  return pathOfGitHeader(gitHeader);
}

/**
 * Why a path is removed from a diff, when the path alone says so.
 *
 * The rules are the ones {@link filterCleanDiff} applies: a lockfile, a
 * generated file and a vendored file carry no signal, whatever the diff
 * holds of them. A caller that holds a **list of paths** and not a diff —
 * the ranking of the changed files — uses this to leave out the same files
 * the filter would have left out.
 *
 * A binary file is not told apart here: only the diff says that a file
 * holds binary content, and a path never says it.
 *
 * @param path the path of the file
 * @returns the reason the file is removed, or `undefined` when it survives
 */
export function dropReasonForPath(path: string): DropReason | undefined {
  return dropReasonFor(path, false);
}

/**
 * The old and the new path of a rename, when the diff names them.
 *
 * A pure rename carries no `---`/`+++` pair and no hunk, so its paths are
 * only to be found here.
 */
function readRename(section: DiffSection): void {
  for (const line of section.header) {
    if (line.startsWith('rename from ')) {
      section.renameFrom = stripPathPrefix(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      section.renameTo = stripPathPrefix(line.slice('rename to '.length));
    }
  }
}

/**
 * Splits a diff into its lines.
 *
 * The newline that ends the diff is not a line of it: a trailing empty line
 * would otherwise be counted as content and would shift the truncation of
 * the last file by one.
 */
function splitLines(text: string): string[] {
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

/**
 * The hunks of a file's body.
 *
 * A hunk header opens a hunk, and the hunk runs until the next header. The
 * line that says a file ends without a newline belongs to its hunk, and is
 * not content: it says something about the file rather than changing it.
 */
function readHunks(body: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;

  for (const line of body) {
    if (HUNK_HEADER.test(line)) {
      current = { header: line, content: [] };
      hunks.push(current);
      continue;
    }
    if (current === undefined) continue;
    if (NO_NEWLINE.test(line)) continue;
    current.content.push(line);
  }

  return hunks;
}

/**
 * Keeps at most `budget` content lines of a file's hunks.
 *
 * A hunk is kept whole or not at all. A hunk whose content was cut would
 * carry a header that names a range the lines below it no longer cover, and
 * a range that lies is worse than no range: the header is dropped with the
 * content that was cut.
 */
function truncateHunks(
  hunks: Hunk[],
  budget: number,
): { lines: string[]; keptLines: number; elidedLines: number } {
  const lines: string[] = [];
  let keptLines = 0;
  let removed = 0;

  for (const hunk of hunks) {
    const room = budget - keptLines;
    if (hunk.content.length <= room) {
      lines.push(hunk.header, ...hunk.content);
      keptLines += hunk.content.length;
      continue;
    }

    // The hunk is cut: its header goes with the content that is lost.
    lines.push(...hunk.content.slice(0, room));
    keptLines += room;
    removed += 1 + (hunk.content.length - room);
  }

  return { lines, keptLines, elidedLines: removed };
}

/**
 * The path a file's `---`/`+++` pair names.
 *
 * The pair is preferred over the `diff --git` line because it tells which
 * side is the old file and which is the new one, and a deleted file has no
 * new path at all.
 */
function pathOfFileMarker(header: string[]): string | undefined {
  let oldPath: string | undefined;
  let newPath: string | undefined;

  for (const line of header) {
    if (line.startsWith('--- ') && oldPath === undefined) {
      oldPath = stripPathPrefix(line.slice(4));
    } else if (line.startsWith('+++ ') && newPath === undefined) {
      newPath = stripPathPrefix(line.slice(4));
    }
  }

  if (newPath !== undefined && newPath !== '') return newPath;
  if (oldPath !== undefined && oldPath !== '') return oldPath;

  return undefined;
}

/**
 * The path a `diff --git` line names, taken from its right-hand side.
 *
 * The line reads `diff --git a/old b/new`, and the two paths are the same
 * file except for a rename, so the right-hand side is the one that survives.
 *
 * Git does not quote a path that holds a space — it writes it as it is, and
 * the two paths of the line are then only told apart by the fact that they
 * are the same path twice. A path that holds a character outside ASCII is
 * quoted, with the bytes written as octal escapes.
 */
function pathOfGitHeader(line: string): string {
  const rest = line.slice('diff --git '.length);
  if (rest === '') return '';

  if (rest.startsWith('"')) {
    const first = readQuotedPath(rest);
    if (first === undefined) return '';
    const after = rest.slice(first.length).replace(/^\s+/, '');
    const second = readQuotedPath(after) ?? readBarePath(after);
    return stripPathPrefix(second ?? '');
  }

  const separator = findPathSeparator(rest);
  if (separator === undefined) return '';
  return stripPathPrefix(rest.slice(separator + 3));
}

/**
 * Where the two paths of a `diff --git` line meet.
 *
 * The two paths are the same file unless the change is a rename, and a path
 * that holds a space makes the meeting point ambiguous. The separator that
 * leaves the same path on both sides is therefore preferred; a rename, whose
 * two paths differ, falls back to the first separator.
 */
function findPathSeparator(rest: string): number | undefined {
  let index = rest.indexOf(' b/');
  while (index !== -1) {
    const left = rest.slice(0, index);
    const right = rest.slice(index + 3);
    if (left.startsWith('a/') && left.slice(2) === right) return index;
    index = rest.indexOf(' b/', index + 1);
  }

  const first = rest.indexOf(' b/');
  return first === -1 ? undefined : first;
}

/** A quoted path of a `diff --git` line, as it was written, with its quotes. */
function readQuotedPath(text: string): string | undefined {
  if (!text.startsWith('"')) return undefined;

  let index = 1;
  while (index < text.length) {
    const character = text[index];
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '"') return text.slice(0, index + 1);
    index += 1;
  }

  return undefined;
}

/** A path of a `diff --git` line that was not quoted. */
function readBarePath(text: string): string {
  const space = text.indexOf(' ');
  return space === -1 ? text : text.slice(0, space);
}

/**
 * Removes the `a/` or `b/` prefix git writes, and reads the escapes of a path
 * git quoted.
 *
 * Git quotes a path that holds a character outside ASCII and writes the
 * bytes of that path as octal escapes, so `"a/caf\303\251.txt"` names
 * `café.txt` and not the eight characters it is written with.
 */
function stripPathPrefix(raw: string): string {
  const path = decodeGitPath(raw.trim());
  if (path === '/dev/null') return '';
  if (path.startsWith('a/') || path.startsWith('b/')) return path.slice(2);
  return path;
}

/** The bytes of the escapes git writes inside a quoted path. */
const GIT_ESCAPES: Record<string, number> = {
  n: 10,
  t: 9,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * Reads the escapes of a quoted path and returns the path it names.
 *
 * A path that was not quoted is returned as it is. The bytes are gathered
 * first and decoded afterwards, because the escapes name bytes and not
 * characters.
 */
function decodeGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;

  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();

  let index = 0;
  while (index < inner.length) {
    const character = inner[index];
    if (character !== '\\') {
      for (const byte of encoder.encode(character)) bytes.push(byte);
      index += 1;
      continue;
    }

    const escape = inner[index + 1] ?? '';
    const octal = inner.slice(index + 1, index + 4);
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      index += 4;
      continue;
    }

    const code = GIT_ESCAPES[escape];
    if (code !== undefined) {
      bytes.push(code);
    } else {
      for (const byte of encoder.encode(escape)) bytes.push(byte);
    }
    index += 2;
  }

  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}
