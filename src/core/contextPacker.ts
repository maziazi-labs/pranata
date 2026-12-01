/**
 * Packs a pull request's diff into a prompt that fits a fixed token budget.
 *
 * The packer is deterministic: the same diff, the same ranking and the same
 * budget always produce the same text, and no model is asked how long
 * anything is. Three tiers, from the most to the least faithful:
 *
 * - **Tier 1 — every file, weighted.** Every changed file that carries diff
 *   content stays in the text. The budget is shared out between them in
 *   proportion to how risky they are, and where two files are both
 *   shortened, the one that ranks higher holds at least as many characters
 *   as the file below it in the text. Two cases are left as they are: a file that is
 *   whole keeps all of its content, and a file whose first line is longer
 *   than everything the file above it holds cannot be shortened without
 *   losing that line. A file that only the diffstat knows about has no
 *   content to keep, and the packer says so rather than letting it pass for
 *   a file that is in the text.
 * - **Tier 2 — the diffstat and the riskiest files.** The whole diffstat is
 *   kept, so every changed file is still accounted for, and the content of
 *   the riskiest files is kept. The rest is named by a marker.
 * - **Tier 3 — the fallback.** Not even the diffstat and the riskiest files
 *   fit. The packer keeps what it can and says plainly that the rest is
 *   missing, rather than pretending the text is the whole change.
 *
 * Three markers say where content went:
 *
 * - `[ELIDED: N lines]` — the file above it is shorter than it was,
 * - `[COMPACTED: N other files summarized in diffstat]` — those files are
 *   listed in the diffstat and their content is not here,
 * - `[COMPACTED: N other files not listed]` — those files are not even in
 *   the diffstat, so nothing in the text stands for them.
 *
 * A budget too small for even the count of a marker leaves `[COMPACTED]`
 * alone in the text: the marker says that something is missing without
 * claiming a number the budget cannot pay for.
 *
 * The budget is a hard ceiling: the packed text never exceeds it, at any
 * size, and when it cannot fit the text says what is missing rather than
 * dropping something quietly.
 *
 * Nothing here is a user-facing verdict, so nothing here blocks or passes
 * anything: the packer only decides what the model gets to read.
 */

import { comparePaths, normalizePath } from './pathOrder';
import type { DiffstatEntry, RankedFile } from './riskRank';

/**
 * How many characters one token is worth.
 *
 * The estimate is deliberately pessimistic: a token of code is usually
 * shorter than four characters, so counting one token per three characters
 * keeps the packed text inside the budget even when the model counts tokens
 * the denser way.
 */
export const CHAR_PER_TOKEN = 3;

/**
 * The token budget of one model call, as the execution rules ask for.
 *
 * The budget belongs to the whole request, not to the diff alone: the Jira
 * and Confluence text, the prompt around it and the tool schema all come out
 * of it. The model's own answer is capped separately, by the caller. The
 * caller shares the budget, and the packer is given what is left for the
 * diff.
 */
export const DEFAULT_TOKEN_BUDGET = 2000;

/** The most files whose content Tier 2 keeps. */
export const MAX_TIER_2_FILES = 5;

/** One changed file and the diff lines of it. */
export interface PackerFile {
  /** The path of the file, as the diffstat spells it. */
  path: string;
  /** The diff lines of the file, without the file header. */
  lines: string[];
}

/** The data the packer reads. */
export interface ContextPackerInput {
  /** The changed files and their diff lines. */
  files: PackerFile[];
  /** The diffstat of the pull request, every changed file in it. */
  diffstat: DiffstatEntry[];
  /** The risk ranking of the changed files. */
  ranked: RankedFile[];
  /**
   * How many tokens of the model call the diff may take.
   *
   * The budget of a call belongs to the whole call: the Jira and Confluence
   * text, the prompt around the diff and the answer come out of it too. The
   * caller therefore states what is left for the diff.
   */
  budget: number;
}

/** How faithful the packed text is. */
export type PackerState =
  /** Every changed file is in the text, in full. */
  | 'complete'
  /** The text holds a usable reading order, but some content is missing. */
  | 'compacted'
  /** Even the file list did not fit; the text says what is missing. */
  | 'degraded';

/** One file whose diff content was shortened. */
export interface ElidedFile {
  /** The path of the file. */
  path: string;
  /** How many of its diff lines are not in the text. */
  elidedLines: number;
}

