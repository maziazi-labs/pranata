/**
 * The rules of the Bug Trace panel.
 *
 * The panel is what a developer sees when they open a bug in Jira, so what
 * it says has to be the truth of the attribution and nothing more. These
 * rules decide **what** the panel says; the sentences it says it with live
 * in `apps/site/src/modules/trace/reasons.ts`, where the other sentences of
 * the Trace module live.
 *
 * The panel of this app names **the likely owner** of a bug, and it names
 * the pull request the bug was attributed to **when this app traced it**.
 * The attribution is a decision this app made and wrote into its own
 * database, and the panel reads it back from there — it reads no pull
 * request of the other app of Pranata, which it may not read at all.
 *
 * The rules, in one place:
 *
 * - **A bug with an owner is `named`.** The owner is the person who carries
 *   the most of the issues that mention the modules the bug names, and the
 *   assignment may be offered.
 * - **A bug with no owner is `none`.** The reads worked and no issue that
 *   names the module is assigned to anybody. That is not a failure and it is
 *   not `unknown`: the app looked, and there is nobody.
 * - **An owner that could not be read is `unknown`,** never `none`: an app
 *   that could not read what it needs may not say that there is nobody there
 *   (R9).
 * - **The assignment is offered only when an owner was found.** There is
 *   nobody to assign the bug to otherwise, and the panel says that rather
 *   than offering a button that cannot work.
 * - **A workload that could not be read is not an empty workload.** An empty
 *   list says the owner carries nothing; a list that could not be read says
 *   the app does not know, and the two are not the same.
 * - **The triage recommends the likely owner, unless the likely owner is
 *   overloaded.** A person who already carries more than
 *   {@link OVERLOAD_THRESHOLD} work items is not given one more, and the
 *   panel recommends the candidate who carries the least among the ones it
 *   read. A workload that could not be read is never read as an empty one.
 *
 * The rules are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota.
 */

import type { Degradation } from './types';

/**
 * What the panel found about a bug.
 *
 * - `named` — a likely owner was found.
 * - `none` — the reads worked, and no issue that names the module is
 *   assigned to anybody.
 * - `unknown` — the app could not read what it needs.
 */
export type BugOwnerState = 'named' | 'none' | 'unknown';

/**
 * The person the panel names as the likely owner of a bug.
 */
export interface LikelyOwner {
  /** The Atlassian account id — how Jira names the person. */
  accountId: string;
  /** The name the person is shown under, when the platform shows one. */
  displayName: string | null;
}

/**
 * One person the panel could name as the owner of a bug.
 *
 * A candidate is one person the issues that mention the modules of the bug
 * are assigned to. How many of those issues carry the person is the number
 * of **mentions**, and the moment of the most recent of them is the
 * `latest`.
 */
export interface OwnerCandidate {
  /** The Atlassian account id — how Jira names the person. */
  accountId: string;
  /** The name the person is shown under, when the platform shows one. */
  displayName: string | null;
  /** How many of the matching issues are assigned to the person. */
  mentions: number;
  /** When the most recent of the matching issues was changed, as an ISO 8601 instant. */
  latest: string;
}

/**
 * Picks the one candidate the panel names.
 *
 * The candidate with the most mentions wins: the person who carries the most
 * of the issues that mention the module is the one most likely to own it.
 * A tie is broken by the most recent mention, and a further tie is broken by
 * the account id, so that the same candidates always name the same person.
 *
 * @param candidates the candidates the panel read
 * @returns the owner the panel names, or `null` when there is no candidate
 */
export function rankOwnerCandidates(
  candidates: readonly OwnerCandidate[],
): LikelyOwner | null {
  const best = rankOwnerCandidatesTop(candidates, 1)[0];
  if (best === undefined) return null;
  return { accountId: best.accountId, displayName: best.displayName };
}

/**
 * A candidate, with the place it takes in the ranking.
 *
 * The place is not carried: the order of the list is the place, and the
 * number of mentions is carried because it says **why** the person is a
 * candidate at all.
 */
export interface RankedOwner extends LikelyOwner {
  /** How many of the matching issues are assigned to the person. */
  mentions: number;
}

/**
 * How many candidates the triage looks at.
 *
 * The triage is about the people who could take the bug, and three of them
 * is a set a person can weigh: the first is the likely owner, and the other
 * two are the ones the bug may be given to instead.
 */
