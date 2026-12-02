/**
 * The runtime guards for the domain contracts.
 *
 * A type says what a value is supposed to be; a guard says what a value
 * that arrived from outside the app actually is. Everything that crosses a
 * boundary — a REST response, an event payload, a model answer, a value
 * read back out of storage — is checked with one of these before the rest
 * of the app is allowed to believe it (R11).
 *
 * The guards never throw and never repair: a value that does not match is
 * refused, so a caller has to say what it does with a value it cannot
 * trust.
 */

import {
  CHECK_OUTCOMES,
  CHANGED_FILE_STATUSES,
  DEGRADED_STATUSES,
  HEURISTIC_OUTCOMES,
  PULL_REQUEST_STATUSES,
} from './types';
import type {
  ChangedFile,
  ChangedFileStatus,
  CheckFinding,
  CheckOutcome,
  CheckResult,
  CheckVerdict,
  Degradation,
  HeuristicFinding,
  HeuristicOutcome,
  HeuristicResult,
  PrRef,
  PullRequestStatus,
} from './types';

/** Whether the value is a whole number of lines. */
function isLineCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Whether the value is a non-empty string. */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Whether the value is a pull request reference.
 *
 * The repository UUID has to be a non-empty string: an empty one would
 * build the key `pr::42:state`, which is a key of a different pull request
 * than the one the caller meant.
 *
 * The UUID also has to be **unwrapped**. Bitbucket hands it over in braces
 * and Forge storage rejects that form, so the boundary unwraps it once —
 * with `unwrapUuid()` — before it validates the value. A braced UUID that
 * reaches this guard was not unwrapped where it should have been, and it is
 * refused rather than used to build a key.
 */
export function isPrRef(value: unknown): value is PrRef {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { repoUuid?: unknown; prId?: unknown };
  return (
    isText(candidate.repoUuid) &&
    !candidate.repoUuid.includes('{') &&
    !candidate.repoUuid.includes('}') &&
    typeof candidate.prId === 'number' &&
    Number.isInteger(candidate.prId) &&
    candidate.prId > 0
  );
}

/**
 * The status of a changed file, as the app names it.
 *
 * A status the platform reported that this app does not model becomes
 * `unknown`: the file is still a changed file, and dropping it because its
 * status was new would lose it from the check for no reason.
 *
 * The mapping happens here, at the boundary, before the value is checked:
 * the boundary reads the platform's diffstat and calls this for each status
 * it reports, so that everything above the boundary only ever sees the
 * words this app uses.
 *
 * @param status the status the platform reported
 * @returns the status in this app's vocabulary
 */
export function toChangedFileStatus(status: string): ChangedFileStatus {
  return (CHANGED_FILE_STATUSES as readonly string[]).includes(status)
    ? (status as ChangedFileStatus)
    : 'unknown';
}

/**
 * Whether the value is a changed file.
 *
 * The status has to be one this app knows. A status the platform reported
 * that the app does not model is mapped to `unknown` by
 * `toChangedFileStatus()` before the value reaches this guard, so a value
 * that arrives here with a word the app does not use is refused rather
 * than believed.
 */
export function isChangedFile(value: unknown): value is ChangedFile {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as {
    path?: unknown;
    status?: unknown;
    linesAdded?: unknown;
    linesRemoved?: unknown;
  };
  return (
    isText(candidate.path) &&
    typeof candidate.status === 'string' &&
    (CHANGED_FILE_STATUSES as readonly string[]).includes(candidate.status) &&
    isLineCount(candidate.linesAdded) &&
    isLineCount(candidate.linesRemoved)
  );
}

/** Whether the value is one of the outcomes a check can answer with. */
export function isCheckOutcome(value: unknown): value is CheckOutcome {
  return typeof value === 'string' && (CHECK_OUTCOMES as readonly string[]).includes(value);
}