/** What the packer produced. */
export interface PackedContext {
  /** Which tier the packer settled on. */
  tier: 1 | 2 | 3;
  /** How faithful the text is. */
  state: PackerState;
  /** The text to put in the prompt. */
  text: string;
  /** How many tokens the text is worth, as the packer counts them. */
  tokens: number;
  /** The token budget the text was packed against. */
  budget: number;
  /** The files whose diff content is in the text. */
  includedFiles: string[];
  /** The files whose diff content is not in the text. */
  compactedFiles: string[];
  /** The files whose diff content was shortened, and by how many lines. */
  elidedFiles: ElidedFile[];
  /** What is missing from the text, in plain words. */
  note: string | null;
}

/**
 * Estimates how many tokens a text is worth.
 *
 * @param text the text to measure
 * @returns the number of tokens
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / CHAR_PER_TOKEN);
}

/**
 * The marker that stands where a file's lines were removed.
 *
 * @param lines how many lines are missing
 * @returns the marker
 */
export function elidedLinesMarker(lines: number): string {
  return `[ELIDED: ${lines} lines]`;
}

/**
 * The marker that stands where whole files were left out but are listed in
 * the diffstat.
 *
 * @param files how many files are summarised in the diffstat instead
 * @returns the marker
 */
export function compactedMarker(files: number): string {
  return `[COMPACTED: ${files} other files summarized in diffstat]`;
}

/**
 * The marker that stands where the file list itself did not fit.
 *
 * It does not say the files are summarised in the diffstat, because in this
 * tier there is no diffstat to summarise them in. A marker that claims a
 * summary that is not there would be a lie the reader cannot check.
 *
 * @param files how many files are not listed at all
 * @returns the marker
 */
export function unlistedFilesMarker(files: number): string {
  return `[COMPACTED: ${files} other files not listed]`;
}

/** The shortest marker the packer falls back to when the budget is tiny. */
const SHORT_MARKER = '[COMPACTED]';

/** The header of the diffstat section. */
const DIFFSTAT_HEADER = '### Diffstat';

/** One file as the packer works with it. */
interface Entry {
  path: string;
  lines: string[];
  /** The header of the file's section, without the line break. */
  header: string;
  /** How many characters the file's content takes. */
  need: number;
  /**
   * How many characters the file's section takes before any content.
   *
   * The room for the elision marker is included, so the reservation is the
   * largest the section can be and the budget is never overrun.
   */
  fixed: number;
  /** The weight the budget is shared out by. */
  weight: number;
}

/**
 * How many characters a set of diff lines takes, one line each.
 *
 * @param lines the diff lines
 * @returns the number of characters
 */
function contentChars(lines: string[]): number {
  let total = 0;
  for (const line of lines) {
    total += line.length + 1;
  }
  return total;
}

/**
 * The header of a file's section.
 *
 * @param path the path of the file
 * @returns the header, without the line break
 */
function sectionHeader(path: string): string {
  return `### ${path}`;
}

/**
 * The line of the diffstat that stands for one file.
 *
 * @param entry the diffstat entry
 * @returns the line
 */
function diffstatLine(entry: DiffstatEntry): string {
  return `${entry.path} +${entry.linesAdded} -${entry.linesRemoved}`;
}

/**
 * Shortens a marker until it fits the room it has.
 *
 * @param marker the marker to place
 * @param room how many characters are left for it
 * @returns the marker, a shorter one, or nothing at all
 */
function fitMarker(marker: string, room: number): string {
  if (marker.length + 1 <= room) return marker;
  if (SHORT_MARKER.length + 1 <= room) return SHORT_MARKER;
  return '';
}

/**
 * Puts the changed files in the order the reader should meet them, and gives
 * each one the weight the budget is shared out by.
 *
 * The order is the risk order: the riskiest file comes first. The order is
 * worked out here rather than taken from the caller, so that a ranking
 * handed over in the wrong order still reads in the right one. A file that
 * the ranking does not know is read still — it is weighted by the size of
 * its change and sorted with the rest, so the order never depends on how
 * the input was written.
 *
 * A path that appears twice is one file, not two: its lines are joined, so
 * no content is lost and the file is counted once.
 *
 * @param input the data the packer reads
 * @returns the files, in reading order
 */
