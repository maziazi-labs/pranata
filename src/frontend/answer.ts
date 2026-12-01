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
  return typeof view.outcome === 'string' && typeof view.badge === 'string';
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
