/**
 * The panel of the Check module.
 *
 * The panel is the surface a developer reads about a pull request, and it
 * has one rule above the others: **it reads.** Rendering the panel or the
 * card writes nothing to the store — the check writes, and the panel only
 * shows what the check wrote. The one path that writes is the button a
 * person presses, and it is a different path: a different definition, a
 * different scope, and a run that asks the model again.
 *
 * The rules of what the panel says live in `src/core/checkPanel.ts`, and the
 * sentences it says it with live in `./reasons.ts`. This file is the I/O in
 * between: it reads the state, runs the check when a person asks for it,
 * and puts the two together.
 */

import { decidePanel } from '../../../../../src/core/checkPanel';
import type { PanelAnswer, PanelDecision, PanelStateRead, PanelView } from '../../../../../src/core/checkPanel';
import { readPanelContextTarget, readPanelPayloadTarget } from '../../../../../src/core/panelContext';
import type { PanelTarget } from '../../../../../src/core/panelContext';
import { pressScope, readOpenPrIndexState, readPrState } from '../../../../../src/data/kvsStore';
import { repositoryRefOf } from '../../api/repositoryRef';
import type { PressScope } from '../../../../../src/data/kvsStore';
import { runCheck } from './pipeline';
import type { CheckRunResult } from './pipeline';
import type { Degradation } from '../../../../../src/core/types';
import {
  PANEL_BADGE_BEHIND_MAIN,
  PANEL_BADGE_CHECKED_WITH_GAPS,
  PANEL_BADGE_CLEARED,
  PANEL_BADGE_HOLDING,
  PANEL_BADGE_MERGED,
  PANEL_BADGE_NOT_CHECKED,
  PANEL_BADGE_SENT_BACK,
  PANEL_BADGE_UNKNOWN,
  REASON_MERGE_ALREADY_MERGED,
  REASON_MERGE_BEHIND_MAIN,
  REASON_MERGE_NOT_CHECKED,
  REASON_MERGE_SENT_BACK,
  REASON_MERGE_STATE_UNREADABLE,
  REASON_PANEL_CLEARED,
  REASON_PANEL_GAPS,
  REASON_PANEL_NO_TARGET,
  REASON_PANEL_RUN_FAILED,
  REASON_PANEL_WATCH_BLIND,
  checkedAtSentence,
  panelHoldingHeadline,
} from './reasons';

/**
 * How long the panel waits for the store before it answers without it.
 *
 * The panel is not on the merge path, so nothing here stops a merge — but a
 * panel that waits forever is a panel that never says anything. Ten seconds
 * is far above what the store takes (about a second in the measurement of
 * the recon), and a read that gave up is `unavailable`: the panel says that
 * it could not read what it remembers.
 */
const READ_BUDGET_MS = 10_000;

/**
 * The pull request the panel is about.
 *
 * What the **server** knows wins: the context of the platform names the
 * pull request the panel was opened for, and the page's own words are only a
 * fallback for a page that could not read its context.
 *
 * @param payload what the page sent
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when neither names one
 */
export function panelTargetOf(payload: unknown, context: unknown): PanelTarget | null {
  return readPanelContextTarget(context) ?? readPanelPayloadTarget(payload);
}

/**
 * Reads the panel of one pull request.
 *
 * The read is a read: nothing is written, and no model is asked. What the
 * panel shows is what the check wrote when it last decided something.
 *
 * This function does not throw: a store that fell over is a read that could
 * not be made, and the panel says that it could not read what it remembers.
 *
 * @param target the pull request the panel is about
 * @returns what the panel shows
 */
export async function readPanelAnswer(target: PanelTarget): Promise<PanelAnswer> {
  const read = await readStateWithDeadline(target.repoUuid, target.prId);
  const watch = await readWatchDegradation();
  return { view: toPanelView(read), degradations: watch === null ? [] : [watch] };
}

/**
 * What the panel says about the Watch module, when the Watch module could
 * not compare the open pull requests.
 *
 * The state is in the store, and the store is where the Watch module leaves
 * what it knows: the panel reads it, and it says so next to the standing of
 * the pull request. A state that cannot be read is no state — the panel then
 * says nothing about the Watch module rather than something it does not
 * know.
 *
 * @returns the degradation, or `null` when there is nothing to say
 */