function orderedEntries(input: ContextPackerInput): Entry[] {
  const merged = new Map<string, string[]>();
  for (const file of input.files) {
    const known = merged.get(file.path);
    if (known === undefined) {
      merged.set(file.path, [...file.lines]);
    } else {
      known.push(...file.lines);
    }
  }

  const ranked = new Map(
    input.ranked.map((file) => [normalizePath(file.path), file] as const),
  );

  const entries: Entry[] = [];
  for (const [path, lines] of merged) {
    const known = ranked.get(normalizePath(path));
    const score = known?.score ?? 0;
    const churn = known?.churn ?? 0;
    const size = contentChars(lines);
    const header = sectionHeader(path);
    entries.push({
      path,
      lines,
      header,
      need: size,
      // The header, the line break under it, the longest elision marker the
      // file can need, and the line break under that. A file with no lines
      // has no marker to make room for.
      fixed:
        header.length +
        1 +
        (lines.length > 0 ? elidedLinesMarker(lines.length).length + 1 : 0) +
        1,
      // A file with no recorded risk signal is weighted by the size of its
      // change, so the allocation still follows the size of the change.
      weight: score > 0 ? score : Math.max(churn, size),
    });
  }

  // The ranking decides the reading order: the score first, then the churn,
  // then the path. The order is worked out here rather than taken from the
  // array the ranking came in, so a ranking handed over in the wrong order
  // still reads in the right one. A file the ranking does not know is read
  // with the files that carry no score, by the size of its change.
  return entries.sort((left, right) => {
    const leftRanked = ranked.get(normalizePath(left.path));
    const rightRanked = ranked.get(normalizePath(right.path));

    const leftScore = leftRanked?.score ?? 0;
    const rightScore = rightRanked?.score ?? 0;
    if (leftScore !== rightScore) return rightScore - leftScore;

    const leftChurn = leftRanked?.churn ?? left.need;
    const rightChurn = rightRanked?.churn ?? right.need;
    if (leftChurn !== rightChurn) return rightChurn - leftChurn;

    return comparePaths(left.path, right.path);
  });
}

/**
 * Puts the diffstat in reading order, one row per file.
 *
 * The files that carry the diff content come first, in risk order, so that
 * the diffstat reads in the same order as the diff above it. The files that
 * are only listed — the ones the diff filter removed — follow, by path. A
 * path that appears twice in the diffstat is one file, and its rows are
 * added together.
 *
 * @param diffstat the diffstat of the pull request
 * @param entries the files, in reading order
 * @returns the diffstat, in reading order
 */
function orderedDiffstat(diffstat: DiffstatEntry[], entries: Entry[]): DiffstatEntry[] {
  const merged = new Map<string, DiffstatEntry>();
  for (const entry of diffstat) {
    const key = normalizePath(entry.path);
    const known = merged.get(key);
    if (known === undefined) {
      merged.set(key, { ...entry });
    } else {
      known.linesAdded += entry.linesAdded;
      known.linesRemoved += entry.linesRemoved;
    }
  }

  const ordered: DiffstatEntry[] = [];
  for (const entry of entries) {
    const known = merged.get(normalizePath(entry.path));
    if (known !== undefined) ordered.push(known);
  }
  const rest = [...merged.values()]
    .filter((entry) => !entries.some((known) => normalizePath(known.path) === normalizePath(entry.path)))
    .sort((left, right) => comparePaths(left.path, right.path));
  return [...ordered, ...rest];
}

/**
 * Keeps as many of a file's lines as its share of the budget allows.
 *
 * The lines kept are the first ones: a diff is read in order, and a reader
 * who sees the middle of a hunk without the beginning cannot tell what it
 * is looking at.
 *
 * @param entry the file
 * @param allowance how many characters the file may use
 * @returns the lines that fit, how many were left out, and how many
 *   characters they take
 */
function fitLines(
  entry: Entry,
  allowance: number,
): { kept: string[]; elided: number; chars: number } {
  const kept: string[] = [];
  let used = 0;
  for (const line of entry.lines) {
    const cost = line.length + 1;
    if (used + cost > allowance) break;
    kept.push(line);
    used += cost;
  }
  return { kept, elided: entry.lines.length - kept.length, chars: used };
}

/**
 * Adds the lines of a file that a pool of characters that is left can pay
 * for.
 *
 * A line is not split: the pool either pays for the whole line or the line
 * stays out. The lines added are the ones that follow the lines the file
 * already holds, so the diff is still read in order.
 *
 * @param entry the file
 * @param allowance how many characters the file may use now
 * @param room how many characters are left in the pool
 * @returns the allowance the file may use, and how many characters its
 *   lines take
 */
