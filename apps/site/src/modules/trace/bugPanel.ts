/**
 * The bug panel of the Trace module.
 *
 * This module answers two questions about a bug in Jira:
 *
 * - **Which pull request probably caused it.** The attribution was written
 *   down by the trigger that ran when the bug was created, and the panel
 *   reads it: the decision in the delivery log, and the ownership row of
 *   the pull request it names.
 * - **Who to hand it back to.** The author of that pull request is read
 *   from the pull request itself — the row the app remembers holds the
 *   uuid of the author, and Jira names people by an Atlassian account id —
 *   and the workload that person is carrying is read from the Teamwork
 *   Graph, with the Jira REST fallback the client already carries.
 *
 * **The second question is degraded in this app, and the panel says so.** The
 * pull request a bug was traced to lives in the **other** app of Pranata —
 * the one that reads Bitbucket — and this app may not read Bitbucket at
 * all: the read of the author ends in the same refusal every time, so the
 * panel reports `unknown` for the author, and the one-click assign is not
 * offered, because there is nobody it may name. The shape the panel takes
 * when the attribution is replaced by the **likely owner** — the people who
 * own the module a report names, read from the Teamwork Graph — is the open
 * work of the split.
 *
 * The rules are the core's (`src/core/bugTrace.ts`) and the sentences are
 * this module's (`./reasons.ts`).
 *
 * **The failures are held here, and not by the resolver.** A store that
 * fell over is a bug nobody could be traced, and a graph that said no is a
 * workload the app does not know — and neither of them is a crash of the
 * panel. The resolver holds no catch of its own, and neither does this
 * module's callers.
 *
 * **The graph runs as the person who is looking.** The Teamwork Graph only
 * ever runs as the user, and this module is only ever reached from a panel
 * a developer is looking at — never from a trigger.
 */

import { readPullRequestAuthor } from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { assignJiraIssue } from '../../api/jira';
import {
  decideBugTrace,
  splitPrKey,
} from '../../../../../src/core/bugTrace';
import type {
  BugAssignAnswer,
  BugAuthorRead,
  BugCause,
  BugCauseRead,
  BugTraceAnswer,
  BugTraceDecision,
  BugTraceView,
  WorkloadRead,
} from '../../../../../src/core/bugTrace';
import type { Degradation } from '../../../../../src/core/types';
import { readBugAttribution, readOwnershipByPrKey } from '../../../../../src/data/ownershipRepo';
import { readAssignedWorkItems } from '../../data/twgClient';
import {
  PANEL_BADGE_NOT_TRACED,
  PANEL_BADGE_TRACED,
  PANEL_BADGE_UNKNOWN,
  REASON_ATTRIBUTION_UNREADABLE,
  REASON_AUTHOR_UNMATCHED,
  REASON_AUTHOR_UNREADABLE,
  REASON_MERGE_RECORD_UNREADABLE,
  REASON_PANEL_NOT_TRACED,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_PANEL_TRACED,
  REASON_WORKLOAD_FROM_JIRA,
  REASON_WORKLOAD_UNREADABLE,
  assignRefusedSentence,
  assignUnavailableSentence,
  assignWithoutAuthorSentence,
  assignWithoutCauseSentence,
  assignedSentence,
} from './reasons';

/**
 * Reads what the panel shows about a bug.
 *
 * The reads are made in the order they depend on each other: the
 * attribution names the pull request, the pull request names the author,
 * and the author is what the workload is read for. The two that do not
 * depend on each other — the attribution and the merge record of the pull
 * request — are read together.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the panel shows, and what it could not tell
 */
export async function readBugTrace(issueKey: string): Promise<BugTraceAnswer> {
  const attribution = await readCause(issueKey);
  const cause = attribution.cause;
  const author = cause.kind === 'found' ? await readAuthor(cause.cause) : null;
  const workload =
    author !== null && author.kind === 'found'
      ? await readWorkload(author.author.accountId)
      : null;

  const decision = decideBugTrace(cause, author);
  const degradations = degradationsOf(attribution, author, workload);

  return {
    view: viewOf(issueKey, decision, cause, workload),
    degradations,
  };
}

/**
 * Assigns a bug to the author of the pull request it was traced to.
 *
 * The assignment is made **as the person who is looking**, through the Jira
 * client, and the answer says what happened: the assignment was made, Jira
 * refused it, or Jira could not be reached.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the assignment did
 */