async function readWatchDegradation(): Promise<Degradation | null> {
  const state = await readOpenPrIndexState();
  if (state === null || state.complete) {
    return null;
  }
  return { status: 'unknown', reason: REASON_PANEL_WATCH_BLIND };
}

/**
 * What the panel shows when it knows nothing about the pull request.
 *
 * The badge and the headline of this answer are chosen **here**, with the
 * rest of them: the module that shows the panel owns every word a person
 * reads about a pull request, so that no caller can hold a second copy of
 * the badge of a state that is not there.
 *
 * @returns what the panel shows when nothing names a pull request
 */
export function noTargetAnswer(): PanelAnswer {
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
 * What the panel shows when a press could not be made and nothing names a
 * pull request.
 *
 * There is no state to keep — there is no pull request — and the panel says
 * both things: that it could not tell which pull request it is about, and
 * that the run the person asked for did not happen.
 *
 * @returns what the panel shows when a press named no pull request
 */
export function failedPressWithoutTarget(): PanelAnswer {
  const answer = noTargetAnswer();
  return {
    view: answer.view,
    degradations: [{ status: 'unknown', reason: REASON_PANEL_RUN_FAILED }],
  };
}

/**
 * Runs the check of a pull request, because a person asked for it.
 *
 * The run ignores the cooldown of the burst of pushes: the person asking is
 * waiting for a fresh answer. It does not ignore the cache of the audit — a
 * diff that was already answered is answered — and it writes the state only
 * when the check decided something, exactly as the trigger does.
 *
 * The scope is the press of the button: a person asking, not an event. The
 * index of the open pull requests is written by events alone, so a run from
 * the panel does not touch it.
 *
 * A run that falls over is caught **here**, and only here: the state the
 * pull request had is still the state it has, and the panel shows it beside
 * the sentence that says the run did not happen. The resolver asks the
 * module and holds no catch of its own — the panel is the one that knows
 * what a failure of a run looks like.
 *
 * @param target the pull request the panel is about
 * @param scope the scope the writes happen under
 * @returns what the panel shows, and what the run could not tell
 */
export async function runCheckNow(
  target: PanelTarget,
  scope: PressScope,
): Promise<PanelAnswer> {
  let result: CheckRunResult;
  try {
    result = await runCheck({
      // The workspace comes with the target: the platform answers a
      // repository under its workspace and its slug and never under the
      // repository alone, and the panel knows the workspace of the site it
      // is on.
      repository: repositoryRefOf(target.repoUuid, { workspace: target.workspace }),
      pr: { repoUuid: target.repoUuid, prId: target.prId },
      scope,
      bypassCooldown: true,
    });
  } catch (error) {
    // The run fell over in a way nobody planned for. Nothing was written —
    // the run never got that far — and the state the pull request had is
    // still the state it has: the panel shows it beside the sentence that
    // says the run did not happen.
    console.warn(`pranata: the check panel could not run the check: ${messageOf(error)}`);
    return failedRunAnswer(target);
  }

  // The state is read again, because the run may have written it: the panel
  // shows what the store holds now, not what it held before.
  const read = await readStateWithDeadline(target.repoUuid, target.prId);
  const watch = await readWatchDegradation();
  return {
    view: toPanelView(read),
    degradations: watch === null ? result.degradations : [...result.degradations, watch],
  };
}

/**
 * What the panel shows when a run could not be answered.
 *
 * The state the pull request had is still the state it has: a run that fell
 * over does not take it away. The state is read again and shown, and the
 * failure is said beside it — so a person sees the standing of the pull
 * request **and** the fact that the run they asked for did not happen.
 *
 * @param target the pull request the panel is about
 * @returns what the panel shows, and what the run could not tell
 */
export async function failedRunAnswer(target: PanelTarget): Promise<PanelAnswer> {
  const read = await readStateWithDeadline(target.repoUuid, target.prId);
  return {
    view: toPanelView(read),
    degradations: [{ status: 'unknown', reason: REASON_PANEL_RUN_FAILED }],
  };
}

/**
 * The scope of a button somebody pressed.
 *
 * The request has to name the action that was pressed. A request that names
 * none is refused: a panel that renders is not a person asking, and the
 * write path may not be reached by accident.
 *
 * @param request the request the platform delivered
 * @returns the scope of the press
 */
export function pressScopeOf(request: unknown): PressScope {
  return pressScope(request);
}

/**
 * The state of the pull request, read within a deadline.
 *
 * A store that does not answer in time is given up on, and a store that
 * throws is given up on as well: a store that could not be reached is
 * `unavailable`, and the panel says that it could not read what it
 * remembers. Neither of them throws out of this function — the module holds
 * the failures it knows about, and the resolver asks it for nothing else.
 *
 * @param repoUuid the repository the pull request belongs to
 * @param prId the number of the pull request
 * @returns what the store answered, or `unavailable` when it did not answer in time or fell over
 */
async function readStateWithDeadline(
  repoUuid: string,
  prId: number,
): Promise<PanelStateRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<PanelStateRead>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'unavailable', reason: 'the store did not answer in time' });
    }, READ_BUDGET_MS);
  });
  try {
    return await Promise.race([readPrState(repoUuid, prId), gaveUp]);
  } catch (error) {
    // The store threw instead of answering. The panel gives up on that read
    // the same way it gives up on a read that never answers: the state
    // could not be read, and the panel says so rather than falling over —
    // a store that throws is a store that could not be reached.
    return { kind: 'unavailable', reason: messageOf(error) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

/**
 * What the panel shows, from what the store answered.
 *
 * The rules are the core's, and the sentences are the module's: the badge
 * says where the pull request stands, and the headline says it in a
 * sentence a person reads.
 *
 * @param read what the store answered
 * @returns what the panel shows
 */
export function toPanelView(read: PanelStateRead): PanelView {
  const decision = decidePanel(read);
  const words = wordsOf(decision);
  return {
    outcome: decision.outcome,
    badge: words.badge,
    headline: words.headline,
    failures: decision.failures,
    checkedAt: checkedAtOf(read),
    status: decision.status,
  };
}

/**
 * The badge and the headline of a decision.
 *
 * The switch names every status the state may hold, and the compiler
 * refuses a status it does not know: a status that grows cannot leave the
 * panel without a badge and a sentence. A state that could not be read holds
 * no status, and the outcome says whether it is a state nobody checked yet
 * or a state the app could not read.
 *
 * @param decision what the panel concluded
 * @returns the badge and the headline
 */
function wordsOf(decision: PanelDecision): { badge: string; headline: string } {
  switch (decision.status) {
    case 'NEEDS_FIX':
      return { badge: PANEL_BADGE_HOLDING, headline: panelHoldingHeadline(decision.fixCount) };
    case 'READY_FOR_LEAD':
      return { badge: PANEL_BADGE_CLEARED, headline: REASON_PANEL_CLEARED };
    case 'CHECKED_WITH_GAPS':
      return { badge: PANEL_BADGE_CHECKED_WITH_GAPS, headline: REASON_PANEL_GAPS };
    case 'RETURNED_FOR_FIX':
      return { badge: PANEL_BADGE_SENT_BACK, headline: REASON_MERGE_SENT_BACK };
    case 'OUTDATED_WITH_MAIN':
      return { badge: PANEL_BADGE_BEHIND_MAIN, headline: REASON_MERGE_BEHIND_MAIN };
    case 'MERGED':
      return { badge: PANEL_BADGE_MERGED, headline: REASON_MERGE_ALREADY_MERGED };
    case null:
      return decision.outcome === 'unknown'
        ? { badge: PANEL_BADGE_UNKNOWN, headline: REASON_MERGE_STATE_UNREADABLE }
        : { badge: PANEL_BADGE_NOT_CHECKED, headline: REASON_MERGE_NOT_CHECKED };
    default:
      return assertNever(decision.status);
  }
}

/**
 * The sentence that names the commit the state was reached at.
 *
 * @param read what the store answered
 * @returns the sentence, or `null` when there was no state to name
 */
function checkedAtOf(read: PanelStateRead): string | null {
  if (read.kind !== 'found') {
    return null;
  }
  return checkedAtSentence(read.state.commitSha);
}

/**
 * The proof that an outcome without a sentence is a mistake.
 *
 * @param value the outcome the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the check panel does not know the outcome ${String(value)}`);
}