function extendLines(
  entry: Entry,
  allowance: number,
  room: number,
): { allowance: number; chars: number } {
  const base = fitLines(entry, allowance);
  let granted = allowance;
  let chars = base.chars;
  let left = room;
  let index = base.kept.length;

  while (index < entry.lines.length) {
    const line = entry.lines[index];
    if (line === undefined) break;
    const cost = line.length + 1;
    if (cost > left) break;
    left -= cost;
    chars += cost;
    granted += cost;
    index += 1;
  }

  return { allowance: granted, chars };
}

/**
 * Shares a budget between the files in proportion to how risky they are.
 *
 * Three passes:
 *
 * 1. **The share.** The files are served in risk order, and each one takes
 *    the share of what is left that its risk gives it. What a file does not
 *    use stays in the pool for the files after it, so the budget is not left
 *    half empty while files are still being cut short.
 * 2. **The remainder.** What the pool still holds at the end goes to the
 *    files that were cut short, in the order they are read. The pool is
 *    given to the riskiest file first, so the budget is used up and the
 *    order between the files still holds.
 * 3. **The correction.** No file holds more than a file that ranks above
 *    it. When a risky file is cut short while a file below it is kept
 *    whole, the content moves up, to the file the reader should look at
 *    first.
 *
 * @param entries the files, in reading order
 * @param budget how many characters to share
 * @returns how many characters each file may use
 */
function allocate(entries: Entry[], budget: number): Map<string, number> {
  const granted = new Map<string, number>();
  let remaining = budget;
  // A file without a line of content takes none of the content budget, so it
  // does not take a share of it either.
  let remainingWeight = entries.reduce(
    (total, entry) => (entry.need > 0 ? total + entry.weight : total),
    0,
  );

  for (const entry of entries) {
    const share =
      remainingWeight > 0 ? (remaining * entry.weight) / remainingWeight : remaining;
    const allowance = Math.min(entry.need, share, remaining);
    granted.set(entry.path, allowance);
    remaining -= fitLines(entry, allowance).chars;
    if (entry.need > 0) remainingWeight -= entry.weight;
  }

  // What the pool still holds goes to the files that were cut short, the
  // riskiest first. A file that is whole has nothing to do with it.
  for (const entry of entries) {
    if (remaining <= 0) break;
    if (entry.need <= 0) continue;
    const allowance = granted.get(entry.path) ?? 0;
    const current = fitLines(entry, allowance);
    if (current.chars >= entry.need) continue;
    const extended = extendLines(entry, allowance, remaining);
    if (extended.chars === current.chars) continue;
    granted.set(entry.path, extended.allowance);
    remaining -= extended.chars - current.chars;
  }

  correctOrder(entries, granted, budget);
  return granted;
}

/**
 * Moves content up the risk order until no file holds more than the file
 * above it.
 *
 * A risky file whose lines are long can end up with less in the prompt than
 * a trivial file whose lines are short. That is the wrong way round: the
 * file the reader should look at first must not be the one that is cut
 * short.
 *
 * The content only moves to a file that was cut short itself. A file that
 * is whole keeps what it has: there is nothing it could do with the
 * characters, and taking them from the file below would only lose them.
 *
 * @param entries the files, in reading order
 * @param granted how many characters each file may use, changed in place
 * @param budget how many characters the whole text may use
 */
function correctOrder(
  entries: Entry[],
  granted: Map<string, number>,
  budget: number,
): void {
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;

    for (let index = 1; index < entries.length; index += 1) {
      const above = entries[index - 1];
      const below = entries[index];
      if (above === undefined || below === undefined) continue;

      const aboveAllowance = granted.get(above.path) ?? 0;
      const aboveChars = fitLines(above, aboveAllowance).chars;
      const belowChars = fitLines(below, granted.get(below.path) ?? 0).chars;

      // The file above is whole, so it cannot take any more.
      if (aboveChars >= above.need) continue;
      // The file below holds no more than the file above: the order holds.
      if (belowChars <= aboveChars) continue;

      // The file below gives up what it holds above the file above it.
      const belowAllowance = granted.get(below.path) ?? 0;
      granted.set(below.path, Math.min(belowAllowance, aboveChars));
      const freed = belowChars - fitLines(below, granted.get(below.path) ?? 0).chars;

      // What it gave up goes to the file above, which wanted it more.
      granted.set(above.path, aboveAllowance + freed);
      changed = true;
    }

    if (!changed) break;
  }

  repairOrder(entries, granted);
  shrinkToBudget(entries, granted, budget);
}

