/**
 * The resolver of the Check panel.
 *
 * Two definitions of the Check module, and the difference between them is
 * the whole design:
 *
 * - `getCheckStatus` **reads.** It reads the state the check wrote and it
 *   writes nothing: no key, no claim, no model. Rendering the panel or the
 *   card goes through this definition and through nothing else.
 * - `runCheckNow` **writes**, because a person pressed a button. It runs
 *   the check again, it ignores the cooldown of the burst of pushes, and it
 *   writes the state when the check decided something.
 *
 * The handler the panel invokes is the union of these two definitions and
 * the three of the forget surface (`../trace/resolver.ts`): a panel is bound
 * to one resolver function, and the forget surface of the panel is served by
 * the same function as the check it sits beside.
 *
 * The two paths are told apart by the request, and the write path is the
 * careful one:
 *
 * - **The pull request comes from the server's own context.** The words of
 *   the page are **not** a fallback, for the read as well as for the write:
 *   the page is not trusted to name a pull request, and a pull request named
 *   by the page would be one the app reads for a person who may not read it
 *   (ECOHELP-195876).
 * - **The person is asked before anything is read.** The app holds the
 *   site's own read permission, so a read made as the app would answer
 *   "yes" to everybody. The platform's own read of the pull request, made
 *   **as the person**, is the only proof of permission there is.
 * - **The action that was pressed has to be the panel's own.** A request
 *   that names another action is refused: the page names the action it
 *   pressed, and a name the app does not know is not a press of its button.
 *
 * Neither definition throws, and neither of them holds a catch of its own:
 * the **module** is the one that holds the failures it knows about. A store
 * that fell over is a read that could not be made, and a run that fell over
 * is said beside the state the pull request still has — so a panel that
 * cannot answer says so in a sentence rather than showing an error to the
 * developer, and a run that falls over does not take the state the pull
 * request had with it: the state is read again, and the failure is said
 * beside it. A press that could not be attributed to a pull request the
 * server knows does not take it either: the state is read again through the
 * same target the read path used, and the sentence that says the run did
 * not happen is said beside it.
 *
 * A catch around a call that cannot fail is a path nobody walks, and the
 * guards above already refuse every request the app may not answer: the
 * action that was pressed is read with the core's own reader and refused
 * against the core's own closed set — the very set the store that hands out
 * the scope of a press reads — and the pull request of a write comes from the
 * server's own context. What is left cannot fall over.
 */

import Resolver from '@forge/resolver';

import type { PanelAnswer } from '../../../../../src/core/checkPanel';
import {
  isPanelPressAction,
  readPanelAction,
  readPanelContextTarget,
  readPanelWorkspace,
} from '../../../../../src/core/panelContext';
import type { PanelPayload } from '../../../../../src/core/panelContext';
import { readAccessOf } from '../readAccess';
import type { PullRequestAccess } from '../readAccess';
import {
  failedPressWithoutTarget,
  failedRunAnswer,
  noTargetAnswer,
  pressScopeOf,
  readPanelAnswer,
  runCheckNow,
} from './panel';
import { PANEL_BADGE_UNKNOWN, REASON_PANEL_REFUSED, REASON_PANEL_RUN_FAILED, REASON_PANEL_UNVERIFIED } from './reasons';
import { defineForgetSurface } from '../trace/resolver';

const resolver = new Resolver();

/**
 * Reads what the check wrote about a pull request.
 *
 * The pull request is the one the **server** knows: the context of the
 * platform names the pull request the panel was opened for. The words of the
 * page are **not** a fallback here — the page is not trusted to name a pull
 * request, and a target that came from it would be a target the app reads
 * for a person who may not read it (ECOHELP-195876).
 *
 * The person is asked before anything is read: the app holds the site's own
 * read permission, so only the platform's read **as the person** says whether
 * this person may see this pull request.
 *
 * The read is held by the module: a store that fell over is a read that could
 * not be made, and the module answers with the sentence that says the
 * app could not read what it remembers.
 */
