/**
 * The merge gate of Pranata.
 *
 * This is the enforcement surface: the one place where the app may stop a
 * merge. It is therefore the smallest piece of code in the product — it
 * reads **one** key of the key-value store and it reads nothing else.
 *
 * - **No model, no API, no database.** A merge check runs on the merge path,
 *   where the work is a correctness concern: it has to answer in a moment
 *   and it has to answer the same way every time. So it reads the state the
 *   Check pipeline wrote and it decides from that state alone.
 * - **Only a deterministic failure blocks.** The pipeline writes
 *   `NEEDS_FIX` when a deterministic check failed with a blocking finding,
 *   and the gate blocks on that status and on nothing else. Advisory
 *   findings — the ones the audit and the mixed-intent heuristic produce —
 *   are notes for the reviewer and never reach the status.
 * - **A check that could not answer never blocks.** A state that is missing,
 *   unreadable or out of reach is `unknown`: the gate says that it could not
 *   tell and lets the merge through (R9). It is not a clearance either —
 *   only `READY_FOR_LEAD` says that the check passed.
 * - **The gate is faithful to the status it reads.** A hold stays as long as
 *   the state says it holds: the gate cannot tell that the failure behind it
 *   was fixed, because the pipeline writes a new state only when it decided
 *   something, and the head commit of the pull request is not known to be in
 *   the payload of a merge check. Whether a hold may outlive the failure that
 *   caused it is the pipeline's rule, not the gate's.
 * - **The handler never throws.** Bitbucket treats an exception inside a
 *   check as a *failed* check, so a failure of this code would stop merges
 *   for the wrong reason. Every problem is a message, not an exception.
 * - **The read has a deadline.** The platform measures a failed check at
 *   24.7 seconds, and a check that runs out of time is a failed check. A
 *   read that hangs is given up on, and a read that gave up is `unavailable`
 *   — the gate holds nothing and says that it could not read what it
 *   remembers.
 */

import { decideMergeGate } from '../../../../../src/core/mergeGate';
import type { MergeGateDecision, MergeGateRead } from '../../../../../src/core/mergeGate';
import { unwrapUuid } from '../../../../../src/core/uuid';
import { readPrState } from '../../../../../src/data/kvsStore';
import type { PrStateRead } from '../../../../../src/data/kvsStore';
import {
  REASON_CHECKED_WITH_GAPS,
  REASON_MERGE_ALREADY_MERGED,
  REASON_MERGE_BEHIND_MAIN,
  REASON_MERGE_BLOCKED,
  REASON_MERGE_CLEARED,
  REASON_MERGE_NO_FIX_NAMED,
  REASON_MERGE_NOT_BLOCKING,
  REASON_MERGE_NOT_CHECKED,
  REASON_MERGE_PAYLOAD_UNREADABLE,
  REASON_MERGE_SENT_BACK,
  REASON_MERGE_STATE_UNREADABLE,
  checkedAtSentence,
} from './reasons';

/**
 * How long the gate waits for the store before it answers without it.
 *
 * The merge check answers on the merge path, and the platform measures a
 * failed check at **24.7 seconds** and the whole work of a passing one under
 * **20 seconds**. A read that hangs is therefore a read the gate must give
 * up on: a check that runs out of time is a *failed* check, and a failed
 * check stops a merge for the wrong reason.
 *
 * Ten seconds leaves room for the answer itself and for the platform's own
 * margin, and it is far above what the store takes (about a second in the
 * measurement of the recon).
 */
const READ_BUDGET_MS = 10_000;

/**
 * What the merge check answers.
 *
 * The platform reads `success` and shows `message`: `success: false` blocks
 * the merge, and the message is what the person reads about it.
 */
export interface MergeCheckResult {
  /** Whether the merge may go through. */
  success: boolean;
  /** The sentence the person reads. */
  message: string;
}

/**
 * The pull request the merge check is about.
 *
 * The repository UUID is **unwrapped** — the braces are taken off once, at
 * the boundary, because the store rejects the braced form.
 */
export interface MergeCheckTarget {
  /** The UUID of the repository the pull request belongs to, unwrapped. */
  repoUuid: string;
  /** The number of the pull request. */
  prId: number;
}

/**
 * Runs the merge check of one pull request.
 *
 * The handler answers for every payload it is given. A payload it cannot
 * read is not an error: the merge goes through and the message says that
 * the check could not tell which pull request it was about.
 *
 * @param event the payload the platform delivered
 * @returns whether the merge may go through, and what a person reads
 */