/** Whether the value is one of the outcomes a heuristic can answer with. */
export function isHeuristicOutcome(value: unknown): value is HeuristicOutcome {
  return typeof value === 'string' && (HEURISTIC_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Whether the value is a status of a pull request.
 *
 * The status is a vocabulary the core owns, and this is the one guard that
 * says whether a value belongs to it: the page that reads a status and the
 * store that reads a stored status both ask here, so that the two cannot
 * drift apart — a status the core tightened would be refused by both of them
 * on the same day.
 */
export function isPullRequestStatus(value: unknown): value is PullRequestStatus {
  return (
    typeof value === 'string' && (PULL_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Whether the value is a sentence a person reads.
 *
 * A sentence has to **say** something: a text that is empty or only spaces
 * is an empty box on the screen, and the failure this project cares about
 * most is a box that reached the screen with nothing in it. The page that
 * shows a badge, a headline or a thing to fix asks here, so that the panel
 * and the card cannot disagree about what a sentence is.
 */
export function isSentence(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Whether the value is a degradation.
 *
 * The reason has to be there: a degradation without a sentence to show is
 * a check that silently did nothing, which is the failure this project
 * cares about most (R9).
 */
export function isDegradation(value: unknown): value is Degradation {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { status?: unknown; reason?: unknown };
  return (
    typeof candidate.status === 'string' &&
    (DEGRADED_STATUSES as readonly string[]).includes(candidate.status) &&
    isText(candidate.reason) &&
    candidate.reason.trim().length > 0
  );
}

/**
 * Whether the value is a finding.
 *
 * The message has to be there and the changed files have to be strings: a
 * finding is what a person reads, and one without a sentence or a pointer
 * is noise (R12).
 */
export function isCheckFinding(value: unknown): value is CheckFinding {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as {
    kind?: unknown;
    blocking?: unknown;
    changedFiles?: unknown;
    message?: unknown;
    issueKey?: unknown;
  };
  return (
    isText(candidate.kind) &&
    typeof candidate.blocking === 'boolean' &&
    Array.isArray(candidate.changedFiles) &&
    candidate.changedFiles.every((entry) => typeof entry === 'string') &&
    isText(candidate.message) &&
    (candidate.issueKey === undefined || typeof candidate.issueKey === 'string')
  );
}

/**
 * Whether the value is what a contributor to the check produced.
 *
 * The findings have to be findings of the right kind and the degradation has
 * to be a degradation or nothing: a value that carries a broken finding is
 * not a result, and a caller that believes it would show a broken sentence
 * in a panel.
 *
 * The findings are checked with the guard of their own kind, so that a
 * heuristic result cannot carry a finding that blocks a merge.
 *
 * @param value the value to check
 * @param isFinding the guard for the kind of finding the contributor carries
 * @returns whether the value is a contribution
 */
function isContribution(value: unknown, isFinding: (entry: unknown) => boolean): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { findings?: unknown; degraded?: unknown };
  return (
    Array.isArray(candidate.findings) &&
    candidate.findings.every((entry) => isFinding(entry)) &&
    (candidate.degraded === null || isDegradation(candidate.degraded))
  );
}

/**
 * Whether the value is what a heuristic found.
 *
 * The finding of a heuristic never blocks a merge, so `blocking` has to be
 * `false`: the type narrows it to `false` as well, and a value that says
 * otherwise is refused rather than narrowed into something it is not.
 */
export function isHeuristicFinding(value: unknown): value is HeuristicFinding {
  return isCheckFinding(value) && (value as { blocking: unknown }).blocking === false;
}

/**
 * Whether the value is what a deterministic check concluded.
 *
 * The result has to agree with itself: a result that answered carries no
 * degradation, and a result that did not answer has a degradation that says
 * which of the two it was. A result that says `pass` and carries a
 * degradation is refused, because "pass" and "could not tell" cannot both be
 * true of the same check.
 */
export function isCheckResult(value: unknown): value is CheckResult {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { check?: unknown; outcome?: unknown; degraded?: unknown };
  if (!isText(candidate.check) || !isCheckOutcome(candidate.outcome)) {
    return false;
  }
  if (!isContribution(value, isCheckFinding)) {
    return false;
  }
  if (candidate.degraded === null) {
    return true;
  }
  if (candidate.outcome === 'pass' || candidate.outcome === 'fail') {
    // A failure may carry a degradation — it is never softened by one — but
    // a pass may not: a result that answered and a degradation cannot both
    // be true.
    return candidate.outcome === 'fail';
  }
  const degradation = candidate.degraded as Degradation;
  return degradation.status === candidate.outcome;
}

/** Whether the value is what a heuristic concluded. */
export function isHeuristicResult(value: unknown): value is HeuristicResult {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { heuristic?: unknown; outcome?: unknown };
  return (
    isText(candidate.heuristic) &&
    isHeuristicOutcome(candidate.outcome) &&
    isContribution(value, isHeuristicFinding)
  );
}

/**
 * Whether the value is a verdict.
 *
 * The verdict is what the Check pipeline caches, so it is the value that
 * most needs a parser: a stored value is data, and data is checked before
 * it is believed.
 */
export function isCheckVerdict(value: unknown): value is CheckVerdict {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { pr?: unknown; checks?: unknown; heuristics?: unknown };
  return (
    isPrRef(candidate.pr) &&
    Array.isArray(candidate.checks) &&
    candidate.checks.every((entry) => isCheckResult(entry)) &&
    Array.isArray(candidate.heuristics) &&
    candidate.heuristics.every((entry) => isHeuristicResult(entry))
  );
}
