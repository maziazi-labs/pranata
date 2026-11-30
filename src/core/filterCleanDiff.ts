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
 * the hash taken over its result is a stable cache key.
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

/** What a filtered diff is made of: the diff itself and what it left out. */
export interface FilteredDiff {
  /** The filtered unified diff, safe to hash and to send to the model. */
  diff: string;
  /** The paths of the changed files that survived, in the order of the diff. */
  files: string[];
  /** The paths that were removed, and why each one was removed. */
  dropped: DroppedFile[];
  /** The files whose diff was shortened, and by how much. */
  truncated: TruncatedFile[];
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

/** The two lines a git diff writes when a file holds binary content. */
const BINARY_MARKERS = [/^Binary files .* differ$/, /^GIT binary patch$/];

/** One file's part of a unified diff. */
interface DiffSection {
  path: string;
  header: string[];
  body: string[];
  binary: boolean;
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
  const dropped: DroppedFile[] = [];
  const truncated: TruncatedFile[] = [];

  for (const section of sections) {
    const reason = dropReasonFor(section.path, section.binary);
    if (reason !== undefined) {
      dropped.push({ path: section.path, reason });
      continue;
    }

    const result = truncateBody(section.body, budget);
    const lines = [...section.header, ...result.lines];
    if (result.elidedLines > 0) {
      lines.push(elisionMarker(result.elidedLines, budget));
      truncated.push({
        path: section.path,
        keptLines: result.keptLines,
        elidedLines: result.elidedLines,
      });
    }

    kept.push(lines.join('\n'));
    if (!files.includes(section.path)) files.push(section.path);
  }

  const head = kept.length === 0 ? [] : preamble;
  const body = [...head, ...kept].join('\n');

  return {
    diff: body === '' ? '' : `${body}\n`,
    files,
    dropped,
    truncated,
  };
}

/**
 * The marker that stands where content was removed.
 *
 * It names the file's budget and how many lines were taken out of it, so
 * that both the model and a reader of the diff can tell that content is
 * missing rather than unchanged.
 */
export function elisionMarker(elidedLines: number, budget: number): string {
  return `… ${elidedLines} diff lines elided (per-file budget: ${budget} lines) …`;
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
 * before the first file header is kept as it arrived: it is not a file, and
 * guessing at it would be worse than passing it on. It is kept only when a
 * file survives — a diff in which every file was dropped carries no change
 * set to describe.
 */
function parseSections(rawDiff: string): { preamble: string[]; sections: DiffSection[] } {
  const sections: DiffSection[] = [];
  const preamble: string[] = [];

  let current: DiffSection | undefined;
  let inBody = false;

  for (const line of splitLines(rawDiff)) {
    if (line.startsWith('diff --git ')) {
      if (current) sections.push(current);
      current = { path: pathOfGitHeader(line), header: [line], body: [], binary: false };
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
    if (section.path === '') continue;
    const marker = pathOfFileMarker(section.header);
    if (marker !== undefined) section.path = marker;
  }

  return { preamble, sections };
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
 * The path a `diff --git` line names, taken from its right-hand side.
 *
 * The line reads `diff --git a/old b/new`, and the two paths are the same
 * file except for a rename, so the right-hand side is the one that survives.
 * Git quotes a path that holds a space or a non-ASCII character, so the
 * right-hand side is read as a quoted path when it is one.
 */
function pathOfGitHeader(line: string): string {
  const rest = line.slice('diff --git '.length);
  const first = readGitPath(rest);
  if (first === undefined) return '';

  const second = readGitPath(rest.slice(first.length + 1));
  return stripPathPrefix(second ?? '');
}

/**
 * One path of a `diff --git` line, as it was written — quoted or bare.
 *
 * A bare path holds no space, because git quotes a path that does. A quoted
 * path ends at its closing quote, and a backslash inside it escapes the
 * character that follows.
 */
function readGitPath(text: string): string | undefined {
  if (!text.startsWith('"')) {
    const space = text.indexOf(' ');
    return space === -1 ? text : text.slice(0, space);
  }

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
 * Removes the `a/` or `b/` prefix git writes, and the quotes it writes
 * around a path that holds a space or a non-ASCII character.
 */
function stripPathPrefix(raw: string): string {
  let path = raw.trim();
  if (path === '/dev/null') return '';
  if (path.startsWith('"') && path.endsWith('"')) {
    path = path
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\t/g, '\t')
      .replace(/\\n/g, '\n')
      .replace(/\\\\/g, '\\');
  }
  if (path.startsWith('a/') || path.startsWith('b/')) path = path.slice(2);
  return path;
}

/**
 * Keeps at most `budget` content lines of a file's hunks.
 *
 * The hunk headers are kept while their content is kept: a header whose
 * content was removed describes a range that is no longer there, and would
 * only mislead.
 */
function truncateBody(
  body: string[],
  budget: number,
): { lines: string[]; keptLines: number; elidedLines: number } {
  const lines: string[] = [];
  let keptLines = 0;
  let index = 0;

  for (; index < body.length; index += 1) {
    const line = body[index];
    if (line === undefined) break;
    if (HUNK_HEADER.test(line)) {
      if (keptLines >= budget) break;
      lines.push(line);
      continue;
    }
    if (keptLines >= budget) break;
    lines.push(line);
    keptLines += 1;
  }

  return { lines, keptLines, elidedLines: body.length - index };
}
