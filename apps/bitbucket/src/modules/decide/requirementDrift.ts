/**
 * The requirement-drift detector of the Decide module.
 *
 * Requirement drift is what happens to a pull request while it is open: the
 * ticket it is about gains a requirement, or a comment says something the
 * diff has to answer to, **after** the pull request was opened. The work
 * that was agreed is the work the diff did, so the diff does not know about
 * the drift — a Lead is the one who has to see it.
 *
 * The detector is **deterministic**. It compares timestamps the platform
 * reported, and it never asks the model what changed. Every notice is
 * grounded in a moment: the moment a comment was written, the moment the
 * ticket was last changed. A moment that cannot be read produces a
 * degradation, never a notice — the detector does not guess which side of a
 * line a comment falls on.
 *
 * The notices are **advisory**, and the types say so: there is no field in a
 * notice that could hold or release a merge. Drift is something a Lead
 * reads; it decides nothing by itself (R9).
 *
 * The cutoff is the moment the pull request was opened. Without it,
 * "after the pull request was opened" cannot be said at all, so the detector
 * says that it could not tell instead of guessing.
 *
 * The sentences the product says live here, next to the rules that produce
 * them, because the Decide module holds no other file of words yet.
 */

import type { Degradation } from '../../../../../src/core/types';

/**
 * The kinds of drift the detector can see.
 *
 * The set is closed: a kind that grows has to be handled everywhere the
 * notices are read, and the compiler is what holds the callers to it.
 */
export const DRIFT_KINDS = ['criteria-changed', 'comment-added'] as const;

/** One kind of drift. */
export type DriftKind = (typeof DRIFT_KINDS)[number];

/**
 * One piece of drift.
 *
 * A notice is a fact with a moment in it: `at` is the moment the platform
 * reported, and it is the ground of the notice. A notice without a ground is
 * not a notice, so `at` cannot be empty.
 */
export interface DriftNotice {
  /** What kind of drift this is. */
  kind: DriftKind;
  /** The ticket the drift is about. */
  issueKey: string;
  /** What the drift is, in one sentence a person reads. */
  summary: string;
  /** The moment the platform says it happened. */
  at: string;
}

/**
 * One comment of the ticket, with the moment it was written.
 *
 * The moment is what the detector places against the cutoff, so a comment
 * whose moment is not known is a comment the detector cannot place.
 */
export interface TicketComment {
  /** Who wrote it, as the platform spells the name. */
  author: string;
  /** What it says. */
  body: string;
  /** The moment it was written, when the platform said. */
  createdAt: string | null;
}

/**
 * The acceptance criteria of the ticket, and what is known of their history.
 *
 * The criteria themselves are a flat list of strings — Jira does not say
 * when a criterion was written — so the history is what the platform
 * reports about the ticket as a whole, and the snapshot is what the caller
 * kept when the pull request was opened.
 */
export interface CriteriaHistory {
  /** The criteria as they read now. */
  current: readonly string[];
  /**
   * The criteria as they read when the pull request was opened.
   *
   * `null` when the caller does not know: the criteria may then have changed
   * without the detector being able to say so, and the detector says that
   * instead of saying that they did not.
   */
  atOpen: readonly string[] | null;
  /** The moment the platform says the ticket was last changed. */
  changedAt: string | null;
}

/** What the detector needs to know. */
export interface RequirementDriftInput {
  /** The ticket the pull request is about. */
  issueKey: string;
  /** The moment the pull request was opened, when the platform said. */
  prCreatedAt: string | null;
  /** The acceptance criteria of the ticket, and what is known of their history. */
  criteria: CriteriaHistory | null;
  /** The comments of the ticket. */
  comments: readonly TicketComment[];
}

/** What the detector concluded. */
export interface RequirementDriftResult {
  /**
   * The drift it found.
   *
   * The list is empty when there is no drift **and** when the detector could
   * not tell: the degradations say which of the two it is.
   */
  notices: DriftNotice[];
  /** What the detector could not tell. */
  degraded: Degradation[];
}

/**
 * What one part of the detector found, and what it could not tell.
 *
 * The detector looks at the comments and at the criteria separately, and each
 * part answers on its own: a ticket whose comments could not be placed still
 * says what its criteria say.
 */
interface DriftParts {
  /** The notices the part found. */
  notices: DriftNotice[];
  /** What the part could not tell. */
  degraded: Degradation[];
}

