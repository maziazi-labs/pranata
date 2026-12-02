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
 *   writes the state when the check decided something.
 *
 * The two paths are told apart by the request, and the write path is the
 * careful one:
 *
 * - **The pull request comes from the server's own context.** The words of
 *   the page are a fallback for the **read**: a page that cannot read its
 *   context may still ask about a pull request. A write is different — it
 *   spends a credit and it writes down what the check found — so it is only
 *   made for a pull request the server itself knows.
 * - **The action that was pressed has to be the panel's own.** A request
 *   that names another action is refused: the page names the action it
 *   pressed, and a name the app does not know is not a press of its button.
 *
 * Neither definition throws. A panel that cannot answer says so in a
 * sentence rather than showing an error to the developer, and a run that
 * falls over does not take the state the pull request had with it: the state
 * is read again, and the failure is said beside it. A press that could not
 * be attributed to a pull request the server knows does not take it either:
 * the state is read again through the same target the read path used, and
 * the sentence that says the run did not happen is said beside it.
 */

import Resolver from '@forge/resolver';

import type { PanelAnswer } from '../../core/checkPanel';
import {
  isPanelPressAction,
  readPanelAction,
  readPanelContextTarget,
} from '../../core/panelContext';
import type { PanelPayload } from '../../core/panelContext';
import { failedRunAnswer, panelTargetOf, pressScopeOf, readPanelAnswer, runCheckNow } from './panel';
import {
  PANEL_BADGE_UNKNOWN,
  REASON_MERGE_STATE_UNREADABLE,
  REASON_PANEL_NO_TARGET,
  REASON_PANEL_RUN_FAILED,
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
    return noTargetAnswer();
  }
  try {
    return await readPanelAnswer(target);
  } catch (error) {
    // The read fell over in a way nobody planned for. Nothing is written —
    // the read never writes — and the panel says that the app could not read
    // what it remembers about this pull request.
    console.warn(`pranata: the check panel could not read the state: ${messageOf(error)}`);
    return unreadableStateAnswer();
  }
});

/**
 * Runs the check of a pull request, because a person pressed the button.
 *
 * The scope comes from the request: a request that names no pressed action
 * is refused before anything is run, and the panel says that the run could
 * not be answered.
 *
 * A press that could not be made — a request that names no button, or a
 * context that names no pull request the server knows — runs nothing and
 * writes nothing, and it does not take the state of the pull request with
 * it: the state is read again and shown beside the sentence that says the
 * run did not happen.
 */
resolver.define<PanelPayload, PanelAnswer>('runCheckNow', async (request) => {
  // The action that was pressed has to be one of the panel's own buttons,
  // and the closed set of them lives in the core — the store that hands out
  // the scope of a press reads the same set, so the two cannot drift apart:
  // a button that was added to the set is accepted here as well.
  const action = readPanelAction(request.payload);
  if (action === null || !isPanelPressAction(action)) {
    // The request names no action of the panel: nothing was pressed, and
    // the run is not made. The state the pull request has is still the
    // state it has.
    return failedPressAnswer(request.payload, request.context);
  }
  // The write path names the pull request from the server's own context.
  // The words of the page may name another pull request, and a write is
  // not made for a pull request the server does not know.
  const target = readPanelContextTarget(request.context);
  if (target === null) {
    // The press could not be attributed to a pull request the server knows:
    // no run is made and nothing is written. The state the panel was
    // showing is still the state the pull request has — it is read again
    // through the same target the read path used — and the sentence that
    // says the run did not happen is said beside it.
    return failedPressAnswer(request.payload, request.context);
  }
  try {
    const scope = pressScopeOf(request);
    return await runCheckNow(target, scope);
  } catch (error) {
    // The press was refused, or the run fell over in a way it did not plan
    // for. Nothing is written, and the state the pull request had is still
    // the state it has: it is read again and shown beside the failure.
    console.warn(`pranata: the check panel could not run the check: ${messageOf(error)}`);
    return failedPressAnswer(request.payload, request.context);
  }
});

export const handler = resolver.getDefinitions();

/**
 * What the panel shows when a press did not happen.
 *
 * The state the panel was showing is still the state the pull request has:
 * it is read again through the **same target the read path used** — the
 * server's own context first, the words of the page as a fallback — and the
 * sentence that says the run did not happen is said beside it. A press that
 * could not be made never takes the state of the pull request with it: the
 * panel keeps what it had, and says that the run they asked for did not
 * happen.
 *
 * @param payload what the page sent
 * @param context the context the platform delivered
 * @returns what the panel shows, and what the run could not tell
 */
async function failedPressAnswer(payload: unknown, context: unknown): Promise<PanelAnswer> {
  const target = panelTargetOf(payload, context);
  if (target === null) {
    // Nothing names a pull request at all: there is no state to keep, and
    // the panel says both things — that it could not tell which pull
    // request it is about, and that the run did not happen.
    return {
      view: {
        outcome: 'unknown',
        badge: PANEL_BADGE_UNKNOWN,
        headline: REASON_PANEL_NO_TARGET,
        failures: [],
        checkedAt: null,
        status: null,
      },
      degradations: [{ status: 'unknown', reason: REASON_PANEL_RUN_FAILED }],
    };
  }
  return failedRunAnswer(target);
}

/**
 * What the panel shows when it could not tell which pull request it is about.
 *
 * @returns the answer of a panel that knows nothing
 */
function noTargetAnswer(): PanelAnswer {
  return {
    view: {
      outcome: 'unknown',
      badge: PANEL_BADGE_UNKNOWN,
      headline: REASON_PANEL_NO_TARGET,
      failures: [],
      checkedAt: null,
      status: null,
    },
    degradations: [],
  };
}

/**
 * What the panel shows when the state could not be read.
 *
 * @returns the answer of a panel that could not read what it remembers
 */
function unreadableStateAnswer(): PanelAnswer {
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
