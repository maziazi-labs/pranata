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

import type { PanelAnswer } from '../../../../src/core/checkPanel';
import type { CheckOutcome } from '../../../../src/core/types';
import type { ForgetSurfaceView } from '../../../../src/core/forgetSurface';
import { REASON_MERGE_STATE_UNREADABLE, REASON_PANEL_FIRST_RUN } from '../modules/check/reasons';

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
 * What a load of the server brought.
 *
 * The two fields are the two things a page knows after it asked: the answer
 * of the server, and whether the load failed.
 */
export interface PageLoad<T> {
  /** The answer of the server, when it came. */
  answer: T | null;
  /** Whether the load failed. */
  failed: boolean;
}

/**
 * Loads the answer of the server for a page.
 *
 * A bridge that **throws** is a bridge that could not answer: the page says
 * that it could not read what it remembers, and it shows nothing of its own.
 * An answer that came back and is not one the page can show is the same
 * thing, and nothing here throws: the page is told, and the page decides
 * what it shows.
 *
 * @param ask the question the page asks the server
 * @returns the answer of the server, and whether the load failed
 */
export async function loadAnswer<T>(ask: () => Promise<T | null>): Promise<PageLoad<T>> {
  try {
    const answer = await ask();
    return { answer, failed: answer === null };
  } catch {
    return { answer: null, failed: true };
  }
}

/** What arrived at a page. */
export type PageArrival =
  /** The answer of the read of the server. */
  | { kind: 'read'; answer: PanelAnswer | null }
  /** The answer a press brought. */
  | { kind: 'press'; answer: PanelAnswer | null };

/**
 * The slots of a page after an answer arrived.
 *
 * The two answers live in two slots, and each arrival writes its own slot:
 *
 * - A **read** writes the slot of the read. A read that arrives after a
 *   press does not erase the press — a press is a person asking, and the
 *   read that was asked before it must not overwrite what it brought.
 * - A **press** writes the slot of the press, and only when it brought an
 *   answer of its own: a press that brought none leaves the slot alone, and
 *   the state the pull request has is still the state it has.
 *
 * @param slots the slots the page holds
 * @param arrival what arrived at the page
 * @returns the slots the page holds now
 */
export function slotsAfter(slots: PageAnswers, arrival: PageArrival): PageAnswers {
  if (arrival.kind === 'read') {
    return { ...slots, read: arrival.answer };
  }
  if (arrival.answer === null) {
    return slots;
  }
  return { ...slots, press: arrival.answer };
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
 * The degradations a page shows.
 *
 * The same rule as `degradationsOf()`, and one more: **one sentence is said
 * once.** A degradation that says the same words as the failure the page
 * holds is not shown beside it — the reader would see the very same sentence
 * in two boxes, and the sentence is one.
 *
 * @param answer the answer the page shows
 * @param failure the sentence of the failure the page holds, when it holds one
 * @returns the things the run could not tell, in the order the server named them
 */
export function degradationsToShow(
  answer: PanelAnswer | null,
  failure: string | null,
): PanelAnswer['degradations'] {
  const said = new Set<string>();
  return degradationsOf(answer).filter((degradation) => {
    // The sentence the page already says on its own is not said beside it.
    if (degradation.reason === failure) {
      return false;
    }
    // And a sentence the answer names twice is said once.
    if (said.has(degradation.reason)) {
      return false;
    }
    said.add(degradation.reason);
    return true;
  });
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
 * The sentence a page shows the **first** time it meets a pull request.
 *
 * A page whose pull request the app has never checked shows a badge that
 * says so and nothing else — true, and useless to a person who has just
 * installed the app and does not know that a check starts on its own.
 *
 * The sentence is written for exactly that person, and it is shown **beside**
 * the badge rather than instead of it: the state is still "not checked", and
 * the sentence says what will change it. It is not shown on a refusal, a hold
 * or a clearance, because those already say what happened and advice on top
 * of them would be noise.
 *
 * @param answer the answer the page shows
 * @returns the sentence, or `null` when the page has nothing to explain
 */
export function firstRunOf(answer: PanelAnswer | null): string | null {
  const view = answer?.view ?? null;
  if (view === null) {
    return null;
  }
  // A state nobody checked yet carries no status. A state the store could not
  // be read for is `unknown`, which is a different sentence — it is a
  // failure, and the page already says so.
  if (view.status !== null || view.outcome === 'unknown') {
    return null;
  }
  return REASON_PANEL_FIRST_RUN;
}

/**
 * The forget view after an answer arrived.
 *
 * An answer always wins: the stage the person reads is the answer's stage.
 * A press that brought no answer leaves the view alone, so a failed press
 * does not erase the proposal the person was reading.
 *
 * @param current the view the page holds
 * @param answer the view the server answered with, when it answered
 * @returns the view the page holds now
 */
export function forgetAfterAnswer(
  current: ForgetSurfaceView | null,
  answer: ForgetSurfaceView | null,
): ForgetSurfaceView | null {
  return answer ?? current;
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