export const MAX_TRIAGE_CANDIDATES = 3;

/**
 * Ranks the candidates of the panel, best first.
 *
 * The rule is the one the panel already uses: the most mentions wins, a tie
 * is broken by the most recent mention, and a further tie is broken by the
 * account id — so the same candidates always come out in the same order.
 *
 * @param candidates the candidates the panel read
 * @param limit how many of them are to be kept
 * @returns the candidates, best first
 */
export function rankOwnerCandidatesTop(
  candidates: readonly OwnerCandidate[],
  limit: number,
): RankedOwner[] {
  const ranked = [...candidates].sort((left, right) => {
    if (isBetterOwner(left, right)) return -1;
    if (isBetterOwner(right, left)) return 1;
    return 0;
  });

  return ranked.slice(0, Math.max(0, limit)).map((candidate) => ({
    accountId: candidate.accountId,
    displayName: candidate.displayName,
    mentions: candidate.mentions,
  }));
}

/**
 * Whether one candidate is a better owner than another.
 *
 * @param candidate the candidate to judge
 * @param best the candidate to beat
 * @returns whether the candidate wins
 */
function isBetterOwner(candidate: OwnerCandidate, best: OwnerCandidate): boolean {
  if (candidate.mentions !== best.mentions) return candidate.mentions > best.mentions;

  const moment = timeOf(candidate.latest) - timeOf(best.latest);
  if (moment !== 0) return moment > 0;

  return candidate.accountId < best.accountId;
}

/**
 * The moment an instant names.
 *
 * An instant the platform did not write in a shape this can read is the
 * oldest moment there is: it never wins a tie against a moment that is
 * known.
 *
 * @param instant the instant to read
 * @returns the moment, as a number of milliseconds
 */
