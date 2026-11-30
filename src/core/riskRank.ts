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
 * - **criterion dependency** — whether an acceptance criterion names it.
 *
 * A file that has never been blamed and that no criterion names is not a
 * file without risk: it is a file with no *recorded* risk. Its score is
 * therefore its churn, not zero, and the history of the other files only
 * multiplies that up. The two history factors carry a floor of one so that a
 * repository without bug history still ranks its biggest change first.
 */

/** One line of the diffstat: a changed file and how much of it changed. */
export interface DiffstatEntry {
  /** The path of the changed file, as the diffstat spells it. */
  path: string;
  /** How many lines the change added. */
  linesAdded: number;
  /** How many lines the change removed. */
  linesRemoved: number;
}

/** How many days a past bug keeps its full weight. */
export const RECENT_BUG_DAYS = 30;

/** How many days a past bug keeps half its weight. */
export const AGED_BUG_DAYS = 90;

/** How long ago the last bug in a file happened. */
export type DecayBand = 'recent' | 'aged' | 'old';

/** The weight each decay band carries. */
export interface DecayWeights {
  /** A bug from less than {@link RECENT_BUG_DAYS} ago. */
  recent: number;
  /** A bug from {@link RECENT_BUG_DAYS} to {@link AGED_BUG_DAYS} days ago. */
  aged: number;
  /** A bug from more than {@link AGED_BUG_DAYS} days ago. */
  old: number;
}

/**
 * The weights the plan asks for: a recent bug counts fully, a bug of the
 * last quarter counts half, and an older bug counts a fifth.
 */
export const DEFAULT_DECAY_WEIGHTS: DecayWeights = {
  recent: 1,
  aged: 0.5,
  old: 0.2,
};

/** What the bug history says about one file. */
export interface BugHistoryEntry {
  /** The path of the file, as the diffstat spells it. */
  path: string;
  /** How many bugs were blamed on the file. */
  bugCount: number;
  /**
   * When the last of those bugs happened, as an ISO 8601 instant.
   *
   * `null` means the history is not dated. The weight then stays at one:
   * there is nothing to decay, and a file that was never blamed carries no
   * history term at all.
   */
  lastBugAt: string | null;
}

/** The data the ranking reads. */
export interface RiskRankInput {
  /** The changed files and their churn. */
  diffstat: DiffstatEntry[];
  /** What the bug history says about the files. */
  bugHistory: BugHistoryEntry[];
  /**
   * The acceptance criteria of the work item, one criterion per entry.
   *
   * A criterion that names a file makes that file relevant: the change is
   * load-bearing for the requirement, not incidental.
   */
  criteria?: string[];
  /** The instant the ranking is made at, as an ISO 8601 string. */
  now: string;
  /** The decay weights to use. Defaults to {@link DEFAULT_DECAY_WEIGHTS}. */
  weights?: DecayWeights;
}

/** One file in the ranking. */
export interface RankedFile {
  /** The path of the file. */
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
  /** How long ago the last bug happened. `null` when the history is not dated. */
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
 * The weight a past bug carries, by how long ago it happened.
 *
 * @param lastBugAt when the last bug happened, as an ISO 8601 string
 * @param now the instant to measure from, as an ISO 8601 string
 * @param weights the decay weights to use
 * @returns the weight, the band it comes from and the age in days
 */
export function decayOf(
  lastBugAt: string | null | undefined,
  now: string,
  weights: DecayWeights = DEFAULT_DECAY_WEIGHTS,
): Decay {
  const bugAt = parseInstant(lastBugAt);
  const reference = parseInstant(now);
  if (bugAt === undefined || reference === undefined) {
    return { weight: 1, band: null, days: null };
  }

  const days = Math.floor((reference - bugAt) / 86_400_000);
  if (days < RECENT_BUG_DAYS) {
    return { weight: weights.recent, band: 'recent', days };
  }
  if (days <= AGED_BUG_DAYS) {
    return { weight: weights.aged, band: 'aged', days };
  }
  return { weight: weights.old, band: 'old', days };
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
 * @param path the path of the changed file
 * @param criteria the acceptance criteria of the work item
 * @returns how many criteria name the file
 */
function countCriterionHits(path: string, criteria: string[]): number {
  if (criteria.length === 0) return 0;

  const name = path.slice(path.lastIndexOf('/') + 1);
  const candidates = new Set([path]);
  if (name !== '') candidates.add(name);

  let hits = 0;
  for (const criterion of criteria) {
    if (typeof criterion !== 'string') continue;
    const text = criterion.toLowerCase();
    const named = [...candidates].some((candidate) =>
      mentions(text, candidate.toLowerCase()),
    );
    if (named) hits += 1;
  }
  return hits;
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
 * Rounds a score so that two scores that differ only in floating-point noise
 * are the same score.
 *
 * @param value the score to round
 * @returns the score, rounded to six decimals
 */
function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Compares two paths by their code points.
 *
 * `localeCompare` sorts by the rules of the machine it runs on, so two
 * installations of the app could order the same files differently. Code
 * points do not move.
 *
 * @param left the first path
 * @param right the second path
 * @returns the order of the two paths
 */
function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Ranks the changed files of a pull request by risk.
 *
 * The order is by score, then by churn, then by path. The last two are
 * tie-breakers: two files with the same score are equally risky, and the
 * order between them must still be the same on every run.
 *
 * @param input the diffstat, the bug history, the criteria and the clock
 * @returns the files, riskiest first
 */
export function rankByRisk(input: RiskRankInput): RankedFile[] {
  const weights = input.weights ?? DEFAULT_DECAY_WEIGHTS;
  const criteria = input.criteria ?? [];
  const history = new Map(input.bugHistory.map((entry) => [entry.path, entry]));

  const ranked = input.diffstat.map((entry): RankedFile => {
    const churn = entry.linesAdded + entry.linesRemoved;
    const known = history.get(entry.path);
    const pastBugCount = known?.bugCount ?? 0;
    const decay = decayOf(known?.lastBugAt ?? null, input.now, weights);
    const criterionHits = countCriterionHits(entry.path, criteria);

    // The three factors multiply. The two history factors have a floor of
    // one: a file with no recorded bug and no criterion that names it is
    // ranked by its churn, not by nothing.
    const bugTerm = 1 + pastBugCount * decay.weight;
    const criterionTerm = 1 + criterionHits;
    const score = round(churn * bugTerm * criterionTerm);

    return {
      path: entry.path,
      score,
      churn,
      pastBugCount,
      criterionHits,
      decay: decay.weight,
      decayBand: decay.band,
    };
  });

  return ranked.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (right.churn !== left.churn) return right.churn - left.churn;
    return comparePaths(left.path, right.path);
  });
}
