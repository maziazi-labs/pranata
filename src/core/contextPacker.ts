/**
 * Packs a pull request's diff into a prompt that fits a fixed token budget.
 *
 * The packer is deterministic: the same diff, the same ranking and the same
 * budget always produce the same text, and no model is asked how long
 * anything is. Three tiers, from the most to the least faithful:
 *
 * - **Tier 1 — every file, weighted.** Every changed file stays in the text.
 *   The budget is shared out between them in proportion to how risky they
 *   are, so the file that most deserves a reader's attention is the last one
 *   to lose lines.
 * - **Tier 2 — the diffstat and the riskiest files.** The whole diffstat is
 *   kept, so every changed file is still accounted for, and the content of
 *   the riskiest files is kept. The rest is summarised by the diffstat.
 * - **Tier 3 — the fallback.** Not even the diffstat and the riskiest files
 *   fit. The packer keeps what it can and says plainly that the rest is
 *   missing, rather than pretending the text is the whole change.
 *
 * Two markers say where content is missing, and they say it where the
 * content would have been:
 *
 * - `[ELIDED: N lines]` — the file above it is shorter than it was,
 * - `[COMPACTED: N other files summarized in diffstat]` — those files are
 *   listed in the diffstat and their content is not here.
 *
 * Nothing here is a user-facing verdict, so nothing here blocks or passes
 * anything: the packer only decides what the model gets to read.
 */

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

/** The token budget of one model call, as the execution rules ask for. */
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
  /** The token budget to pack against. Defaults to {@link DEFAULT_TOKEN_BUDGET}. */
  budget?: number;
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
export function elidedMarker(lines: number): string {
  return `[ELIDED: ${lines} lines]`;
}

/**
 * The marker that stands where whole files were left out.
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
 * the ranking does not know is read still — it is weighted by its churn and
 * sorted with the rest, so the order never depends on how the input was
 * written.
 *
 * @param input the data the packer reads
 * @returns the files, in reading order
 */
function orderedEntries(input: ContextPackerInput): Entry[] {
  const files = new Map(input.files.map((file) => [file.path, file]));
  const ranked = new Map(input.ranked.map((file) => [file.path, file]));

  const entries: Entry[] = [];
  for (const file of files.values()) {
    const known = ranked.get(file.path);
    const score = known?.score ?? 0;
    const churn = known?.churn ?? contentChars(file.lines);
    const header = sectionHeader(file.path);
    entries.push({
      path: file.path,
      lines: file.lines,
      header,
      need: contentChars(file.lines),
      // The header, the line break under it, the longest elision marker the
      // file can need, and the line break under that.
      fixed: header.length + 1 + elidedMarker(file.lines.length).length + 1 + 1,
      // A file with no recorded risk signal is weighted by its churn, so the
      // allocation still follows the size of the change.
      weight: score > 0 ? score : churn,
    });
  }

  return entries.sort((left, right) => {
    if (right.weight !== left.weight) return right.weight - left.weight;
    if (right.need !== left.need) return right.need - left.need;
    return left.path.localeCompare(right.path);
  });
}

/**
 * Puts the diffstat in reading order.
 *
 * The files that carry the diff content come first, in risk order, so that
 * the diffstat reads in the same order as the diff above it. The files that
 * are only listed — the ones the diff filter removed — follow, by path.
 *
 * @param diffstat the diffstat of the pull request
 * @param entries the files, in reading order
 * @returns the diffstat, in reading order
 */
function orderedDiffstat(diffstat: DiffstatEntry[], entries: Entry[]): DiffstatEntry[] {
  const byPath = new Map(diffstat.map((entry) => [entry.path, entry]));
  const ordered: DiffstatEntry[] = [];
  for (const entry of entries) {
    const known = byPath.get(entry.path);
    if (known !== undefined) ordered.push(known);
  }
  const rest = diffstat
    .filter((entry) => !entries.some((known) => known.path === entry.path))
    .sort((left, right) => left.path.localeCompare(right.path));
  return [...ordered, ...rest];
}