/**
 * Repairs the risk order where the correction could not.
 *
 * The correction moves content up, and a move can undo the move before it:
 * a file that takes characters from the file below it may end up holding
 * more than the file above it. Where that happens, the file below gives up
 * what it holds above the file above it, and the characters are not given
 * back — the order is worth more than the room.
 *
 * A file whose first line is longer than the file above holds keeps that
 * line: a file with no line at all is a file the text does not cover, and
 * that is Tier 2's job, not Tier 1's.
 *
 * @param entries the files, in reading order
 * @param granted how many characters each file may use, changed in place
 */
function repairOrder(entries: Entry[], granted: Map<string, number>): void {
  // A cap can leave the file below the capped one too long, so the repair
  // moves down the files one step per pass. A chain of files therefore needs
  // as many passes as there are files before it settles.
  for (let pass = 0; pass <= entries.length; pass += 1) {
    let changed = false;

    for (let index = 1; index < entries.length; index += 1) {
      const above = entries[index - 1];
      const below = entries[index];
      if (above === undefined || below === undefined) continue;

      const aboveChars = fitLines(above, granted.get(above.path) ?? 0).chars;
      const belowChars = fitLines(below, granted.get(below.path) ?? 0).chars;

      // The file above is whole, so it cannot take any more.
      if (aboveChars >= above.need) continue;
      // The file below holds no more than the file above: the order holds.
      if (belowChars <= aboveChars) continue;

      // The file below gives up what it holds above the file above it, but
      // it keeps its first line: a file with no line at all is a file the
      // text does not cover, and that is Tier 2's job, not Tier 1's.
      const firstLine = below.lines[0];
      const floor = firstLine === undefined ? 0 : firstLine.length + 1;
      if (aboveChars < floor) continue;

      granted.set(below.path, aboveChars);
      changed = true;
    }

    if (!changed) break;
  }
}

/**
 * Takes characters back from the files that rank lowest until the text fits
 * the budget again.
 *
 * The correction can hand a file more characters than the pool had left.
 * The characters come back from the bottom of the ranking, which keeps the
 * order between the files intact.
 *
 * @param entries the files, in reading order
 * @param granted how many characters each file may use, changed in place
 * @param budget how many characters the whole text may use
 */
function shrinkToBudget(
  entries: Entry[],
  granted: Map<string, number>,
  budget: number,
): void {
  let total = 0;
  for (const entry of entries) {
    total += fitLines(entry, granted.get(entry.path) ?? 0).chars;
  }

  for (let index = entries.length - 1; index >= 0 && total > budget; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const used = fitLines(entry, granted.get(entry.path) ?? 0).chars;
    if (used === 0) continue;
    const target = Math.max(0, used - (total - budget));
    granted.set(entry.path, target);
    total = 0;
    for (const known of entries) {
      total += fitLines(known, granted.get(known.path) ?? 0).chars;
    }
  }
}

/**
 * The files a pull request changed.
 *
 * The changed files are the diffstat and the files that carry diff content.
 * A file that only the diffstat knows about changed too, and its diff is
 * not in the text, so it counts as changed — otherwise a caller that trusts
 * `state` would be told that the whole change is in the prompt when it is
 * not.
 *
 * @param entries the files with content, in reading order
 * @param diffstat the diffstat of the pull request
 * @returns the paths of the changed files
 */
function changedFiles(entries: Entry[], diffstat: DiffstatEntry[]): string[] {
  const withContent = new Set(entries.map((entry) => normalizePath(entry.path)));
  const changed: string[] = entries.map((entry) => entry.path);
  const listed = new Set<string>();

  for (const entry of diffstat) {
    const key = normalizePath(entry.path);
    if (withContent.has(key) || listed.has(key)) continue;
    listed.add(key);
    changed.push(entry.path);
  }

  return changed;
}

/**
 * Packs a pull request's diff into a prompt that fits a fixed token budget.
 *
 * @param input the changed files, the diffstat, the ranking and the budget
 * @returns the packed text and what it does not hold
 */
