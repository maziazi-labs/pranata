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
} from './types';
import type {
  ChangedFile,
  CheckFinding,
  CheckOutcome,
  CheckResult,
  CheckVerdict,
  Degradation,
  HeuristicOutcome,
  HeuristicResult,
  PrRef,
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
 * Whether the value is a changed file.
 *
 * The status has to be one this app knows: a status the platform reported
 * that the app does not model yet is mapped to `unknown` by the boundary
 * rather than refused here, so that the file is not lost.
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
 * The findings have to be findings and the degradation has to be a
 * degradation or nothing: a value that carries a broken finding is not a
 * result, and a caller that believes it would show a broken sentence in a
 * panel.
 */
function isContribution(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { findings?: unknown; degraded?: unknown };
  return (
    Array.isArray(candidate.findings) &&
    candidate.findings.every((entry) => isCheckFinding(entry)) &&
    (candidate.degraded === null || isDegradation(candidate.degraded))
  );
}

/** Whether the value is what a deterministic check concluded. */
export function isCheckResult(value: unknown): value is CheckResult {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { check?: unknown; outcome?: unknown };
  return (
    isText(candidate.check) &&
    isCheckOutcome(candidate.outcome) &&
    isContribution(value)
  );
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
    isContribution(value)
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
