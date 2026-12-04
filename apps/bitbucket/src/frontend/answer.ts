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

import type { PanelAnswer, PanelView } from '../../../../src/core/checkPanel';
import { isCheckOutcome, isDegradation, isPullRequestStatus, isSentence } from '../../../../src/core/guards';
import type { Degradation, PullRequestStatus } from '../../../../src/core/types';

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
 * The guards it checks with are the **core's own**: the outcome and the
 * status are vocabularies of the core, and the page asks the core whether a
 * value belongs to one of them rather than spelling the rule out here — a
 * page that were laxer than the core would show what the core refuses.
 *
 * The badge, the headline and every thing to fix are **sentences**, and the
 * core's own `isSentence` says what a sentence is: a text that is empty or
 * only spaces is refused like any other wrong field, because an empty box
 * on the screen is the failure this project cares about most.
 *
 * @param value the value to look at
 * @returns the view, or `null` when it is not one the page can show
 */
function readView(value: unknown): PanelView | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isCheckOutcome(value.outcome)) {
    return null;
  }
  if (!isSentence(value.badge)) {
    return null;
  }
  if (!isSentence(value.headline)) {
    return null;
  }
  if (!isSentenceList(value.failures)) {
    return null;
  }
  const checkedAt = readNothingOrSentence(value.checkedAt);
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
function readNothingOrSentence(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  // The sentence that names the commit is a **sentence**, and the core says
  // what a sentence is: a text that is empty or only spaces is refused like
  // any other wrong field, because an empty box on the screen is the
  // failure this project cares about most.
  return isSentence(value) ? value : undefined;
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
  return isPullRequestStatus(value) ? value : undefined;
}

/**
 * Whether a value is a list of sentences.
 *
 * Every entry of it has to be a **sentence**: an entry that is empty or only
 * spaces would render as an empty line, and the list of things to fix is
 * what a person acts on.
 *
 * @param value the value to look at
 * @returns whether every entry of it is a sentence
 */
function isSentenceList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => isSentence(entry));
}

/**
 * Reads the list of what a run could not tell.
 *
 * An absent list and a `null` list say the same thing — the run could not
 * tell nothing — so they are the empty list, the way an absent commit and an
 * absent status are nothing. A list that is not a list is a value the page
 * cannot read, and it is refused — and so is an entry the core would not
 * call a degradation.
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
    // The guard is the **core's own**: a degradation without a sentence to
    // show is a check that silently did nothing, and the core says so. The
    // page reads the rule from the core rather than spelling it out here —
    // a page that were laxer than the core would let an empty box reach
    // the screen, and the core's reason would be a sentence the page does
    // not show.
    if (!isDegradation(entry)) {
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
