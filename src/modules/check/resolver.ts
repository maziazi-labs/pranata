/**
 * The resolver of the Check panel.
 *
 * Two definitions, and the difference between them is the whole design:
 *
 * - `getCheckStatus` **reads.** It reads the state the check wrote and it
 *   writes nothing: no key, no claim, no model. Rendering the panel or the
 *   card goes through this definition and through nothing else.
 * - `runCheckNow` **writes**, because a person pressed a button. It runs
 *   the check again, it ignores the cooldown of the burst of pushes, and it
 *   writes the state when the check decided something. The request has to
 *   name the action that was pressed, and a request that names none is
 *   refused: a panel that renders is not a person asking.
 *
 * Neither definition throws. A panel that cannot answer says so in a
 * sentence rather than showing an error to the developer.
 */

import Resolver from '@forge/resolver';

import type { PanelAnswer } from '../../core/checkPanel';
import type { PanelPayload } from '../../core/panelContext';
import { panelTargetOf, pressScopeOf, readPanelAnswer, runCheckNow } from './panel';
import {
  PANEL_BADGE_UNKNOWN,
  REASON_MERGE_STATE_UNREADABLE,
} from './reasons';

const resolver = new Resolver();

/**
 * Reads what the check wrote about a pull request.
 *
 * The pull request is the one the **server** knows: the context of the
 * platform names the pull request the panel was opened for, and the words
 * of the page are only a fallback.
 */
resolver.define<PanelPayload, PanelAnswer>('getCheckStatus', async ({ payload, context }) => {
  const target = panelTargetOf(payload, context);
  if (target === null) {
    return unknownAnswer();
  }
  return readPanelAnswer(target);
});

/**
 * Runs the check of a pull request, because a person pressed the button.
 *
 * The scope comes from the request: a request that names no pressed action
 * is refused before anything is run, and the panel says that it could not
 * tell which pull request it is about.
 */
resolver.define<PanelPayload, PanelAnswer>('runCheckNow', async (request) => {
  const target = panelTargetOf(request.payload, request.context);
  if (target === null) {
    return unknownAnswer();
  }
  try {
    const scope = pressScopeOf(request);
    return await runCheckNow(target, scope);
  } catch (error) {
    // The press was refused, or the run fell over in a way it did not plan
    // for. Nothing is written, and the panel says that it could not tell.
    console.warn(`pranata: the check panel could not run the check: ${messageOf(error)}`);
    return unknownAnswer();
  }
});

export const handler = resolver.getDefinitions();

/**
 * What the panel shows when it could not tell which pull request it is about.
 *
 * @returns the answer of a panel that knows nothing
 */
function unknownAnswer(): PanelAnswer {
  return {
    view: {
      outcome: 'unknown',
      badge: PANEL_BADGE_UNKNOWN,
      headline: REASON_MERGE_STATE_UNREADABLE,
      failures: [],
      checkedAt: null,
      status: null,
    },
    degradations: [],
  };
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