/**
 * Shares a budget between files in proportion to their weight.
 *
 * The share is handed out in rounds: every file that can take its whole
 * content takes it, and the rest share what is left. A file that needs less
 * than its share gives the remainder back rather than wasting it.
 *
 * @param entries the files to share the budget between
 * @param budget how many characters to share
 * @returns how many characters each file may use
 */
function allocate(entries: Entry[], budget: number): Map<string, number> {
  const granted = new Map<string, number>();
  let remaining = budget;
  let active = entries.filter((entry) => entry.need > 0);

  while (active.length > 0) {
    const totalWeight = active.reduce((total, entry) => total + entry.weight, 0);

    if (totalWeight <= 0) {
      const share = Math.floor(remaining / active.length);
      for (const entry of active) {
        granted.set(entry.path, Math.min(entry.need, share));
      }
      return granted;
    }

    const next: Entry[] = [];
    let spent = 0;
    for (const entry of active) {
      const share = (remaining * entry.weight) / totalWeight;
      if (share >= entry.need) {
        granted.set(entry.path, entry.need);
        spent += entry.need;
      } else {
        next.push(entry);
      }
    }

    if (next.length === active.length) {
      for (const entry of next) {
        granted.set(entry.path, Math.floor((remaining * entry.weight) / totalWeight));
      }
      return granted;
    }

    remaining -= spent;
    active = next;
  }

  return granted;
}

/**
 * Keeps as many of a file's lines as its share of the budget allows.
 *
 * @param entry the file
 * @param allowance how many characters the file may use
 * @returns the lines that fit, and how many were left out
 */
function keepLines(entry: Entry, allowance: number): { kept: string[]; elided: number } {
  const kept: string[] = [];
  let used = 0;
  for (const line of entry.lines) {
    const cost = line.length + 1;
    if (used + cost > allowance) break;
    kept.push(line);
    used += cost;
  }
  return { kept, elided: entry.lines.length - kept.length };
}

/**
 * Packs a pull request's diff into a prompt that fits a fixed token budget.
 *
 * @param input the changed files, the diffstat, the ranking and the budget
 * @returns the packed text and what it does not hold
 */
