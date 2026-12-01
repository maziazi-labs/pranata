/**
 * What the card of a pull request shows.
 *
 * The card is the **short form** of the panel: the badge and the headline,
 * and nothing else. A person reads it while they scan a list of pull
 * requests, so it does not list the things to fix and it does not hold a
 * button.
 *
 * The content is decided here, away from the page, so that the rule can be
 * held by a test: what the card shows is exactly these two words and
 * nothing else.
 */

import type { PanelAnswer } from '../core/checkPanel';

/** What the card shows. */
export interface CardContent {
  /** The short word that says where the pull request stands. */
  badge: string;
  /** The sentence the card shows under the badge. */
  headline: string;
}

/**
 * What the card shows about a pull request.
 *
 * @param answer the answer of the server, when it came
 * @returns the two words the card shows, or `null` when there is no answer
 */
export function cardContentOf(answer: PanelAnswer | null): CardContent | null {
  if (answer === null) {
    return null;
  }
  return { badge: answer.view.badge, headline: answer.view.headline };
}