export function packContext(input: ContextPackerInput): PackedContext {
  const asked = input.budget;
  const budget = Number.isFinite(asked)
    ? Math.max(0, Math.floor(asked))
    : DEFAULT_TOKEN_BUDGET;
  const charBudget = budget * CHAR_PER_TOKEN;
  const entries = orderedEntries(input);
  const diffstat = orderedDiffstat(input.diffstat, entries);
  const changed = changedFiles(entries, diffstat);

  if (entries.length === 0) {
    return {
      tier: 1,
      state: changed.length === 0 ? 'complete' : 'compacted',
      text: '',
      tokens: 0,
      budget,
      includedFiles: [],
      compactedFiles: changed,
      elidedFiles: [],
      note:
        changed.length === 0
          ? null
          : `The diff of ${changed.length} changed files is not in the text; the diffstat lists them.`,
    };
  }

  const fixedCost = entries.reduce((total, entry) => total + entry.fixed, 0);

  if (fixedCost <= charBudget) {
    const tierOne = packTierOne(entries, changed, budget, charBudget - fixedCost);
    if (tierOne !== null) return tierOne;
  }

  return packTierTwoOrThree(entries, diffstat, changed, budget, charBudget);
}

/**
 * Tier 1: every file stays in the text, and the budget is shared out by risk.
 *
 * The tier holds only while every file can keep at least one line of its
 * diff. A file that gets nothing at all is a file the text does not cover,
 * and a text that does not cover every file is Tier 2's job, not Tier 1's.
 *
 * @param entries the files, in reading order
 * @param budget the token budget
 * @param contentBudget how many characters the file content may use
 * @returns the packed text, or `null` when Tier 1 cannot cover every file
 */
function packTierOne(
  entries: Entry[],
  changed: string[],
  budget: number,
  contentBudget: number,
): PackedContext | null {
  const granted = allocate(entries, contentBudget);
  const sections: string[] = [];
  const elidedFiles: ElidedFile[] = [];
  const includedFiles: string[] = [];

  for (const entry of entries) {
    const { kept, elided } = fitLines(entry, granted.get(entry.path) ?? 0);
    if (kept.length === 0 && entry.lines.length > 0) return null;
    includedFiles.push(entry.path);
    const body =
      elided > 0 ? `${kept.join('\n')}\n${elidedLinesMarker(elided)}` : kept.join('\n');
    sections.push(`${entry.header}\n${body}\n`);
    if (elided > 0) elidedFiles.push({ path: entry.path, elidedLines: elided });
  }

  const text = sections.join('');
  const withContent = new Set(includedFiles.map((path) => normalizePath(path)));
  const compacted = changed.filter((path) => !withContent.has(normalizePath(path)));
  const parts: string[] = [];
  if (elidedFiles.length > 0) {
    parts.push(
      `${elidedFiles.length} of the changed files ${elidedFiles.length === 1 ? 'was' : 'were'} shortened to fit the ${budget}-token budget.`,
    );
  }
  if (compacted.length > 0) {
    parts.push(
      `The diff of ${compacted.length} changed files is not in the text; the diffstat lists them.`,
    );
  }
  const state: PackerState = parts.length === 0 ? 'complete' : 'compacted';

  return {
    tier: 1,
    state,
    text,
    tokens: estimateTokens(text),
    budget,
    includedFiles,
    compactedFiles: compacted,
    elidedFiles,
    note: parts.length === 0 ? null : parts.join(' '),
  };
}

/**
 * Tier 2 and Tier 3: the diffstat carries the file list, and the riskiest
 * files carry the content.
 *
 * @param entries the files, in reading order
 * @param diffstat the diffstat of the pull request
 * @param budget the token budget
 * @param charBudget how many characters the text may use
 * @returns the packed text and what it does not hold
 */