export async function mergeCheck(event: unknown): Promise<MergeCheckResult> {
  try {
    const target = targetOf(event);
    if (target === null) {
      return {
        success: true,
        message: `${REASON_MERGE_PAYLOAD_UNREADABLE} ${REASON_MERGE_NOT_BLOCKING}`,
      };
    }

    const read = await readStateWithDeadline(target.repoUuid, target.prId);
    const gateRead = toGateRead(read);
    const decision = decideMergeGate(gateRead);
    return {
      success: !decision.blocks,
      message: messageOf(gateRead, decision, commitShaOf(read)),
    };
  } catch (error) {
    // The check fell over in a way it did not plan for. A failed check is a
    // merge that stops for the wrong reason, so the gate holds nothing and
    // says that it could not tell.
    console.warn(`pranata: the merge check fell over: ${messageOfError(error)}`);
    return {
      success: true,
      message: `${REASON_MERGE_STATE_UNREADABLE} ${REASON_MERGE_NOT_BLOCKING}`,
    };
  }
}

/**
 * The state of the pull request, read within a deadline.
 *
 * The gate reads one key and it must answer quickly: the platform measures a
 * failed check at 24.7 seconds, and a check that runs out of time is a
 * **failed** check — a merge that stops for the wrong reason. A read that
 * hangs is therefore given up on, and a read that gave up is `unavailable`:
 * the gate holds nothing and says that it could not read what it remembers.
 *
 * @param repoUuid the repository the pull request belongs to
 * @param prId the number of the pull request
 * @returns what the store answered, or `unavailable` when it did not answer in time
 */
