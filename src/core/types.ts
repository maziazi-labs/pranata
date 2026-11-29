export type ModuleName = 'preflight' | 'tower' | 'drift' | 'blackbox';

export type PullRequestStatus =
  | 'READY_FOR_LEAD'
  | 'NEEDS_FIX'
  | 'RETURNED_FOR_FIX'
  | 'OUTDATED_WITH_MAIN'
  | 'MERGED';

export type CheckOutcome = 'pass' | 'fail' | 'unknown' | 'skipped';
