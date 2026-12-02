/**
 * What a page of the Check module is showing.
 *
 * The pages of the panel and of the card are the same page with a different
 * length: the panel says more, the card says less, and both of them say it
 * about the state the server read. The **decision** of what a page shows is
 * here, away from the page, so that it can be tested without a browser and
 * so that the two pages cannot drift apart.
 *
 * The stages are the three things that can happen to a page:
 *
 * - **waiting** — the page is still asking the server.
 * - **failed** — the server could not answer, and the page says so.
 * - **showing** — the page shows what the server answered.
 *
 * A page that failed is not a page that knows nothing: the server knew which
 * pull request the page is about, and it could not read what the app
 * remembers about it. The two sentences are different, and the pages keep
 * them apart.
 *
 * A page does **not** decide which pull request it is about. It asks the
 * server, and the server reads the context of the platform: a page that
 * could not read its own context still asks, and the sentence about a pull
 * request the panel could not tell comes back in the answer of the server.
 */

import type { PanelAnswer } from '../core/checkPanel';
import type { CheckOutcome } from '../core/types';
import { REASON_MERGE_STATE_UNREADABLE } from '../modules/check/reasons';

/** What a page is showing. */
export type PageStage =
  /** The page is still asking the server. */
  | 'waiting'
  /** The server could not answer. */
  | 'failed'
  /** The page shows what the server answered. */
  | 'showing';

/** What the page knows so far. */
export interface PageInput {
  /** The answer of the server, when it came. */
  answer: PanelAnswer | null;
  /** Whether the read of the server failed. */
  failed: boolean;
}

/** The answers a page holds. */
export interface PageAnswers {
  /** The answer of the read of the server. */
  read: PanelAnswer | null;
  /** The answer a press brought, when a person asked for one. */
  press: PanelAnswer | null;
}

/**
 * The answer a page shows.
 *
 * A press is a person asking, and its answer is the **newer** one: the read
 * that was asked before the press must not overwrite what the press brought,
 * and a read that arrives after a press must not erase the sentence that says
 * what the press could not tell. A press that brought no answer of its own
 * leaves the read alone — a run that failed does not hide the state the
 * pull request has.
 *
 * @param answers the answers the page holds
 * @returns the answer the page shows
 */
export function answerToShow(answers: PageAnswers): PanelAnswer | null {
  return answers.press ?? answers.read;
}

/**
 * What the page says about what the run could not tell.
 *
 * The degradations are read out of the answer the page shows, and the page
 * shows them **beside** the state: a run that could not tell something is
 * said out loud next to the standing of the pull request, and not instead of
 * it.
 *
 * @param answer the answer the page shows
 * @returns the things the run could not tell, in the order the server named them
 */
export function degradationsOf(answer: PanelAnswer | null): PanelAnswer['degradations'] {
  return answer?.degradations ?? [];
}

/**
 * The stage a page is in.
 *
 * @param input what the page knows so far
 * @returns the stage the page is in
 */
export function stageOf(input: PageInput): PageStage {
  if (input.answer !== null) {
    return 'showing';
  }
  if (input.failed) {
    return 'failed';
  }
  return 'waiting';
}

/**
 * The sentence a page shows when it has no view of its own.
 *
 * @param stage the stage the page is in
 * @returns the sentence, or `null` when the page shows a view
 */
export function noticeOf(stage: PageStage): string | null {
  switch (stage) {
    case 'failed':
      return REASON_MERGE_STATE_UNREADABLE;
    case 'waiting':
    case 'showing':
      return null;
    default:
      return assertNever(stage);
  }
}

/**
 * The proof that a stage without a sentence is a mistake.
 *
 * @param value the stage the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the check page does not know the stage ${String(value)}`);
}

/**
 * The colour of the badge of an outcome.
 *
 * The badge is the same badge on the panel and on the card, and it says the
 * same thing about the same state on both — so the colour is decided here,
 * once, and the two pages cannot drift apart: a hold is red, a clearance is
 * green, and the two answers that are not a pass are the two colours that
 * say so without pretending.
 *
 * @param outcome what the page concluded
 * @returns the appearance of the badge
 */
export function appearanceOf(outcome: CheckOutcome):
  | 'success'
  | 'danger'
  | 'warning'
  | 'neutral' {
  switch (outcome) {
    case 'pass':
      return 'success';
    case 'fail':
      return 'danger';
    case 'unknown':
      return 'warning';
    case 'skipped':
      return 'neutral';
    default:
      return assertNever(outcome);
  }
}