async function readStateWithDeadline(repoUuid: string, prId: number): Promise<PrStateRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<PrStateRead>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'unavailable', reason: 'the store did not answer in time' });
    }, READ_BUDGET_MS);
  });
  try {
    return await Promise.race([readPrState(repoUuid, prId), gaveUp]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * The commit the state was reached at, when the state names one.
 *
 * The payload of a merge check carries no commit, so the gate cannot tell
 * whether the state belongs to the head of the pull request. It can say
 * which commit the state was written at, and a person reading a merge check
 * is about to merge this pull request.
 *
 * @param read what the store answered
 * @returns the commit, or `null` when there was no state to name
 */
function commitShaOf(read: PrStateRead): string | null {
  return read.kind === 'found' ? read.state.commitSha : null;
}

/**
 * The pull request the payload is about.
 *
 * The payload of a merge check carries the workspace, the repository, the
 * pull request and the trigger. Only the repository and the pull request
 * are read here, and both are read defensively: the number may arrive as a
 * number or as the digits of a number, and anything else is not a pull
 * request this app can read.
 *
 * @param event the payload the platform delivered
 * @returns the pull request the check is about, or `null` when the payload does not name one
 */
export function targetOf(event: unknown): MergeCheckTarget | null {
  if (typeof event !== 'object' || event === null) {
    return null;
  }
  const candidate = event as { repository?: unknown; pullrequest?: unknown };
  const repository = candidate.repository;
  const pullrequest = candidate.pullrequest;
  if (typeof repository !== 'object' || repository === null) {
    return null;
  }
  if (typeof pullrequest !== 'object' || pullrequest === null) {
    return null;
  }

  const uuid = (repository as { uuid?: unknown }).uuid;
  if (typeof uuid !== 'string' || uuid.length === 0) {
    return null;
  }

  const prId = numberOf((pullrequest as { id?: unknown }).id);
  if (prId === null) {
    return null;
  }

  // The braces are taken off once, here at the boundary. A repository that
  // is nothing but braces is not a repository: it would read a key that no
  // pull request can own, and the answer would be a miss dressed up as one.
  //
  // The braces are stripped **once**, so a repository that arrived wrapped
  // twice keeps one pair — a repository that carries nothing but braces and
  // spaces is the one case that cannot be read, and it is refused here
  // rather than turned into a key that names no pull request.
  const repoUuid = unwrapUuid(uuid);
  if (repoUuid.replace(/[{}]/g, '').trim().length === 0) {
    return null;
  }

  return { repoUuid, prId };
}

/**
 * The number of a pull request, from a number or from the digits of one.
 *
 * A pull request number is a positive number that fits in a JavaScript
 * number. A zero, a negative one, a fractional one, one that does not fit
 * and anything that is not a number at all is not a pull request this app
 * can read.
 *
 * @param value the number the payload carried
 * @returns the number, or `null` when the value is not one
 */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * What the gate read, in the shape the rules take.
 *
 * The read of the store says what happened, and every kind of it is carried
 * over as it is: a state that could not be read is not a state that says
 * nothing to block.
 *
 * @param read what the store answered
 * @returns the read, in the shape of the gate
 */
function toGateRead(read: PrStateRead): MergeGateRead {
  if (read.kind === 'found') {
    return {
      kind: 'state',
      status: read.state.status,
      failures: read.state.failures,
    };
  }
  return { kind: read.kind };
}

/**
 * The sentence the merge check says.
 *
 * A gate that blocks says what is holding the pull request and names the
 * things to fix. A gate that clears says so. A gate that does not know says
 * what it could not read, and says that it is not blocking — a person
 * reading it has to be able to tell the difference between "the check found
 * nothing" and "the check could not tell".
 *
 * A gate that answers about a state names the commit the state was reached
 * at. The payload carries no commit, so the gate cannot say that the pull
 * request was checked at its head; it says which commit it read, and the
 * reader judges the difference.
 *
 * @param read what the gate read
 * @param decision what the gate concluded
 * @param commitSha the commit the state was reached at, when there is one
 * @returns the sentence the person reads
 */
function messageOf(
  read: MergeGateRead,
  decision: MergeGateDecision,
  commitSha: string | null,
): string {
  const checkedAt = commitSha === null ? null : checkedAtSentence(commitSha);
  if (decision.outcome === 'blocked') {
    // The count is the count of the things that are **shown**. A state that
    // holds a blank finding holds nothing a person could act on, and saying
    // "1 thing to fix first" beside no thing at all sends the reader away
    // with no next step (R12).
    const lines = decision.failures.map((failure) => failure.trim()).filter((line) => line !== '');
    if (lines.length === 0) {
      return checkedAt === null ? REASON_MERGE_NO_FIX_NAMED : `${REASON_MERGE_NO_FIX_NAMED} ${checkedAt}`;
    }
    const count = lines.length;
    const things = count === 1 ? '1 thing to fix first' : `${count} things to fix first`;
    const header = `${REASON_MERGE_BLOCKED} — ${things}.`;
    return [header, ...lines, ...(checkedAt === null ? [] : [checkedAt])].join('\n');
  }
  if (decision.outcome === 'cleared') {
    return checkedAt === null ? REASON_MERGE_CLEARED : `${REASON_MERGE_CLEARED} ${checkedAt}`;
  }
  return `${reasonOfUnknown(read)} ${REASON_MERGE_NOT_BLOCKING}`;
}

/**
 * The sentence that says why the gate does not know.
 *
 * The statuses are a closed list, and every one of them has a sentence. The
 * switch is therefore total: a status that is added to the list without a
 * sentence here is a compile error, and the gate says that it could not read
 * what it remembers rather than saying something untrue about the check.
 *
 * The function is exported so that the arms the gate never reaches on its
 * own — the two statuses it decides about before it comes here, and the arm
 * that proves the switch is total — are held by a test rather than by a
 * reading of the code.
 *
 * @param read what the gate read
 * @returns the sentence a person reads
 */
export function reasonOfUnknown(read: MergeGateRead): string {
  if (read.kind === 'missing') {
    return REASON_MERGE_NOT_CHECKED;
  }
  if (read.kind !== 'state') {
    return REASON_MERGE_STATE_UNREADABLE;
  }

  // The state is there and it is not one that clears or holds the pull
  // request: the gate says what the state is, in the words the naming
  // document uses for it.
  switch (read.status) {
    case 'RETURNED_FOR_FIX':
      return REASON_MERGE_SENT_BACK;
    case 'OUTDATED_WITH_MAIN':
      return REASON_MERGE_BEHIND_MAIN;
    case 'MERGED':
      return REASON_MERGE_ALREADY_MERGED;
    case 'CHECKED_WITH_GAPS':
      // The check answered what it could and could not answer everything: the
      // deterministic checks passed and an advisory one could not tell. The
      // gate holds nothing, and it is not a clearance either.
      return REASON_CHECKED_WITH_GAPS;
    case 'NEEDS_FIX':
      // A hold never reaches here: the decision is `blocked` and the
      // sentence of a hold is the one that names the things to fix.
      return REASON_MERGE_BLOCKED;
    case 'READY_FOR_LEAD':
      // A clearance never reaches here either.
      return REASON_MERGE_CLEARED;
    default:
      return assertNever(read.status);
  }
}

/**
 * The proof that a status without a sentence is a mistake.
 *
 * The compiler refuses a status that the switch does not name, so a list of
 * statuses that grows cannot leave the gate without a sentence to say.
 *
 * @param value the status the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the merge gate does not know the status ${String(value)}`);
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOfError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
