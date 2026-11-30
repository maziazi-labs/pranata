/**
 * Ranks the changed files of a pull request by how much risk they carry.
 *
 * The ranking is deterministic. The same diffstat, the same bug history and
 * the same clock always produce the same order, and nothing here calls a
 * model, a database or the network: the diffstat and the bug history arrive
 * as plain data, and the module decides.
 *
 * The score of a file is the product of three factors:
 *
 * - **churn** — how many lines the change touches,
 * - **past bugs** — how often the file has been blamed before, weighted by
 *   how long ago that happened, and
 * - **criterion dependency** — how many acceptance criteria name it.
 *
 * A file that has never been blamed and that no criterion names is not a
 * file without risk: it is a file with no *recorded* risk. Its score is
 * therefore its churn, not zero, and the history of the other files only
 * multiplies that up. The two history factors carry a floor of one so that a
 * repository without bug history still ranks its biggest change first.
 *
 * The data comes from outside the app, so the edges are checked rather than
 * trusted: a churn that is negative or not a number is a churn of zero, a
 * bug count that is negative is a count of zero, and a clock that cannot be
 * read is reported as unknown instead of being read as "no bug history". A
 * bug record that cannot be aged — no date, an unreadable clock, a date in
 * the future — carries the weight of an old record, never the weight of a
 * fresh one.
 */

import { comparePaths, normalizePath } from './pathOrder';
import type { ChangedFile } from './types';

/**
 * One line of the diffstat: a changed file and how much of it changed.
 *
 * It is the domain's {@link ChangedFile}, under the name the diffstat gives
 * it. The ranking reads the churn of a file and nothing else, but the shape
 * is the one shape the app has for a changed file: the path is the file's
 * new path — or its old path when the file was removed — and the status
 * says what happened to it. Keeping the status means the row still says
 * when the old path applies, and it keeps a single definition of a changed
 * file in the app.
 */
export type DiffstatEntry = ChangedFile;

/** How many days a past bug keeps its full weight. */
export const RECENT_BUG_DAYS = 30;

/** How many days a past bug keeps half its weight. */
export const AGED_BUG_DAYS = 90;

/** How long ago the last bug in a file happened. */
export type DecayBand =
  /** The bug happened less than {@link RECENT_BUG_DAYS} ago. */
  | 'recent'
  /** The bug happened between {@link RECENT_BUG_DAYS} and {@link AGED_BUG_DAYS} days ago. */
  | 'aged'
  /** The bug happened more than {@link AGED_BUG_DAYS} days ago. */
  | 'old'
  /** The file was blamed, but the record does not say when. */
  | 'undated'
  /** The clock could not be read, so no age could be worked out. */
  | 'unknown'
  /** The record says the bug happened in the future, which cannot be right. */
  | 'future';

/** The weight each decay band carries. */
export interface DecayWeights {
  /** A bug from less than {@link RECENT_BUG_DAYS} ago. */
  recent: number;
  /** A bug from {@link RECENT_BUG_DAYS} to {@link AGED_BUG_DAYS} days ago. */
  aged: number;
  /** A bug from more than {@link AGED_BUG_DAYS} days ago. */
  old: number;
  /**
   * A bug the history blames on the file without saying when.
   *
   * A record that cannot be aged is never weighed as a fresh one: the weight
   * it carries is the weight of an old record, and the band says that the
   * date is missing.
   */
  undated: number;
  /**
   * A bug whose age could not be worked out because the clock could not be
   * read.
   */
  unknown: number;
  /**
   * A bug the history dates in the future, which cannot be right.
   */
  future: number;
}

/**
 * The weights the plan asks for: a recent bug counts fully, a bug of the
 * last quarter counts half, and an older bug counts a fifth.
 *
 * A record that cannot be aged — no date, an unreadable clock, a date in the
 * future — carries a fifth, the weight of an old record. The evidence for
 * such a record is weaker than for a dated one, and the ranking never
 * presents it as the strongest signal it has.
 */
export const DEFAULT_DECAY_WEIGHTS: DecayWeights = {
  recent: 1,
  aged: 0.5,
  old: 0.2,
  undated: 0.2,
  unknown: 0.2,
  future: 0.2,
};