function timeOf(instant: string): number {
  const time = Date.parse(instant);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * What a read of the owner of a bug found.
 *
 * The kinds are the three things such a read can be: an owner was found, the
 * reads worked and there is nobody, or the app could not read what it needs.
 */
export type BugOwnerRead =
  /** An owner was found. */
  | { kind: 'found'; owner: LikelyOwner }
  /** The reads worked, and no issue that names the module is assigned to anybody. */
  | { kind: 'none' }
  /** The app could not read what it needs. */
  | { kind: 'unavailable'; reason: string };

/**
 * What the panel concludes about a bug.
 */
export interface BugOwnerDecision {
  /** What the panel found about the bug. */
  state: BugOwnerState;
  /**
   * Whether the assignment may be offered.
   *
   * The assignment writes to Jira, so it is offered only when the panel
   * knows both the bug and the person to assign it to.
   */
  assignable: boolean;
}

/**
 * Turns the read of the owner into what the panel concludes.
 *
 * An owner that could not be read is `unknown` and never `none`: an app that
 * could not read what it needs may not say that there is nobody there.
 *
 * @param read what the panel read about the owner
 * @returns what the panel concludes
 */
export function decideBugOwner(read: BugOwnerRead): BugOwnerDecision {
  switch (read.kind) {
    case 'found':
      return { state: 'named', assignable: true };
    case 'none':
      return { state: 'none', assignable: false };
    case 'unavailable':
      return { state: 'unknown', assignable: false };
    default:
      return assertNever(read);
  }
}

/**
 * The proof that a kind without a rule is a mistake.
 *
 * @param value the kind the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the bug panel does not know the read ${String(value)}`);
}

/**
 * One Jira work item that is assigned to a person.
 */
export interface WorkloadItem {
  /** The key of the work item, such as `PROJ-114`. */
  key: string;
  /** What the work item is about. */
  summary: string;
  /** The address of the work item, when the answer carried one. */
  webUrl: string | null;
}

/**
 * What a read of the workload of the owner found.
 *
 * A failure is never an empty list: `unavailable` says the app does not
 * know, and the empty list of `found` says the owner carries nothing.
 */
export type WorkloadRead =
  /** The workload was read. */
  | {
      kind: 'found';
      items: WorkloadItem[];
      /** Where the list came from: the graph, or the Jira REST fallback. */
      source: 'teamwork-graph' | 'jira-rest';
      /** Whether every item of the list could be read. */
      complete: boolean;
    }
  /** The workload could not be read. */
  | { kind: 'unavailable'; reason: string };

/**
 * The workload the panel shows, as the page shows it.
 */
export interface WorkloadView {
  /** The work items the owner is carrying. */
  items: WorkloadItem[];
  /** Where the list came from: the graph, or the Jira REST fallback. */
  source: 'teamwork-graph' | 'jira-rest';
  /** Whether every item of the list could be read. */
  complete: boolean;
}

/**
 * How many of the work items **assigned** to a person make them overloaded.
 *
 * The number is a line the panel draws, not a rule of the platform: a person
 * who already carries eight work items is a person who cannot be given one
 * more today without something else waiting.
 *
 * The count is the number of the work items assigned to the person. The
 * graph does not say which of them are still open, and the number is not
 * read as one that does.
 */
export const OVERLOAD_THRESHOLD = 8;

/**
 * One candidate of the triage, with the workload that was read for them.
 */
export interface CandidateWorkload {
  /** The candidate. */
  owner: RankedOwner;
  /** What could be read about what the candidate is carrying. */
  workload: WorkloadRead;
}

/**
 * Why the panel recommends the person it recommends.
 *
 * - `top-candidate` — the likely owner is not overloaded, and the panel
 *   recommends the person the issues name.
 * - `balanced` — the likely owner is overloaded, and another candidate
 *   carries less.
 * - `no-other-known` — the likely owner is overloaded, and the workload of
 *   the other candidates could not be read: the panel recommends the likely
 *   owner and says that it is overloaded.
 */
export type TriageReason = 'top-candidate' | 'balanced' | 'no-other-known';

/**
 * What the triage concluded.
 */
export interface TriageDecision {
  /** The person the panel recommends, or `null` when there is no candidate. */
  recommended: RankedOwner | null;
  /** Whether the likely owner carries more than the threshold. */
  overloaded: boolean;
  /** Why the panel recommends the person it recommends. */
  reason: TriageReason;
  /** How many work items are assigned to the person the panel recommends. */
  activeCount: number | null;
}

/**
 * Decides who the bug should be given to.
 *
 * The **likely owner** is the person the issues name, and the panel
 * recommends them as long as they are not overloaded. A likely owner that
 * already carries more than the threshold is not given the bug: the panel
 * looks at the other candidates and recommends the one that carries the
 * least.
 *
 * A workload that could not be read is **not** an empty workload: a likely
 * owner whose workload is unknown is not said to be overloaded, and a
 * candidate whose workload is unknown is not said to carry nothing. The
 * panel recommends the likely owner in that case, and says that it does not
 * know what the others carry.
 *
 * @param candidates the candidates, best first, with the workload of each
 * @returns who the panel recommends, and why
 */
export function decideTriage(candidates: readonly CandidateWorkload[]): TriageDecision {
  const first = candidates[0];
  if (first === undefined) {
    return { recommended: null, overloaded: false, reason: 'top-candidate', activeCount: null };
  }

  const firstCount = activeCountOf(first.workload);
  if (firstCount === null || firstCount < OVERLOAD_THRESHOLD) {
    return {
      recommended: first.owner,
      overloaded: false,
      reason: 'top-candidate',
      activeCount: firstCount,
    };
  }

  let best = first;
  let bestCount = firstCount;
  for (const candidate of candidates.slice(1)) {
    const count = activeCountOf(candidate.workload);
    if (count === null) continue;
    if (count < bestCount) {
      best = candidate;
      bestCount = count;
    }
  }

  const reason: TriageReason = best.owner.accountId === first.owner.accountId
    ? 'no-other-known'
    : 'balanced';

  return {
    recommended: best.owner,
    overloaded: true,
    reason,
    activeCount: bestCount,
  };
}

/**
 * How many work items a workload holds.
 *
 * A workload that could not be read holds **no number**: it is not known,
 * and a zero would say the person carries nothing.
 *
 * @param workload what the read found
 * @returns the number of the work items, or `null` when it is not known
 */
export function activeCountOf(workload: WorkloadRead): number | null {
  if (workload.kind !== 'found') return null;
  return workload.items.length;
}

/**
 * The number of the pull request a key names.
 *
 * The key of a pull request is `{repoUuid}:{prId}`, and the number is the
 * part after the last colon. A key that carries no colon names no number,
 * and `null` is returned rather than the whole key.
 *
 * @param prKey the key of the pull request
 * @returns the number of the pull request, or `null` when the key carries none
 */
export function pullRequestNumberOf(prKey: string): string | null {
  const colon = prKey.lastIndexOf(':');
  if (colon === -1 || colon === prKey.length - 1) return null;
  return prKey.slice(colon + 1);
}

/**
 * The pull request a bug was attributed to, as the panel shows it.
 *
 * The attribution is a decision this app made and wrote into its own
 * database, and the panel reads it back from there: the pull request is
 * named because this app traced the bug to it, not because the other app of
 * Pranata was asked.
 */
export interface BugAttributionView {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The number of the pull request, when the key carries one. */
  prNumber: string | null;
  /** When the attribution was made, as an ISO 8601 instant. */
  occurredAt: string;
  /** Where the ranking came from: the model, or the fallback. */
  source: 'model' | 'fallback' | null;
  /** What the pull request was about, when the app knows it. */
  summary: string | null;
  /** The files the pull request changed, as the app knows them. */
  files: string[];
  /** How many bugs those files had carried before, when it is known. */
  priorBugCount: number | null;
}

/**
 * One candidate of the triage, as the panel shows it.
 */
export interface TriageCandidateView {
  /** The candidate. */
  owner: RankedOwner;
  /** The workload of the candidate, when it could be read. */
  workload: WorkloadView | null;
  /**
   * How many work items are assigned to the candidate.
   *
   * `null` means the workload could not be read: the app does not know what
   * the candidate carries, and a zero would say they carry nothing.
   */
  activeCount: number | null;
  /** Whether the candidate carries more than the threshold. */
  overloaded: boolean;
}

/**
 * Who the panel recommends, and why.
 */
export interface TriageRecommendation {
  /** The person the panel recommends. */
  owner: RankedOwner;
  /** Why this person, and not the first one. */
  reason: TriageReason;
  /** How many work items the person is carrying, when it is known. */
  activeCount: number | null;
}

/**
 * What the panel shows about a bug.
 *
 * The panel names the pull request the bug was attributed to **when this
 * app traced it**: the attribution is a decision this app wrote into its own
 * database, and the panel reads it back from there. The panel reads no pull
 * request of the other app of Pranata — it may not — and it never names one
 * it has not seen.
 */
export interface BugTraceView {
  /** What the panel found about the bug. */
  state: BugOwnerState;
  /** The short word that says what the panel found. */
  badge: string;
  /** The sentence under the badge. */
  headline: string;
  /** The likely owner, when there is one. */
  owner: LikelyOwner | null;
  /** The modules the bug named, such as `src/core`. */
  modules: string[];
  /** The workload of the owner, when it could be read. */
  workload: WorkloadView | null;
  /**
   * The pull request the bug was attributed to, when this app traced it.
   */
  attribution: BugAttributionView | null;
  /** The candidates of the triage, with what each of them is carrying. */
  candidates: TriageCandidateView[];
  /** Who the panel recommends, and why. */
  recommendation: TriageRecommendation | null;
  /** Whether the assignment may be offered. */
  assignable: boolean;
  /** The key of the bug, such as `PROJ-114`. */
  issueKey: string;
}

/**
 * What the panel answers.
 *
 * It is the contract between the server and the page: the server reads the
 * owner and puts it in this shape, and the page shows it without knowing
 * where it came from.
 */
export interface BugTraceAnswer {
  /** What the panel shows. */
  view: BugTraceView;
  /** What the panel could not tell. */
  degradations: Degradation[];
}

/**
 * What an assignment of a bug did.
 *
 * - `assigned` — Jira took the change.
 * - `refused` — Jira answered, and said no.
 * - `unavailable` — Jira could not be reached.
 */
export type BugAssignResult = 'assigned' | 'refused' | 'unavailable';

/**
 * What the assignment of a bug answers.
 */
export interface BugAssignAnswer {
  /** What the assignment did. */
  result: BugAssignResult;
  /** The sentence a person reads. */
  sentence: string;
  /** The key of the bug, such as `PROJ-114`. */
  issueKey: string;
}