function packTierTwoOrThree(
  entries: Entry[],
  diffstat: DiffstatEntry[],
  changed: string[],
  budget: number,
  charBudget: number,
): PackedContext {
  const diffstatLines = diffstat.map((entry) => diffstatLine(entry));
  const diffstatCost =
    DIFFSTAT_HEADER.length +
    1 +
    diffstatLines.reduce((total, line) => total + line.length + 1, 0);

  const candidates = entries.slice(0, MAX_TIER_2_FILES);
  const candidateCost = candidates.reduce((total, entry) => total + entry.fixed, 0);
  // The room for both markers, so the text that leaves the file still fits.
  const markerRoom =
    compactedMarker(entries.length).length + unlistedFilesMarker(entries.length).length + 2;

  if (diffstatCost + candidateCost + markerRoom <= charBudget) {
    const contentBudget = charBudget - diffstatCost - candidateCost - markerRoom;
    const granted = allocate(candidates, contentBudget);
    const keptFiles: { entry: Entry; kept: string[]; elided: number }[] = [];
    const elidedFiles: ElidedFile[] = [];

    for (const entry of candidates) {
      const { kept, elided } = fitLines(entry, granted.get(entry.path) ?? 0);
      if (kept.length === 0) continue;
      keptFiles.push({ entry, kept, elided });
      if (elided > 0) elidedFiles.push({ path: entry.path, elidedLines: elided });
    }

    if (keptFiles.length > 0) {
      const keptPaths = new Set(
        keptFiles.map((kept) => normalizePath(kept.entry.path)),
      );
      const dropped = changed.filter((path) => !keptPaths.has(normalizePath(path)));
      const listed = new Set(diffstat.map((entry) => normalizePath(entry.path)));
      const summarised = dropped.filter((path) => listed.has(normalizePath(path)));
      const unlisted = dropped.filter((path) => !listed.has(normalizePath(path)));

      const sections = [`${DIFFSTAT_HEADER}\n`, ...diffstatLines.map((line) => `${line}\n`)];
      for (const kept of keptFiles) {
        const body =
          kept.elided > 0
            ? `${kept.kept.join('\n')}\n${elidedLinesMarker(kept.elided)}`
            : kept.kept.join('\n');
        sections.push(`${kept.entry.header}\n${body}\n`);
      }
      if (summarised.length > 0) {
        const marker = fitMarker(compactedMarker(summarised.length), markerRoom);
        if (marker !== '') sections.push(`${marker}\n`);
      }
      if (unlisted.length > 0) {
        const marker = fitMarker(unlistedFilesMarker(unlisted.length), markerRoom);
        if (marker !== '') sections.push(`${marker}\n`);
      }

      const text = sections.join('');
      const note =
        dropped.length === 0
          ? null
          : `The diff of ${dropped.length} of the ${changed.length} changed files is not in the text; ${summarised.length} of them are listed in the diffstat and ${unlisted.length} are not listed at all.`;

      return {
        tier: 2,
        state: 'compacted',
        text,
        tokens: estimateTokens(text),
        budget,
        includedFiles: keptFiles.map((kept) => kept.entry.path),
        compactedFiles: dropped,
        elidedFiles,
        note,
      };
    }
  }

  // Tier 3: the fallback. Keep as much of the diffstat as fits, in reading
  // order, and say plainly that the rest is missing. The marker here says
  // the files are not listed, because they are not: the diffstat in Tier 2
  // is what summarises them, and there is no room for it here.
  const markerMax = unlistedFilesMarker(diffstat.length);
  const tierThreeMarkerRoom = Math.min(markerMax.length + 1, charBudget);
  const headerCost = DIFFSTAT_HEADER.length + 1;
  const headerFits = headerCost <= charBudget - tierThreeMarkerRoom;

  const keptLines: string[] = [];
  let used = tierThreeMarkerRoom + (headerFits ? headerCost : 0);
  let notListed = 0;

  for (const line of diffstatLines) {
    const cost = line.length + 1;
    if (used + cost > charBudget) {
      notListed += 1;
      continue;
    }
    keptLines.push(line);
    used += cost;
  }

  const sections: string[] = [];
  if (headerFits) sections.push(`${DIFFSTAT_HEADER}\n`);
  for (const line of keptLines) sections.push(`${line}\n`);
  if (notListed > 0) {
    const marker = fitMarker(unlistedFilesMarker(notListed), tierThreeMarkerRoom);
    if (marker !== '') sections.push(`${marker}\n`);
  }
  const text = sections.join('');

  return {
    tier: 3,
    state: 'degraded',
    text,
    tokens: estimateTokens(text),
    budget,
    includedFiles: [],
    compactedFiles: changed,
    elidedFiles: [],
    note: `The ${budget}-token budget does not fit the ${changed.length} changed files: ${keptLines.length} of them are listed by name and ${notListed} are not listed at all. The diff content of every changed file is missing.`,
  };
}
