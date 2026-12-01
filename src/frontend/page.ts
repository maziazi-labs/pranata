/**
 * What a page of the Check module is showing.
 *
 * The pages of the panel and of the card are the same page with a different
 * length: the panel says more, the card says less, and both of them say it
 * about the state the server read. The **decision** of what a page shows is
 * here, away from the page, so that it can be tested without a browser and
 * so that the two pages cannot drift apart.
 *
 * The stages are the four things that can happen to a page:
 *
 * - **no-target** — the page could not tell which pull request it is about.
 * - **waiting** — the page is still asking the server.
 * - **failed** — the server could not answer, and the page says so.
 * - **showing** — the page shows what the server answered.
 *
 * A page that failed is not a page that knows nothing: it knows the pull
 * request and it could not read what the app remembers about it. The two
 * sentences are different, and the pages keep them apart.
 */

import type { PanelAnswer } from '../core/checkPanel';
import { REASON_MERGE_STATE_UNREADABLE, REASON_PANEL_NO_TARGET } from '../modules/check/reasons';

/** What a page is showing. */
export type PageStage =
  /** The page could not tell which pull request it is about. */
  | 'no-target'
  /** The page is still asking the server. */
  | 'waiting'
  /** The server could not answer. */
  | 'failed'
  /** The page shows what the server answered. */
  | 'showing';

/** What the page knows so far. */
export interface PageInput {
  /** Whether the page knows which pull request it is about. */
  hasTarget: boolean;
  /** The answer of the server, when it came. */
  answer: PanelAnswer | null;
  /** Whether the read of the server failed. */
  failed: boolean;
}

/**
 * The stage a page is in.
 *
 * @param input what the page knows so far
 * @returns the stage the page is in
 */
export function stageOf(input: PageInput): PageStage {
  if (!input.hasTarget) {
    return 'no-target';
  }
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
    case 'no-target':
      return REASON_PANEL_NO_TARGET;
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
