export type ModuleName = 'check' | 'decide' | 'watch' | 'trace';

/**
 * The states a pull request can be in.
 *
 * The list is written down once and the type is taken from it, so a state
 * that is added here cannot be a state the rest of the app does not know.
 */
export const PULL_REQUEST_STATUSES = [
  'READY_FOR_LEAD',
  'NEEDS_FIX',
  'RETURNED_FOR_FIX',
  'OUTDATED_WITH_MAIN',
  'MERGED',
] as const;

/** Where a pull request stands in the Check → Decide loop. */
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

export type CheckOutcome = 'pass' | 'fail' | 'unknown' | 'skipped';

/**
 * One thing a deterministic check found.
 *
 * The shape is shared by every check in the core so that the panel and the
 * merge check can render a finding without knowing which check produced it.
 * `kind` is the machine-readable name a caller branches on, `blocking` says
 * whether the finding may stop a merge, `changedFiles` names the concrete
 * files the finding is about, and `message` is the sentence a person reads.
 */
export interface CoreFinding<Kind extends string = string> {
  /** The machine-readable name of what was found. */
  kind: Kind;
  /** Whether this finding may stop a merge. Only a deterministic failure may. */
  blocking: boolean;
  /** The changed files the finding is about. Empty for a finding about a title. */
  changedFiles: string[];
  /** The sentence a person reads, naming the thing it is about. */
  message: string;
}