/** What the bug history says about one file. */
export interface BugHistoryEntry {
  /** The path of the file, as the bug history spells it. */
  path: string;
  /** How many bugs were blamed on the file. */
  bugCount: number;
  /**
   * When the last of those bugs happened, as an ISO 8601 instant.
   *
   * `null` means the history is not dated. The weight then stays at the
   * weight of an old record — the evidence of a record without a date is
   * weaker than the evidence of a dated one — and the band says `undated`, so
   * the caller can see that the date is missing rather than that there is no
   * history.
   */
  lastBugAt: string | null;
}

/** The data the ranking reads. */
export interface RiskRankInput {
  /** The changed files and their churn. */
  diffstat: DiffstatEntry[];
  /** What the bug history says about the files. */
  bugHistory: BugHistoryEntry[];
  /** The instant the ranking is made at, as an ISO 8601 string. */
  now: string;
}

/** The knobs the ranking is given. */
export interface RiskRankOptions {
  /**
   * The acceptance criteria of the work item, one criterion per entry.
   *
   * A criterion that names a file makes that file relevant: the change is
   * load-bearing for the requirement, not incidental. The criteria come from
   * outside the app, so an entry that is not text is ignored rather than
   * read.
   */
  criteria?: readonly unknown[] | undefined;
  /** The decay weights to use. The ones not given keep their default. */
  weights?: Partial<DecayWeights> | undefined;
}

/** One file in the ranking. */
export interface RankedFile {
  /**
   * The path of the file — its new path, or its old path when the file was
   * removed.
   */
  path: string;
  /** The risk score of the file. */
  score: number;
  /** How many lines the change touches. */
  churn: number;
  /** How many bugs were blamed on the file. */
  pastBugCount: number;
  /** How many acceptance criteria name the file. */
  criterionHits: number;
  /** The weight the bug history carries. */
  decay: number;
  /** How long ago the last bug happened. `null` when there is no history. */
  decayBand: DecayBand | null;
}

/** What the decay of one file came out as. */
export interface Decay {
  /** The weight the bug history carries. */
  weight: number;
  /** Which band the weight comes from. */
  band: DecayBand | null;
  /** How many days ago the last bug happened. `null` when it is not dated. */
  days: number | null;
}

/**
 * Reads the instant out of an ISO 8601 string.
 *
 * A timestamp that cannot be read is not a timestamp, and a file whose
 * history is not dated is not a file with no history: it is a file whose
 * history carries no weight, which the caller can see.
 *
 * @param value the timestamp to read
 * @returns the milliseconds since the epoch, or `undefined` when the value
 *   is absent or unreadable
 */
function parseInstant(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined || value.trim() === '') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * The weights to use, with the ones that were not given kept at their
 * default.
 *
 * @param weights the weights that were given
 * @returns the full set of weights
 */
function mergedWeights(weights?: Partial<DecayWeights>): DecayWeights {
  return {
    recent: weights?.recent ?? DEFAULT_DECAY_WEIGHTS.recent,
    aged: weights?.aged ?? DEFAULT_DECAY_WEIGHTS.aged,
    old: weights?.old ?? DEFAULT_DECAY_WEIGHTS.old,
    undated: weights?.undated ?? DEFAULT_DECAY_WEIGHTS.undated,
    unknown: weights?.unknown ?? DEFAULT_DECAY_WEIGHTS.unknown,
    future: weights?.future ?? DEFAULT_DECAY_WEIGHTS.future,
  };
}

/**
 * The weight a past bug carries, by how long ago it happened.
 *
 * A history that is not dated, a clock that cannot be read and a date in the
 * future all carry the weight of an old record: the evidence is weaker than
 * the evidence of a dated bug, and a missing date is never read as a fresh
 * one. Each of the three gets a band of its own, so that a caller can tell
 * "no date" from "no history" from "a broken clock".
 *
 * @param lastBugAt when the last bug happened, as an ISO 8601 string
 * @param now the instant to measure from, as an ISO 8601 string
 * @param weights the decay weights to use
 * @returns the weight, the band it comes from and the age in days
 */
export function decayOf(
  lastBugAt: string | null | undefined,
  now: string,
  weights?: Partial<DecayWeights>,
): Decay {
  const band = mergedWeights(weights);
  const reference = parseInstant(now);

  if (reference === undefined) {
    return { weight: band.unknown, band: 'unknown', days: null };
  }

  const bugAt = parseInstant(lastBugAt);
  if (bugAt === undefined) {
    return { weight: band.undated, band: 'undated', days: null };
  }

  const days = Math.floor((reference - bugAt) / 86_400_000);
  if (days < 0) {
    return { weight: band.future, band: 'future', days };
  }
  if (days < RECENT_BUG_DAYS) {
    return { weight: band.recent, band: 'recent', days };
  }
  if (days <= AGED_BUG_DAYS) {
    return { weight: band.aged, band: 'aged', days };
  }
  return { weight: band.old, band: 'old', days };
}

