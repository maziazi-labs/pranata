/**
 * The answer of the server, as the page receives it.
 *
 * The platform wraps the answer of a resolver in an envelope when it wants
 * to send metadata with it, and it sends the answer on its own when it does
 * not. The page does not know which of the two it got, so it reads both
 * shapes and takes the answer out of them.
 *
 * An answer that is neither shape is not an answer the page can show: the
 * page says that it could not tell, and it shows nothing it does not know.
 */

import type { PanelAnswer, PanelView } from '../core/checkPanel';
import type { CheckOutcome, Degradation, DegradedStatus, PullRequestStatus } from '../core/types';
import { CHECK_OUTCOMES, DEGRADED_STATUSES, PULL_REQUEST_STATUSES } from '../core/types';

/**
 * The answer of the server, when there is one the page can show.
 *
 * The answer that comes back is **read**, not taken as it is: a field that is
 * absent is a field that says nothing, and the answer the page gets holds it
 * as `null` — the shape the core writes. A field that is absent is not a
 * field that is wrong: `JSON.stringify` drops an absent field, and an answer
 * that came through a transport that drops one is still an answer.
 *
 * @param response what the page received
 * @returns the answer, or `null` when the response is not one
 */
export function answerOf(response: unknown): PanelAnswer | null {
  if (!isRecord(response)) {
    return null;
  }
  const candidate = 'body' in response ? response.body : response;
  if (!isRecord(candidate)) {
    return null;
  }
  const view = readView(candidate.view);
  if (view === null) {
    return null;
  }
  const degradations = readDegradations(candidate.degradations);
  if (degradations === null) {
    return null;
  }
  return { view, degradations };
}

/**
 * Reads the view of an answer.
 *
 * Every field the page reads is **checked**, and not asserted: the page
 * reads `view.failures.length` and maps `degradations` without a guard of
 * its own, so an answer that arrived half-formed would throw inside the
 * render — and a page that throws shows nothing at all, instead of the
 * sentence that says the app could not answer.
 *
 * @param value the value to look at
 * @returns the view, or `null` when it is not one the page can show
 */
function readView(value: unknown): PanelView | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isOutcome(value.outcome)) {
    return null;
  }
  if (typeof value.badge !== 'string') {
    return null;
  }
  if (typeof value.headline !== 'string') {
    return null;
  }
  if (!isStringArray(value.failures)) {
    return null;
  }
  const checkedAt = readNothingOrText(value.checkedAt);
  if (checkedAt === undefined) {
    return null;
  }
  const status = readNothingOrStatus(value.status);
  if (status === undefined) {
    return null;
  }
  return {
    outcome: value.outcome,
    badge: value.badge,
    headline: value.headline,
    failures: value.failures,
    checkedAt,
    status,
  };
}

/**
 * A text that says nothing, when the value is one.
 *
 * A value that is **absent** says nothing, and a value that is **null** says
 * nothing: the two are the same to the page, and both are the `null` the
 * core writes. A value that is neither is a value the page cannot read.
 *
 * @param value the value to look at
 * @returns the text, `null` when it says nothing, `undefined` when it is wrong
 */
function readNothingOrText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'string' ? value : undefined;
}

/**
 * A status of the core, when the value is one.
 *
 * The same rule as the text: an absent status and a `null` status are both
 * "no status", and a status the core does not know is a value the page
 * cannot read.
 *
 * @param value the value to look at
 * @returns the status, `null` when there is none, `undefined` when it is wrong
 */
function readNothingOrStatus(value: unknown): PullRequestStatus | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return isStatus(value) ? value : undefined;
}

/**
 * Whether a value is an outcome of the core.
 *
 * @param value the value to look at
 * @returns whether the core knows it
 */
function isOutcome(value: unknown): value is CheckOutcome {
  return typeof value === 'string' && (CHECK_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Whether a value is a status of the core.
 *
 * @param value the value to look at
 * @returns whether the core knows it
 */
function isStatus(value: unknown): value is PullRequestStatus {
  return (
    typeof value === 'string' && (PULL_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Whether a value is a status of a degraded check.
 *
 * The list is the **core's own**: it is the same list the check writes its
 * degradations from, so a status that was added to the core is accepted here
 * as well — a page that refused it would turn every panel and every card
 * into "the app could not answer" the day the core grew.
 *
 * @param value the value to look at
 * @returns whether the core knows it
 */
function isDegradedStatus(value: unknown): value is DegradedStatus {
  return (
    typeof value === 'string' && (DEGRADED_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Whether a value is a list of sentences.
 *
 * @param value the value to look at
 * @returns whether every entry of it is a sentence
 */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * Reads the list of what a run could not tell.
 *
 * An absent list and a `null` list say the same thing — the run could not
 * tell nothing — so they are the empty list, the way an absent commit and an
 * absent status are nothing. A list that is not a list is a value the page
 * cannot read, and it is refused.
 *
 * @param value the value to look at
 * @returns the list, or `null` when it is not one the page can read
 */
function readDegradations(value: unknown): Degradation[] | null {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const degradations: Degradation[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      return null;
    }
    if (!isDegradedStatus(entry.status)) {
      return null;
    }
    if (typeof entry.reason !== 'string') {
      return null;
    }
    degradations.push({ status: entry.status, reason: entry.reason });
  }
  return degradations;
}

/**
 * Whether a value is an object.
 *
 * @param value the value to look at
 * @returns whether it is an object and not an array
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