export function packContext(input: ContextPackerInput): PackedContext {
  const budget = input.budget ?? DEFAULT_TOKEN_BUDGET;
  const charBudget = budget * CHAR_PER_TOKEN;
  const entries = orderedEntries(input);
  const diffstat = orderedDiffstat(input.diffstat, entries);

  if (entries.length === 0) {
    return {
      tier: 1,
      state: 'complete',
      text: '',
      tokens: 0,
      budget,
      includedFiles: [],
      compactedFiles: [],
      elidedFiles: [],
      note: null,
    };
  }

  const fixedCost = entries.reduce((total, entry) => total + entry.fixed, 0);

  if (fixedCost <= charBudget) {
    const tierOne = packTierOne(entries, budget, charBudget - fixedCost);
    if (tierOne !== null) return tierOne;
  }

  return packTierTwoOrThree(entries, diffstat, budget, charBudget);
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
  budget: number,
  contentBudget: number,
): PackedContext | null {
  const granted = allocate(entries, contentBudget);
  const sections: string[] = [];
  const elidedFiles: ElidedFile[] = [];
  const includedFiles: string[] = [];

  for (const entry of entries) {
    const allowance = granted.get(entry.path) ?? 0;
    const { kept, elided } = keepLines(entry, allowance);
    if (kept.length === 0 && entry.lines.length > 0) return null;
    includedFiles.push(entry.path);
    const body =
      elided > 0
        ? `${kept.join('\n')}\n${elidedMarker(elided)}`
        : kept.join('\n');
    sections.push(`${entry.header}\n${body}\n`);
    if (elided > 0) elidedFiles.push({ path: entry.path, elidedLines: elided });
  }

  const text = sections.join('');
  const state: PackerState = elidedFiles.length === 0 ? 'complete' : 'compacted';
  const note =
    elidedFiles.length === 0
      ? null
      : `${elidedFiles.length} of the changed files were shortened to fit the ${budget}-token budget; the riskiest files were kept longest.`;

  return {
    tier: 1,
    state,
    text,
    tokens: estimateTokens(text),
    budget,
    includedFiles,
    compactedFiles: [],
    elidedFiles,
    note,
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
  budget: number,
  charBudget: number,
): PackedContext {
  const diffstatLines = diffstat.map((entry) => diffstatLine(entry));
  const diffstatCost =
    DIFFSTAT_HEADER.length + 1 + diffstatLines.reduce((total, line) => total + line.length + 1, 0);

  const candidates = entries.slice(0, MAX_TIER_2_FILES);
  const candidateCost = candidates.reduce((total, entry) => total + entry.fixed, 0);
  const markerRoom = compactedMarker(diffstat.length).length + 1;

  if (diffstatCost + candidateCost + markerRoom <= charBudget) {
    const contentBudget = charBudget - diffstatCost - candidateCost - markerRoom;
    const granted = allocate(candidates, contentBudget);
    const keptFiles: { entry: Entry; kept: string[]; elided: number }[] = [];
    const elidedFiles: ElidedFile[] = [];

    for (const entry of candidates) {
      const allowance = granted.get(entry.path) ?? 0;
      const { kept, elided } = keepLines(entry, allowance);
      if (kept.length === 0) continue;
      keptFiles.push({ entry, kept, elided });
      if (elided > 0) elidedFiles.push({ path: entry.path, elidedLines: elided });
    }

    if (keptFiles.length > 0) {
      const compacted = diffstat.length - keptFiles.length;
      const sections = [`${DIFFSTAT_HEADER}\n`, ...diffstatLines.map((line) => `${line}\n`)];
      for (const kept of keptFiles) {
        const body =
          kept.elided > 0
            ? `${kept.kept.join('\n')}\n${elidedMarker(kept.elided)}`
            : kept.kept.join('\n');
        sections.push(`${kept.entry.header}\n${body}\n`);
      }
      if (compacted > 0) {
        const marker = fitMarker(compactedMarker(compacted), markerRoom);
        if (marker !== '') sections.push(`${marker}\n`);
      }
      const text = sections.join('');
      const note =
        compacted > 0
          ? `The diff of ${compacted} of the ${diffstat.length} changed files is not in the text; the diffstat lists every one of them.`
          : null;

      return {
        tier: 2,
        state: 'compacted',
        text,
        tokens: estimateTokens(text),
        budget,
        includedFiles: keptFiles.map((kept) => kept.entry.path),
        compactedFiles: diffstat
          .map((entry) => entry.path)
          .filter((path) => !keptFiles.some((kept) => kept.entry.path === path)),
        elidedFiles,
        note,
      };
    }
  }

  // Tier 3: the fallback. Keep as much of the diffstat as fits, in reading
  // order, and say plainly that the rest is missing. The marker here says
  // the files are not listed, because they are not: the diffstat in Tier 2
  // is what summarises them, and there is no room for it here.
  const unlistedRoom = unlistedFilesMarker(diffstat.length).length + 1;
  const keptLines: string[] = [];
  let used = unlistedRoom + DIFFSTAT_HEADER.length + 1;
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

  const sections = [`${DIFFSTAT_HEADER}\n`, ...keptLines.map((line) => `${line}\n`)];
  if (notListed > 0) {
    const marker = fitMarker(unlistedFilesMarker(notListed), unlistedRoom);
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
    compactedFiles: diffstat.map((entry) => entry.path),
    elidedFiles: [],
    note: `Only the ${keptLines.length} riskiest changed files fit in the ${budget}-token budget; the diff content of every changed file is missing.`,
  };
}