/**
 * Whether an acceptance criterion names a file.
 *
 * The match is on the whole path or on the file name with its extension, and
 * it must stand on a word boundary: a criterion that names `src/summary.js`
 * says something about that file, but a criterion that mentions `summary`
 * in passing says nothing about it. The extension is part of the name, so
 * `invoice.ts` is named and `invoice.tsx` and `invoice.ts.bak` are not.
 *
 * The file name alone is only a name when the criterion does not spell out a
 * path that ends in it. A criterion that says `src/legacy/invoice.ts` names
 * that file and not the `invoice.ts` of another directory, so the bare name
 * is not used while such a path is in the criterion.
 *
 * @param path the path of the changed file
 * @param criteria the acceptance criteria of the work item
 * @returns how many criteria name the file
 */
function countCriterionHits(path: string, criteria: readonly unknown[]): number {
  if (criteria.length === 0) return 0;

  const name = path.slice(path.lastIndexOf('/') + 1);

  let hits = 0;
  for (const criterion of criteria) {
    if (typeof criterion !== 'string') continue;
    const text = criterion.toLowerCase();
    const named =
      mentions(text, path.toLowerCase()) ||
      (name !== '' &&
        !namesAPathThatEndsIn(text, name.toLowerCase()) &&
        mentions(text, name.toLowerCase()));
    if (named) hits += 1;
  }
  return hits;
}

/**
 * Whether a text spells out a path that ends in a name.
 *
 * `src/legacy/invoice.ts` spells out a path that ends in `invoice.ts`, and
 * the text then says which `invoice.ts` it means.
 *
 * @param text the text to read
 * @param name the name to look for, in lower case
 * @returns whether the text spells out a path that ends in the name
 */
function namesAPathThatEndsIn(text: string, name: string): boolean {
  if (name === '') return false;
  let from = text.indexOf(name);
  while (from !== -1) {
    const before = from > 0 ? text[from - 1] : '';
    if (before === '/' && standsOnBoundary(text, from, from + name.length)) return true;
    from = text.indexOf(name, from + 1);
  }
  return false;
}

/**
 * Whether a text mentions a name on a word boundary.
 *
 * @param text the text to read
 * @param name the name to look for, in lower case
 * @returns whether the text mentions the name
 */
function mentions(text: string, name: string): boolean {
  if (name === '') return false;
  let from = text.indexOf(name);
  while (from !== -1) {
    if (standsOnBoundary(text, from, from + name.length)) return true;
    from = text.indexOf(name, from + 1);
  }
  return false;
}

/**
 * Whether a name stands on a word boundary in a text.
 *
 * A full stop is not part of a word here: a criterion that names
 * `invoice.ts` names the file, and the full stop of the extension must not
 * hide it. A full stop that is followed by more of a name is part of that
 * name: `invoice.ts.bak` is a different file, and `invoice.tsx` is a
 * different file too.
 *
 * @param text the text to read
 * @param start where the name starts
 * @param end where the name ends
 * @returns whether the name stands on a boundary
 */
function standsOnBoundary(text: string, start: number, end: number): boolean {
  const before = start === 0 ? '' : text.charAt(start - 1);
  const after = end >= text.length ? '' : text.charAt(end);

  if (isWordCharacter(before) || isWordCharacter(after)) return false;
  if (after === '.' && isNameCharacter(text.charAt(end + 1))) return false;
  if (before === '.' && isNameCharacter(text.charAt(start - 2))) return false;

  return true;
}

/**
 * Whether a character is part of a word.
 *
 * @param character the character to read
 * @returns whether the character is a letter, a digit or an underscore
 */
function isWordCharacter(character: string): boolean {
  if (character === '') return false;
  return /[a-z0-9_]/.test(character);
}

/**
 * Whether a character can be part of a longer name.
 *
 * @param character the character to read
 * @returns whether the character is a letter or a digit
 */
function isNameCharacter(character: string): boolean {
  if (character === '') return false;
  return /[a-z0-9]/.test(character);
}

