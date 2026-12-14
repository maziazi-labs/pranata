/**
 * What the page of the Bug Trace panel shows, and how it holds it.
 *
 * These are the rules of the page, and they are **pure**: they hold no
 * state of their own and they read no platform. The page (the `.tsx` file
 * beside this one) draws what these rules decide, and the rules are
 * unit-tested without a tunnel, a dev site or a quota.
 *
 * The page keeps **two slots**, and the reason is the same as in the panel
 * of the Check module:
 *
 * - The **read** is what the app knows about the bug. It is shown in the
 *   slot of the read.
 * - The **press** is what a person asked for by pressing the button. It is
 *   shown in the slot of the press, and a read that arrives after the press
 *   does not erase it — a press is a person asking, and the answer of the
 *   press is what that person has to read.
 */

import type {
  BugAssignAnswer,
  BugOwnerState,
  BugTraceAnswer,
  BugTraceView,
  TriageCandidateView,
  WorkloadView,
} from '../../../../src/core/bugTrace';
import type { Degradation } from '../../../../src/core/types';
import {
  LABEL_WORKLOAD_SOURCE_TWG,
  REASON_ATTRIBUTION_SOURCE_FALLBACK,
  REASON_ATTRIBUTION_SOURCE_MODEL,
  REASON_ATTRIBUTION_SOURCE_UNKNOWN,
  REASON_BUG_PANEL_FAILED,
  REASON_RECOMMENDATION_BALANCED,
  REASON_RECOMMENDATION_NO_OTHER,
  REASON_RECOMMENDATION_TOP,
  REASON_RECOMMENDATION_UNKNOWN,
  assignButtonLabel,
} from '../modules/trace/reasons';

/**
 * The answers the page holds.
 */
export interface BugSlots {
  /** The answer of the read of the server. */
  read: BugTraceAnswer | null;
  /** The answer a press brought. */
  press: BugAssignAnswer | null;
}

/**
 * What arrived at the page.
 */
export type BugArrival =
  /** The answer of the read of the server. */
  | { kind: 'read'; answer: BugTraceAnswer | null }
  /** The answer a press brought. */
  | { kind: 'press'; answer: BugAssignAnswer | null };

/**
 * The slots of the page after an answer arrived.
 *
 * A **read** writes the slot of the read. A **press** writes the slot of
 * the press, and only when it brought an answer of its own: a press that
 * brought none leaves the slot alone, and what the app knows about the bug
 * is still what it knows.
 *
 * @param slots the slots the page holds
 * @param arrival what arrived at the page
 * @returns the slots the page holds now
 */
export function slotsAfter(slots: BugSlots, arrival: BugArrival): BugSlots {
  if (arrival.kind === 'read') {
    return { ...slots, read: arrival.answer };
  }
  if (arrival.answer === null) {
    return slots;
  }
  return { ...slots, press: arrival.answer };
}

/**
 * What a load of the server produced.
 */
export interface BugLoad<T> {
  /** The answer of the server, when it came. */
  answer: T | null;
  /** Whether the load failed. */
  failed: boolean;
}

/**
 * Loads the answer of the server for the page.
 *
 * A bridge that **throws** is a bridge that could not answer: the page says
 * that it could not read what the app remembers, and it shows nothing of
 * its own. An answer that came back and is not one the page can show is the
 * same thing, and nothing here throws: the page is told, and the page
 * decides what it shows.
 *
 * @param ask the question the page asks the server
 * @returns the answer of the server, and whether the load failed
 */
export async function loadAnswer<T>(ask: () => Promise<T | null>): Promise<BugLoad<T>> {
  try {
    const answer = await ask();
    return { answer, failed: answer === null };
  } catch {
    return { answer: null, failed: true };
  }
}

/**
 * The degradations the page shows.
 *
 * **One sentence is said once.** A degradation that says the same words as
 * the failure the page holds is not shown beside it, and a sentence the
 * answer names twice is said once.
 *
 * @param answer the answer the page shows
 * @param failure the sentence of the failure the page holds, when it holds one
 * @returns the things the panel could not tell, in the order the server named them
 */
export function degradationsToShow(
  answer: BugTraceAnswer | null,
  failure: string | null,
): Degradation[] {
  const said = new Set<string>();
  return (answer?.degradations ?? []).filter((degradation) => {
    if (degradation.reason === failure) return false;
    if (said.has(degradation.reason)) return false;
    said.add(degradation.reason);
    return true;
  });
}

/**
 * The stage the page is in.
 */
export type BugStage = 'waiting' | 'failed' | 'showing';

/**
 * The stage the page is in.
 *
 * @param answer the answer the page shows, when it has one
 * @param failed whether the load failed
 * @returns the stage the page is in
 */
