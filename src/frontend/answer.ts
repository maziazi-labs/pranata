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

import type { PanelAnswer } from '../core/checkPanel';
import { CHECK_OUTCOMES, PULL_REQUEST_STATUSES } from '../core/types';

/**
 * The answer of the server, when there is one the page can show.
 *
 * @param response what the page received
 * @returns the answer, or `null` when the response is not one
 */
export function answerOf(response: unknown): PanelAnswer | null {
  if (!isRecord(response)) {
    return null;
  }
  if ('body' in response) {
    return isAnswer(response.body) ? response.body : null;
  }
  return isAnswer(response) ? response : null;
}

/**
 * Whether a value is an answer of the panel.
 *
 * Every field the page reads is **checked**, and not asserted: the page
 * reads `view.failures.length` and maps `degradations` without a guard of
 * its own, so an answer that arrived half-formed would throw inside the
 * render — and a page that throws shows nothing at all, instead of the
 * sentence that says the app could not answer.
 *
 * @param value the value to look at
 * @returns whether it is an answer the page can show
 */
function isAnswer(value: unknown): value is PanelAnswer {
  if (!isRecord(value)) {
    return false;
  }
  const view = value.view;
  if (!isRecord(view)) {
    return false;
  }
  if (!isOutcome(view.outcome)) {
    return false;
  }
  if (typeof view.badge !== 'string') {
    return false;
  }
  if (typeof view.headline !== 'string') {
    return false;
  }
  if (!isStringArray(view.failures)) {
    return false;
  }
  if (view.checkedAt !== null && typeof view.checkedAt !== 'string') {
    return false;
  }
  if (view.status !== null && !isStatus(view.status)) {
    return false;
  }
  return isDegradations(value.degradations);
}

/**
 * Whether a value is an outcome of the core.
 *
 * @param value the value to look at
 * @returns whether the core knows it
 */
function isOutcome(value: unknown): boolean {
  return typeof value === 'string' && (CHECK_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Whether a value is a status of the core.
 *
 * @param value the value to look at
 * @returns whether the core knows it
 */
function isStatus(value: unknown): boolean {
  return typeof value === 'string' && (PULL_REQUEST_STATUSES as readonly string[]).includes(value);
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
 * Whether a value is the list of what a run could not tell.
 *
 * @param value the value to look at
 * @returns whether every entry of it is a degradation
 */
function isDegradations(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((entry) => {
    if (!isRecord(entry)) {
      return false;
    }
    if (entry.status !== 'unknown' && entry.status !== 'skipped') {
      return false;
    }
    return typeof entry.reason === 'string';
  });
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