/**
 * The sentences the product says when the drift could not be told.
 *
 * They are said once and here, so that every surface that reports the drift
 * says the same words.
 */
export const REASON_DRIFT_NO_CUTOFF =
  "Couldn't tell the drift — the moment the pull request was opened is not known.";
export const REASON_DRIFT_NO_CRITERIA =
  "Couldn't tell the drift — the acceptance criteria of the ticket could not be read.";
export const REASON_DRIFT_CRITERIA_UNPLACED =
  "Couldn't tell the drift — the ticket was changed after the pull request was opened, and whether the acceptance criteria changed is not known.";
export const REASON_DRIFT_CRITERIA_TIME_UNKNOWN =
  "Couldn't tell the drift — the moment the ticket was last changed is not known.";
export const REASON_DRIFT_COMMENT_UNPLACED =
  "Couldn't tell the whole drift — a comment of the ticket carries no moment it was written, so it cannot be placed.";

/**
 * The sentence a comment notice says.
 *
 * @param issueKey the ticket the comment is on
 * @param author who wrote the comment
 * @returns the sentence
 */
export function commentNoticeSentence(issueKey: string, author: string): string {
  return `A comment on ${issueKey} was written after this pull request was opened — ${author}.`;
}

/**
 * The sentence a criteria notice says.
 *
 * @param issueKey the ticket the criteria are on
 * @returns the sentence
 */
export function criteriaNoticeSentence(issueKey: string): string {
  return `The acceptance criteria of ${issueKey} changed after this pull request was opened.`;
}

/**
 * Detects the requirement drift of one pull request.
 *
 * The rules, in one place:
 *
 * - **The cutoff is the moment the pull request was opened.** A notice is
 *   only ever about something that happened after it. Without the cutoff,
 *   nothing is said: the whole answer is `unknown`.
 * - **A comment is drift when it was written after the cutoff.** The moment
 *   the platform reported is the ground of the notice.
 * - **The criteria are drift when the ticket was changed after the cutoff
 *   and the criteria read differently than they did at the cutoff.** A
 *   ticket that changed in some other way is not drift of the
 *   requirements.
 * - **What cannot be placed is said as unknown, not as nothing.** A comment
 *   without a moment, a ticket without a known moment of change and criteria
 *   without a snapshot each produce a degradation: the detector does not
 *   read an absence as an absence of drift.
 *
 * The notices are advisory. Nothing in the result holds or releases a merge.
 *
 * @param input what the detector needs to know
 * @returns the drift it found, and what it could not tell
 */
export function detectRequirementDrift(
  input: RequirementDriftInput,
): RequirementDriftResult {
  const degraded: Degradation[] = [];
  const notices: DriftNotice[] = [];

  const cutoff = readMoment(input.prCreatedAt);
  if (cutoff === null) {
    // Without the cutoff, "after the pull request was opened" cannot be
    // said about anything: every notice would be a guess, and a guess here
    // would read to a Lead as a fact.
    degraded.push({ status: 'unknown', reason: REASON_DRIFT_NO_CUTOFF });
    return { notices, degraded };
  }

  const comments = driftOfComments(input, cutoff);
  notices.push(...comments.notices);
  degraded.push(...comments.degraded);

  const criteria = driftOfCriteria(input, cutoff);
  notices.push(...criteria.notices);
  degraded.push(...criteria.degraded);

  return { notices, degraded };
}

/**
 * The drift the comments of the ticket show.
 *
 * @param input what the detector needs to know
 * @param cutoff the moment the pull request was opened
 * @returns the notices, and what could not be told
 */
function driftOfComments(
  input: RequirementDriftInput,
  cutoff: number,
): DriftParts {
  const notices: DriftNotice[] = [];
  let unplaced = 0;

  for (const comment of input.comments) {
    const written = readMoment(comment.createdAt);
    if (written === null) {
      // A comment the platform did not date cannot be placed against the
      // cutoff. It may be drift, and the detector does not say that it is
      // not.
      unplaced += 1;
      continue;
    }
    if (written <= cutoff) {
      continue;
    }
    notices.push({
      kind: 'comment-added',
      issueKey: input.issueKey,
      summary: commentNoticeSentence(input.issueKey, comment.author),
      at: new Date(written).toISOString(),
    });
  }

  const degraded: Degradation[] = [];
  if (unplaced > 0) {
    degraded.push({ status: 'unknown', reason: REASON_DRIFT_COMMENT_UNPLACED });
  }
  return { notices, degraded };
}

