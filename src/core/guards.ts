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

import { CHANGED_FILE_STATUSES } from './types';
import type {
  ChangedFile,
  CheckOutcome,
  Degradation,
  DegradedStatus,
  PrRef,
} from './types';

const DEGRADED_STATUSES: readonly DegradedStatus[] = ['unknown', 'skipped'];

const CHECK_OUTCOMES: readonly CheckOutcome[] = ['pass', 'fail', 'unknown', 'skipped'];

/** Whether the value is a whole number of lines. */
function isLineCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Whether the value is a pull request reference.
 *
 * The repository UUID has to be a non-empty string: an empty one would
 * build the key `pr::42:state`, which is a key of a different pull request
 * than the one the caller meant.
 */
export function isPrRef(value: unknown): value is PrRef {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { repoUuid?: unknown; prId?: unknown };
  return (
    typeof candidate.repoUuid === 'string' &&
    candidate.repoUuid.length > 0 &&
    typeof candidate.prId === 'number' &&
    Number.isInteger(candidate.prId) &&
    candidate.prId > 0
  );
}

/**
 * Whether the value is a changed file.
 *
 * The status has to be one this app knows: a status the platform
 * documents but the app does not model yet is mapped to `unknown` by the
 * boundary rather than refused here, so that the file is not lost.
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
    typeof candidate.path === 'string' &&
    candidate.path.length > 0 &&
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
    typeof candidate.reason === 'string' &&
    candidate.reason.trim().length > 0
  );
}
