/**
 * The rules of the Bug Trace panel.
 *
 * The panel is what a developer sees when they open a bug in Jira, so what
 * it says has to be the truth of the attribution and nothing more. These
 * rules decide **what** the panel says; the sentences it says it with live
 * in `apps/site/src/modules/trace/reasons.ts`, where the other sentences of
 * the Trace module live.
 *
 * The panel of this app names **the likely owner** of a bug, and it names no
 * pull request: the pull request that caused a bug lives in the other app of
 * Pranata, and this app may not read it. A panel that claimed a pull request
 * it cannot see would be claiming something it does not know.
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
  let best: OwnerCandidate | null = null;
  for (const candidate of candidates) {
    if (best === null || isBetterOwner(candidate, best)) best = candidate;
  }

  if (best === null) return null;
  return { accountId: best.accountId, displayName: best.displayName };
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
 * What the panel shows about a bug.
 *
 * The panel carries no pull request: this app may not read the pull request
 * that caused a bug, and a panel that named one would be naming something it
 * has not seen.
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