export function stageOf(answer: BugTraceAnswer | null, failed: boolean): BugStage {
  if (answer !== null) return 'showing';
  if (failed) return 'failed';
  return 'waiting';
}

/**
 * The sentence the page shows for its stage.
 *
 * @param stage the stage the page is in
 * @returns the sentence, or `null` when the stage has none
 */
export function noticeOf(stage: BugStage): string | null {
  if (stage === 'failed') return REASON_BUG_PANEL_FAILED;
  return null;
}

/**
 * The caption that says where the workload came from.
 *
 * The workload is read from the Teamwork Graph first, and from Jira REST
 * when the graph does not answer. The caption is shown for the graph only:
 * the fallback already says so in a degradation of its own, and a caption
 * that named both would say the same thing twice.
 *
 * @param workload the workload the page shows, when it shows one
 * @returns the caption, or `null` when there is none to show
 */
export function workloadSourceLabel(workload: WorkloadView | null): string | null {
  if (workload === null) return null;
  if (workload.source !== 'teamwork-graph') return null;
  return LABEL_WORKLOAD_SOURCE_TWG;
}

/**
 * The appearance of the badge of the panel.
 *
 * @param state what the panel found about the bug
 * @returns the appearance the badge is drawn with
 */
export function appearanceOf(
  state: BugOwnerState,
): 'success' | 'danger' | 'warning' | 'neutral' {
  switch (state) {
    case 'named':
      return 'success';
    case 'none':
      return 'neutral';
    case 'unknown':
      return 'warning';
    default:
      return assertNever(state);
  }
}

/**
 * The line the page shows for one candidate of the triage.
 *
 * The line says two things about the person: how much of the module they
 * carry, and how much work they carry now. A workload that could not be read
 * is **not** an empty workload, and the line says that it is not known.
 *
 * The count is the number of the work items **assigned** to the person. The
 * graph does not say which of them are still open, so the line does not call
 * them active.
 *
 * @param candidate the candidate the page shows
 * @returns the line
 */
export function candidateText(candidate: TriageCandidateView): string {
  const who = candidate.owner.displayName ?? candidate.owner.accountId;
  const mentions = candidate.owner.mentions;
  const relevance = `${mentions} issue${mentions === 1 ? '' : 's'} mention the module`;

  if (candidate.activeCount === null) {
    return `${who} — ${relevance} — the workload could not be read`;
  }

  const items = `${candidate.activeCount} assigned item${candidate.activeCount === 1 ? '' : 's'}`;
  return `${who} — ${relevance} — ${items}`;
}

/**
 * The sentence the page shows for the recommendation of the triage.
 *
 * A recommendation whose workload could not be read says so: the panel does
 * not know whether the person it recommends is overloaded, and it does not
 * say that they are not.
 *
 * @param view the view the page shows
 * @returns the sentence, or `null` when there is no recommendation
 */
export function recommendationText(view: BugTraceView): string | null {
  const recommendation = view.recommendation;
  if (recommendation === null) return null;

  const who = recommendation.owner.displayName ?? recommendation.owner.accountId;

  if (recommendation.activeCount === null) {
    return `${who} — ${REASON_RECOMMENDATION_UNKNOWN}`;
  }

  switch (recommendation.reason) {
    case 'top-candidate':
      return `${who} — ${REASON_RECOMMENDATION_TOP}`;
    case 'balanced':
      return `${who} — ${REASON_RECOMMENDATION_BALANCED}`;
    case 'no-other-known':
      return `${who} — ${REASON_RECOMMENDATION_NO_OTHER}`;
    default:
      return assertNever(recommendation.reason);
  }
}

/**
 * The sentence the page shows about where the ranking of the attribution came
 * from.
 *
 * @param source where the ranking came from
 * @returns the sentence
 */
export function attributionSourceText(
  source: 'model' | 'fallback' | null,
): string {
  if (source === 'model') return REASON_ATTRIBUTION_SOURCE_MODEL;
  if (source === 'fallback') return REASON_ATTRIBUTION_SOURCE_FALLBACK;
  return REASON_ATTRIBUTION_SOURCE_UNKNOWN;
}

/**
 * The label of the button that gives the bug to the person the panel
 * recommends.
 *
 * @param view the view the page shows
 * @returns the label of the button
 */
export function assignLabelOf(view: BugTraceView): string {
  const recommendation = view.recommendation;
  if (recommendation === null) return assignButtonLabel(null);
  return assignButtonLabel(recommendation.owner.displayName);
}

/**
 * The proof that a state without a rule is a mistake.
 *
 * @param value the state the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the bug page does not know the state ${String(value)}`);
}