export async function assignBugToAuthor(issueKey: string): Promise<BugAssignAnswer> {
  const attribution = await readCause(issueKey);
  const cause = attribution.cause;
  if (cause.kind !== 'found') {
    // There is no pull request to assign the bug from, so there is nobody
    // to assign it to — and Jira never refused anything.
    return {
      result: 'refused',
      sentence: assignWithoutCauseSentence(issueKey),
      issueKey,
    };
  }

  const author = await readAuthor(cause.cause);
  if (author.kind !== 'found') {
    // The author is there, and Jira cannot name them: there is nobody to
    // give the bug to, and the sentence says so rather than that Jira
    // refused.
    return {
      result: 'refused',
      sentence: assignWithoutAuthorSentence(issueKey),
      issueKey,
    };
  }

  const written = await assignJiraIssue(issueKey, author.author.accountId);
  if (!written.ok) {
    console.warn(`pranata: ${issueKey} could not be assigned: ${written.failure.code}`);
    return {
      result: written.failure.code === 'unreachable' ? 'unavailable' : 'refused',
      sentence:
        written.failure.code === 'unreachable'
          ? assignUnavailableSentence(issueKey)
          : assignRefusedSentence(issueKey),
      issueKey,
    };
  }

  return {
    result: 'assigned',
    sentence: assignedSentence(issueKey, author.author.displayName),
    issueKey,
  };
}

/**
 * Reads the attribution of a bug, and the merge it names.
 *
 * The attribution is a decision of the delivery log, and the key of the bug
 * is inside the detail of that decision. The merge record of the pull
 * request is read with it: the attribution names the pull request, and the
 * merge record says what it was for and when it landed.
 *
 * A merge record that could not be read does not take the attribution with
 * it: the number of the pull request is in the attribution, and the panel
 * says that only the number is shown.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the read found, and whether the merge of the pull request
 *   could be read
 */
async function readCause(issueKey: string): Promise<{ cause: BugCauseRead; mergeReadable: boolean }> {
  let attribution;
  try {
    attribution = await readBugAttribution(issueKey);
  } catch (error) {
    console.warn(
      `pranata: the attribution of ${issueKey} could not be read: ${messageOf(error)}`,
    );
    return {
      cause: { kind: 'unavailable', reason: REASON_ATTRIBUTION_UNREADABLE },
      mergeReadable: true,
    };
  }
  if (attribution === null) return { cause: { kind: 'missing' }, mergeReadable: true };

  const target = splitPrKey(attribution.prKey);
  if (target === null) {
    // The decision names a pull request this version cannot read: the key
    // is not the one the app writes.
    return {
      cause: { kind: 'unreadable', reason: REASON_ATTRIBUTION_UNREADABLE },
      mergeReadable: true,
    };
  }

  const cause: BugCause = {
    prKey: attribution.prKey,
    prId: target.prId,
    summary: null,
    mergedAt: null,
    occurredAt: attribution.occurredAt,
    source: attribution.source,
  };

  let ownership = null;
  try {
    ownership = await readOwnershipByPrKey(attribution.prKey);
  } catch (error) {
    console.warn(
      `pranata: the merge of ${attribution.prKey} could not be read: ${messageOf(error)}`,
    );
  }

  return {
    cause: {
      kind: 'found',
      cause:
        ownership === null
          ? cause
          : { ...cause, summary: ownership.summary, mergedAt: ownership.mergedAt },
    },
    mergeReadable: ownership !== null,
  };
}

/**
 * Reads the author of the pull request a bug is traced to.
 *
 * The author is read from the pull request itself: the row the app
 * remembers holds the uuid of the author, and Jira names people by an
 * Atlassian account id.
 *
 * @param cause the pull request the bug is traced to
 * @returns what the read found
 */
async function readAuthor(cause: BugCause): Promise<BugAuthorRead> {
  const target = splitPrKey(cause.prKey);
  if (target === null) {
    return { kind: 'unreadable', reason: REASON_AUTHOR_UNREADABLE };
  }

  const repository: RepositoryRef = { uuid: target.repoUuid };
  const read = await readPullRequestAuthor(repository, cause.prId);
  if (!read.ok) {
    console.warn(
      `pranata: the author of ${cause.prKey} could not be read: ${read.failure.code}`,
    );
    return { kind: 'unavailable', reason: REASON_AUTHOR_UNREADABLE };
  }

  if (read.value.accountId === null) {
    // The author is there, and Jira cannot name them: the pull request
    // platform did not carry an Atlassian account for them.
    return { kind: 'unmatched', reason: REASON_AUTHOR_UNMATCHED };
  }

  return {
    kind: 'found',
    author: { accountId: read.value.accountId, displayName: read.value.displayName },
  };
}

