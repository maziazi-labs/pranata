/**
 * The rules of the Bug Trace panel.
 *
 * The panel is what a developer sees when they open a bug in Jira, so what
 * it says has to be the truth of the attribution and nothing more. These
 * rules decide **what** the panel says; the sentences it says it with live
 * in `src/modules/trace/reasons.ts`, where the other sentences of the Trace
 * module live.
 *
 * The rules, in one place:
 *
 * - **A bug with a cause is `attributed`.** The cause is the pull request
 *   the attribution was written for, and it is shown with the number of that
 *   pull request.
 * - **A bug with no cause is `unattributed`.** Nothing was traced to it —
 *   not "no bug", just no cause — and the panel says so in a sentence.
 * - **A cause that could not be read is `unknown`,** never `unattributed`:
 *   an app that could not read what it remembers may not say that there is
 *   nothing there (R9).
 * - **The assignment is offered only when the author is known to Jira.** A
 *   pull request whose author the app cannot name as an Atlassian account
 *   has no one to assign the bug to, and the panel says that rather than
 *   offering a button that cannot work.
 * - **A workload that could not be read is not an empty workload.** An empty
 *   list says the author carries nothing; a list that could not be read
 *   says the app does not know, and the two are not the same.
 *
 * The rules are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota.
 */

import type { Degradation } from './types';

/**
 * What the panel found about a bug.
 *
 * - `attributed` — a pull request was traced to the bug.
 * - `unattributed` — nothing was traced to the bug.
 * - `unknown` — the app could not read what it remembers about the bug.
 */
export type BugTraceState = 'attributed' | 'unattributed' | 'unknown';

/**
 * The pull request a bug is traced to.
 */
export interface BugCause {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The number of the pull request. */
  prId: number;
  /** One line about what the pull request was for, when it could be read. */
  summary: string | null;
  /** When it landed, as an ISO 8601 instant, when it could be read. */
  mergedAt: string | null;
  /** When the attribution was made, as an ISO 8601 instant. */
  occurredAt: string;
  /** Where the attribution came from: the model, the fallback, or nothing this version knows. */
  source: 'model' | 'fallback' | null;
}

/**
 * What a read of the attribution of a bug found.
 *
 * The four kinds are the four things such a read can be: the attribution is
 * there, nothing was traced to the bug, the value that is stored is not the
 * shape the app writes, or the store could not be reached.
 */
export type BugCauseRead =
  /** The attribution is there and could be read. */
  | { kind: 'found'; cause: BugCause }
  /** Nothing was traced to this bug. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape the app writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * The author of the pull request a bug is traced to, as Jira knows them.
 */
export interface BugAuthor {
  /** The Atlassian account id — how Jira names the person. */
  accountId: string;
  /** The name the person is shown under, when the platform shows one. */
  displayName: string | null;
}

/**
 * What a read of the author of the pull request found.
 *
 * The kinds are the four things such a read can be: the author is there and
 * Jira can name them, the author is there but the platform does not carry
 * an Atlassian account for them, the value that is stored is not the shape
 * the app writes, or the store could not be reached.
 */
export type BugAuthorRead =
  /** The author is there, and Jira can name them. */
  | { kind: 'found'; author: BugAuthor }
  /** The author is there, but no Atlassian account could be named for them. */
  | { kind: 'unmatched'; reason: string }
  /** Something was read, but it is not the shape the app writes. */
  | { kind: 'unreadable'; reason: string }
  /** The platform could not be reached. */
  | { kind: 'unavailable'; reason: string };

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
 * What a read of the workload of the author found.
 *
 * A failure is never an empty list: `unavailable` says the app does not
 * know, and the empty list of `found` says the author carries nothing.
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
 * What the panel concludes about a bug.
 */
export interface BugTraceDecision {
  /** What the panel found about the bug. */
  state: BugTraceState;
  /**
   * Whether the assignment may be offered.
   *
   * The assignment writes to Jira, so it is offered only when the panel
   * knows both the bug and the person to assign it to.
   */
  assignable: boolean;
}

/**
 * What the panel concludes about a bug.
 *
 * The cause decides the state, and the author decides whether the
 * assignment may be offered. A cause that could not be read is `unknown`
 * and never `unattributed`: an app that could not read what it remembers
 * may not say that there is nothing there.
 *
 * @param cause what the panel read about the attribution of the bug
 * @param author what the panel read about the author of the pull request,
 *   or `null` when the bug was not traced to a pull request at all
 * @returns what the panel concludes
 */
export function decideBugTrace(
  cause: BugCauseRead,
  author: BugAuthorRead | null,
): BugTraceDecision {
  const state: BugTraceState =
    cause.kind === 'found' ? 'attributed' : cause.kind === 'missing' ? 'unattributed' : 'unknown';

  return {
    state,
    assignable: state === 'attributed' && author !== null && author.kind === 'found',
  };
}

/**
 * The pull request the panel shows, as the page shows it.
 */
export interface BugCauseView {
  /** The number of the pull request. */
  prId: number;
  /** One line about what the pull request was for, when it could be read. */
  summary: string | null;
  /** When it landed, as an ISO 8601 instant, when it could be read. */
  mergedAt: string | null;
  /** Where the attribution came from: the model, the fallback, or nothing this version knows. */
  source: 'model' | 'fallback' | null;
}

/**
 * The workload the panel shows, as the page shows it.
 */
export interface WorkloadView {
  /** The work items the author is carrying. */
  items: WorkloadItem[];
  /** Where the list came from: the graph, or the Jira REST fallback. */
  source: 'teamwork-graph' | 'jira-rest';
  /** Whether every item of the list could be read. */
  complete: boolean;
}

/**
 * What the panel shows about a bug.
 */
export interface BugTraceView {
  /** What the panel found about the bug. */
  state: BugTraceState;
  /** The short word that says what the panel found. */
  badge: string;
  /** The sentence under the badge. */
  headline: string;
  /** The pull request the bug is traced to, when there is one. */
  cause: BugCauseView | null;
  /** The workload of the author, when it could be read. */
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
 * attribution and puts it in this shape, and the page shows it without
 * knowing where it came from.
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

/**
 * The pull request a key names.
 *
 * The key is `{repoUuid}:{prId}` — the uuid of the repository and the number
 * of the pull request. The number is the last part of it: the uuid holds no
 * colon of its own, so the key is split at the last one.
 *
 * @param prKey the key of a pull request
 * @returns the repository and the pull request it names, or `null` when the
 *   key is not one
 */
export function splitPrKey(prKey: string): { repoUuid: string; prId: number } | null {
  const separator = prKey.lastIndexOf(':');
  if (separator <= 0 || separator === prKey.length - 1) return null;

  const repoUuid = prKey.slice(0, separator);
  const prId = Number(prKey.slice(separator + 1));
  if (!Number.isSafeInteger(prId) || prId <= 0) return null;

  return { repoUuid, prId };
}