/**
 * The drift the acceptance criteria of the ticket show.
 *
 * @param input what the detector needs to know
 * @param cutoff the moment the pull request was opened
 * @returns the notices, and what could not be told
 */
function driftOfCriteria(
  input: RequirementDriftInput,
  cutoff: number,
): DriftParts {
  const notices: DriftNotice[] = [];
  const degraded: Degradation[] = [];

  const criteria = input.criteria;
  if (criteria === null) {
    degraded.push({ status: 'unknown', reason: REASON_DRIFT_NO_CRITERIA });
    return { notices, degraded };
  }

  const changed = readMoment(criteria.changedAt);
  if (changed === null) {
    // The platform did not say when the ticket was last changed, so whether
    // the criteria changed after the cutoff is not known.
    degraded.push({ status: 'unknown', reason: REASON_DRIFT_CRITERIA_TIME_UNKNOWN });
    return { notices, degraded };
  }
  if (changed <= cutoff) {
    // The ticket was last changed before the pull request was opened: the
    // criteria the diff was written against are the criteria the ticket
    // holds now.
    return { notices, degraded };
  }

  if (criteria.atOpen === null) {
    // The ticket was changed after the pull request was opened, and what the
    // criteria were at that moment is not known: the criteria may have
    // changed, and the detector does not say that they did not.
    degraded.push({ status: 'unknown', reason: REASON_DRIFT_CRITERIA_UNPLACED });
    return { notices, degraded };
  }

  if (sameCriteria(criteria.current, criteria.atOpen)) {
    // The ticket was changed, but its criteria read the same: what changed
    // was something else, and the requirements did not drift.
    return { notices, degraded };
  }

  notices.push({
    kind: 'criteria-changed',
    issueKey: input.issueKey,
    summary: criteriaNoticeSentence(input.issueKey),
    at: new Date(changed).toISOString(),
  });
  return { notices, degraded };
}

/**
 * Whether two lists of criteria hold the same criteria.
 *
 * The comparison is on the texts, trimmed and in order: the same criteria
 * in another order are the same criteria, and a criterion that reads the
 * same is the same criterion however it is punctuated.
 *
 * @param current the criteria as they read now
 * @param atOpen the criteria as they read at the cutoff
 * @returns whether the two lists hold the same criteria
 */
function sameCriteria(current: readonly string[], atOpen: readonly string[]): boolean {
  const left = current.map((criterion) => criterion.trim()).filter((criterion) => criterion !== '');
  const right = atOpen.map((criterion) => criterion.trim()).filter((criterion) => criterion !== '');
  if (left.length !== right.length) return false;
  return left.every((criterion, index) => criterion === right[index]);
}

/**
 * The acceptance criteria that drifted.
 *
 * The criteria that the ticket holds now and did not hold when the pull
 * request was opened: those are the criteria the work has to answer to, and
 * a sentence about them is not a criterion.
 *
 * The comparison is on the trimmed texts: a criterion that was only retyped
 * is the same criterion, and it has not drifted.
 *
 * @param current the criteria as they read now
 * @param atOpen the criteria as they read at the cutoff
 * @returns the criteria that are new
 */
export function driftedCriteria(
  current: readonly string[],
  atOpen: readonly string[],
): string[] {
  const known = new Set(atOpen.map((criterion) => criterion.trim()).filter((c) => c.length > 0));
  const drifted: string[] = [];
  for (const criterion of current) {
    const trimmed = criterion.trim();
    if (trimmed.length === 0) continue;
    if (known.has(trimmed)) continue;
    drifted.push(trimmed);
  }
  return drifted;
}

/**
 * Reads a moment the platform reported.
 *
 * A moment that cannot be read is `null`: it is not the epoch, and it is
 * not "now" — it is a moment this app does not know.
 *
 * @param value the moment, as the platform spelled it
 * @returns the moment in epoch milliseconds, or `null` when there is none
 */
function readMoment(value: string | null): number | null {
  if (value === null || value.trim().length === 0) return null;
  const moment = Date.parse(value);
  return Number.isNaN(moment) ? null : moment;
}