/**
 * Reads the workload of the author.
 *
 * The graph is asked first and the Jira REST fallback answers for it when
 * the graph does not — and the answer says which of the two it came from.
 *
 * @param accountId the Atlassian account id of the author
 * @returns what the read found
 */
async function readWorkload(accountId: string): Promise<WorkloadRead> {
  const outcome = await readAssignedWorkItems({ accountId, fallbackRunner: 'user' });
  if (!outcome.ok || outcome.value === null) {
    console.warn(
      `pranata: the workload could not be read: ${outcome.failure?.code ?? 'unknown'}`,
    );
    return { kind: 'unavailable', reason: outcome.failure?.reason ?? REASON_WORKLOAD_UNREADABLE };
  }

  return {
    kind: 'found',
    items: outcome.value,
    source: outcome.source === 'teamwork-graph' ? 'teamwork-graph' : 'jira-rest',
    complete: outcome.complete,
  };
}

/**
 * What the panel could not tell.
 *
 * @param attribution what the read of the attribution found
 * @param author what the read of the author found, or `null` when the bug
 *   was not traced to a pull request
 * @param workload what the read of the workload found, or `null` when the
 *   author is not known
 * @returns the sentences that name what was missing
 */
function degradationsOf(
  attribution: { cause: BugCauseRead; mergeReadable: boolean },
  author: BugAuthorRead | null,
  workload: WorkloadRead | null,
): Degradation[] {
  const degradations: Degradation[] = [];
  const cause = attribution.cause;

  if (cause.kind === 'unreadable' || cause.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: cause.reason });
  }
  if (cause.kind === 'found' && !attribution.mergeReadable) {
    degradations.push({ status: 'unknown', reason: REASON_MERGE_RECORD_UNREADABLE });
  }
  if (author !== null && (author.kind === 'unreadable' || author.kind === 'unavailable')) {
    degradations.push({ status: 'unknown', reason: author.reason });
  }
  if (author !== null && author.kind === 'unmatched') {
    degradations.push({ status: 'skipped', reason: author.reason });
  }
  if (workload !== null && workload.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: workload.reason });
  }
  if (workload !== null && workload.kind === 'found' && workload.source === 'jira-rest') {
    degradations.push({ status: 'unknown', reason: REASON_WORKLOAD_FROM_JIRA });
  }

  return degradations;
}

/**
 * What the panel shows.
 *
 * The rules are the core's, and the sentences are the module's: the badge
 * says what was found about the bug, and the headline says it in a
 * sentence a person reads.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @param decision what the panel concluded
 * @param cause what the read of the attribution found
 * @param workload what the read of the workload found, or `null` when the
 *   author is not known
 * @returns what the panel shows
 */
function viewOf(
  issueKey: string,
  decision: BugTraceDecision,
  cause: BugCauseRead,
  workload: WorkloadRead | null,
): BugTraceView {
  const found = cause.kind === 'found' ? cause.cause : null;

  return {
    state: decision.state,
    badge: badgeOf(decision),
    headline: headlineOf(decision),
    cause:
      found === null
        ? null
        : {
            prId: found.prId,
            summary: found.summary,
            mergedAt: found.mergedAt,
            source: found.source,
          },
    workload:
      workload !== null && workload.kind === 'found'
        ? { items: workload.items, source: workload.source, complete: workload.complete }
        : null,
    assignable: decision.assignable,
    issueKey,
  };
}

/**
 * The badge that says what the panel found about the bug.
 *
 * @param decision what the panel concluded
 * @returns the badge
 */
function badgeOf(decision: BugTraceDecision): string {
  switch (decision.state) {
    case 'attributed':
      return PANEL_BADGE_TRACED;
    case 'unattributed':
      return PANEL_BADGE_NOT_TRACED;
    case 'unknown':
      return PANEL_BADGE_UNKNOWN;
    default:
      return assertNever(decision.state);
  }
}

/**
 * The sentence that says what the panel found about the bug.
 *
 * @param decision what the panel concluded
 * @returns the headline
 */
function headlineOf(decision: BugTraceDecision): string {
  switch (decision.state) {
    case 'attributed':
      return REASON_PANEL_TRACED;
    case 'unattributed':
      return REASON_PANEL_NOT_TRACED;
    case 'unknown':
      return REASON_PANEL_STATE_UNREADABLE;
    default:
      return assertNever(decision.state);
  }
}

/**
 * The proof that a state without a rule is a mistake.
 *
 * @param value the state the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the bug panel does not know the state ${String(value)}`);
}

/**
 * The sentence a failure carries in the logs.
 *
 * @param error the failure
 * @returns the sentence
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