/**
 * How many lines a change touches.
 *
 * The numbers come from outside the app, so they are read rather than
 * trusted: a churn that is negative or is not a number at all is a churn of
 * zero, and the file is ranked as if it were barely touched. The caller can
 * see the zero in the ranking.
 *
 * @param entry the diffstat entry
 * @returns the churn
 */
function churnOf(entry: DiffstatEntry): number {
  const added = Number.isFinite(entry.linesAdded) ? entry.linesAdded : 0;
  const removed = Number.isFinite(entry.linesRemoved) ? entry.linesRemoved : 0;
  return Math.max(0, added + removed);
}

/**
 * Rounds a score so that two scores that differ only in floating-point noise
 * are the same score.
 *
 * A score of a billion lines or more is rounded to the whole number, because
 * at that size the sixth decimal is noise and the rounding itself would
 * lose the difference between two scores.
 *
 * @param value the score to round
 * @returns the score, rounded
 */
function round(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (Math.abs(value) >= 1_000_000_000) return Math.round(value);
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Ranks the changed files of a pull request by risk.
 *
 * The order is by score, then by churn, then by path. The last two are
 * tie-breakers: two files with the same score are equally risky, and the
 * order between them must still be the same on every run.
 *
 * A path that appears twice in the diffstat is one file: its churn is added
 * up and it is ranked once, so that the ranking and the packer agree on
 * how many files a pull request changes.
 *
 * @param input the diffstat, the bug history and the clock
 * @param options the acceptance criteria and the decay weights
 * @returns the files, riskiest first
 */
export function rankByRisk(input: RiskRankInput, options?: RiskRankOptions): RankedFile[] {
  const weights = mergedWeights(options?.weights);
  const criteria = options?.criteria ?? [];
  const history = mergeHistory(input.bugHistory);

  // The diffstat may name the same file twice. It is one file.
  const churnByPath = new Map<string, { path: string; churn: number }>();
  for (const entry of input.diffstat) {
    const key = normalizePath(entry.path);
    const known = churnByPath.get(key);
    const churn = churnOf(entry);
    if (known === undefined) {
      churnByPath.set(key, { path: entry.path, churn });
    } else {
      known.churn += churn;
    }
  }

  const ranked: RankedFile[] = [];
  for (const [key, known] of churnByPath) {
    const historyEntry = history.get(key);
    const pastBugCount =
      historyEntry === undefined || !Number.isFinite(historyEntry.bugCount)
        ? 0
        : Math.max(0, historyEntry.bugCount);
    const criterionHits = countCriterionHits(known.path, criteria);

    // A file with no recorded bug carries no history term at all.
    const decay =
      pastBugCount === 0
        ? { weight: 1, band: null, days: null }
        : decayOf(historyEntry?.lastBugAt ?? null, input.now, weights);

    // The three factors multiply. The two history factors have a floor of
    // one: a file with no recorded bug and no criterion that names it is
    // ranked by its churn, not by nothing.
    const bugTerm = 1 + pastBugCount * decay.weight;
    const criterionTerm = 1 + criterionHits;
    const score = round(known.churn * bugTerm * criterionTerm);

    ranked.push({
      path: known.path,
      score,
      churn: known.churn,
      pastBugCount,
      criterionHits,
      decay: decay.weight,
      decayBand: decay.band,
    });
  }

  return ranked.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (right.churn !== left.churn) return right.churn - left.churn;
    return comparePaths(left.path, right.path);
  });
}

/**
 * Puts the bug history together, one entry per file.
 *
 * Two entries for the same file are one file: the bugs are counted together
 * and the most recent date is the one that counts.
 *
 * @param bugHistory the bug history of the pull request
 * @returns the history, by the normalised path
 */
function mergeHistory(
  bugHistory: BugHistoryEntry[],
): Map<string, { bugCount: number; lastBugAt: string | null }> {
  const merged = new Map<string, { bugCount: number; lastBugAt: string | null }>();

  for (const entry of bugHistory) {
    const key = normalizePath(entry.path);
    const known = merged.get(key);
    if (known === undefined) {
      merged.set(key, { bugCount: entry.bugCount, lastBugAt: entry.lastBugAt });
      continue;
    }

    known.bugCount += entry.bugCount;
    const knownAt = parseInstant(known.lastBugAt);
    const entryAt = parseInstant(entry.lastBugAt);
    if (knownAt === undefined || (entryAt !== undefined && entryAt > knownAt)) {
      known.lastBugAt = entry.lastBugAt;
    }
  }

  return merged;
}