resolver.define<PanelPayload, PanelAnswer>('getCheckStatus', async ({ context }) => {
  const target = readPanelContextTarget(context);
  if (target === null) {
    return noTargetAnswer();
  }
  const access = await readAccessOf(target.repoUuid, target.prId, readPanelWorkspace(context) ?? undefined);
  if (access !== 'allowed') {
    return refusedAnswer(access);
  }
  return readPanelAnswer(target);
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
 *
 * The run itself is held by the module: a run that fell over in a way
 * nobody planned for is said beside the state the pull request still has.
 */
resolver.define<PanelPayload, PanelAnswer>('runCheckNow', async (request) => {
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
    return failedPressAnswer(request.context);
  }
  // The person is asked before anything is read and before the run: a run
  // spends a credit and writes down what the check found, and the state of
  // a pull request the person may not read is not read for them at all.
  const access = await readAccessOf(target.repoUuid, target.prId, readPanelWorkspace(request.context) ?? undefined);
  if (access !== 'allowed') {
    return refusedAnswer(access, true);
  }
  // The action that was pressed has to be one of the panel's own buttons,
  // and the closed set of them lives in the core — the store that hands out
  // the scope of a press reads the same set, so the two cannot drift apart:
  // a button that was added to the set is accepted here as well.
  const action = readPanelAction(request.payload);
  if (action === null || !isPanelPressAction(action)) {
    // The request names no action of the panel: nothing was pressed, and
    // the run is not made. The state the pull request has is still the
    // state it has.
    return failedPressAnswer(request.context);
  }
  const scope = pressScopeOf(request);
  return runCheckNow(target, scope);
});

/**
 * The definitions the panel may invoke.
 *
 * The panel is bound to one resolver function, so the forget surface of the
 * Trace module registers its definitions on this same resolver before the
 * handler is taken. A second function would be a definition nothing could
 * reach, and a spread of the other module's handler would be an object, not
 * a function — `getDefinitions()` answers a function, and spreading a
 * function gives none of its definitions.
 */
defineForgetSurface(resolver);

export const handler = resolver.getDefinitions();


/**
 * What the panel shows when a press did not happen.
 *
 * The state the pull request was showing is still the state the pull request
 * has: it is read again through the **same target the read path used** — the
 * server's own context — and the sentence that says the run did not happen
 * is said beside it. A press that could not be made never takes the state of
 * the pull request with it: the panel keeps what it had, and says that the
 * run they asked for did not happen.
 *
 * The state is read here only after the person was asked whether they may
 * read the pull request: the caller asks first, and a press that could not be
 * made is answered beside the state of a pull request the person may read.
 *
 * @param context the context the platform delivered
 * @returns what the panel shows, and what the run could not tell
 */
async function failedPressAnswer(context: unknown): Promise<PanelAnswer> {
  const target = readPanelContextTarget(context);
  if (target === null) {
    // Nothing names a pull request at all: there is no state to keep, and the
    // panel says both things — that it could not tell which pull
    // request it is about, and that the run did not happen.
    return failedPressWithoutTarget();
  }
  return failedRunAnswer(target);
}

/**
 * What the panel shows when the person may not read the pull request.
 *
 * The pull request is not read at all: the state of a pull request the person
 * may not see is not read for them, and the answer says why in one sentence
 * that names neither the pull request nor the cause of the refusal.
 *
 * @param access what the app could learn about the person's access
 * @param pressed whether a button was pressed, and the run did not happen
 * @returns what the panel shows
 */
function refusedAnswer(access: PullRequestAccess, pressed: boolean = false): PanelAnswer {
  const reason = access === 'refused' ? REASON_PANEL_REFUSED : REASON_PANEL_UNVERIFIED;
  const degradations = pressed
    ? [
        { status: 'unknown' as const, reason },
        { status: 'unknown' as const, reason: REASON_PANEL_RUN_FAILED },
      ]
    : [{ status: 'unknown' as const, reason }];
  return {
    view: {
      outcome: 'unknown',
      badge: PANEL_BADGE_UNKNOWN,
      headline: reason,
      failures: [],
      checkedAt: null,
      status: null,
    },
    degradations,
  };
}
