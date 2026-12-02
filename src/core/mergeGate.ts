/**
 * The rules of the merge gate.
 *
 * The merge check is the enforcement surface of Pranata: it is the one place
 * where the app may stop a merge. It may therefore stop a merge for one
 * reason only — a **deterministic failure** of the check.
 *
 * The gate reads what the Check pipeline wrote down and it reads nothing
 * else: no model, no API, no database. It cannot re-run the check, so it
 * cannot decide anything the pipeline has not already decided. What it can
 * do is read the decision and honour it.
 *
 * The rules, in one place:
 *
 * - **Only `NEEDS_FIX` holds a merge.** The pipeline writes that status when
 *   a deterministic check failed with a blocking finding, and nothing else
 *   writes it. The gate reads the status, not the findings: the findings in
 *   the state are the ones that hold the pull request, and the ones that do
 *   not hold it are not in the state at all.
 * - **Advisory findings never hold a merge.** The findings of the audit and
 *   of the mixed-intent heuristic are notes for the reviewer. They never
 *   reach the status, so they never reach the gate.
 * - **A check that could not answer never holds a merge.** A state that is
 *   missing, unreadable or out of reach is `unknown`: the gate says that it
 *   could not tell, and the merge goes through (R9).
 * - **A check that could not answer is never a clearance either.** Only
 *   `READY_FOR_LEAD` says that the check passed, and a gate that does not
 *   know may not say so. `CHECKED_WITH_GAPS` — the deterministic checks
 *   passed and an advisory one could not tell — is such a state: it holds
 *   nothing, and it is not a clearance.
 *
 * The rules are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota.
 */

import type { PullRequestStatus } from './types';

/**
 * What the gate read from the store.
 *
 * The four kinds are the four things a read of the state of a pull request
 * can be: the state is there, nothing is stored for the pull request, the
 * value that is stored is not the shape the app writes, or the store could
 * not be reached.
 */
export type MergeGateRead =
  /** The state of the pull request is there and could be read. */
  | { kind: 'state'; status: PullRequestStatus; failures: readonly string[] }
  /** Nothing is stored for this pull request. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape the app writes. */
  | { kind: 'unreadable' }
  /** The store could not be reached. */
  | { kind: 'unavailable' };

/**
 * What the gate concluded.
 *
 * - `blocked` — the check is holding the pull request, and the merge stops.
 * - `cleared` — the check answered, and it found nothing to fix.
 * - `unknown` — the gate does not know that the check passed. It holds
 *   nothing, and it says so rather than pretending the check passed.
 */
export type MergeGateOutcome = 'blocked' | 'cleared' | 'unknown';

/** The decision of the merge gate. */
export interface MergeGateDecision {
  /** What the gate concluded. */
  outcome: MergeGateOutcome;
  /** Whether the merge is blocked. */
  blocks: boolean;
  /**
   * The findings that hold the pull request.
   *
   * They are the sentences a person reads, and they are empty whenever the
   * gate does not block: a pull request that is not held has nothing to fix.
   */
  failures: readonly string[];
  /**
   * The status the state held, when there was one.
   *
   * It is carried so that a caller can say what the state was without
   * reading the store again — a gate that blocked nothing may still have to
   * name the state it found.
   */
  status: PullRequestStatus | null;
}

/**
 * What the gate concludes about a pull request.
 *
 * The status is read, and only the status decides: `NEEDS_FIX` holds the
 * merge, `READY_FOR_LEAD` clears it, and every other answer is `unknown` —
 * which holds nothing and is not a clearance either. `CHECKED_WITH_GAPS`
 * is one of those: the deterministic checks passed and an advisory one could
 * not tell, so the gate holds nothing.
 *
 * The failures travel with the decision, so that the message a person reads
 * names the things to fix. They are never a reason of their own: a state
 * that carries failures and a status that does not hold the pull request is
 * a state the gate reads as it is — the failures are in the state because
 * the pipeline put them there, and the pipeline is the only thing that
 * writes that status.
 *
 * @param read what the gate read from the store
 * @returns what the gate concludes
 */
export function decideMergeGate(read: MergeGateRead): MergeGateDecision {
  if (read.kind !== 'state') {
    return { outcome: 'unknown', blocks: false, failures: [], status: null };
  }
  if (read.status === 'NEEDS_FIX') {
    return {
      outcome: 'blocked',
      blocks: true,
      failures: [...read.failures],
      status: read.status,
    };
  }
  if (read.status === 'READY_FOR_LEAD') {
    return { outcome: 'cleared', blocks: false, failures: [], status: read.status };
  }
  return { outcome: 'unknown', blocks: false, failures: [], status: read.status };
}
