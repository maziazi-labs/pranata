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

/**
 * The outcome of a deterministic check.
 *
 * `pass` and `fail` are answers; `unknown` is "could not tell"; `skipped` is
 * "did not apply". The last two are not passes: they say that the check did
 * not happen, and they never block a merge.
 */
export type CheckOutcome = 'pass' | 'fail' | 'unknown' | 'skipped';

/**
 * The outcome of a heuristic.
 *
 * A heuristic has no business saying `fail`, because `fail` elsewhere means
 * "this may stop a merge". It says `flagged`, and every finding it produces
 * carries `blocking: false`.
 */
export type HeuristicOutcome = 'clean' | 'flagged' | 'unknown';

/**
 * What a changed path is, as far as the deterministic rules are concerned.
 *
 * It is written down here, next to the other vocabularies, because a file
 * that the checks classify is a domain fact rather than a detail of one
 * check.
 */
export type ChangedFileKind =
  | 'source'
  | 'test'
  | 'documentation'
  | 'configuration'
  | 'asset'
  | 'ignored';

/**
 * What happened to a changed file.
 *
 * The first four are the statuses the platform's diffstat documents. The
 * fifth is what the app says when the platform reported a status it does not
 * document: the file is still a changed file, and dropping it because its
 * status was new would lose it from the check for no reason.
 */
export const CHANGED_FILE_STATUSES = [
  'added',
  'modified',
  'removed',
  'renamed',
  'unknown',
] as const;

/** What happened to a changed file. */
export type ChangedFileStatus = (typeof CHANGED_FILE_STATUSES)[number];

/**
 * One file a pull request changed.
 *
 * The shape is what the platform's diffstat gives: the path, what happened
 * to it, and how many lines moved. For a removed file the path is the **old**
 * path, because a removed file has no new one.
 *
 * This is the domain contract, not the wire shape: the boundary turns the
 * paginated diffstat into these, and everything above the boundary works
 * with them.
 */
export interface ChangedFile {
  /** The path of the file, relative to the root of the repository. */
  path: string;
  /** What happened to it. */
  status: ChangedFileStatus;
  /** How many lines the change added. */
  linesAdded: number;
  /** How many lines the change removed. */
  linesRemoved: number;
}

/**
 * A pull request, as the domain refers to it: a repository and a number.
 *
 * The repository UUID is **unwrapped** — no braces — because Forge storage
 * rejects the braced form, and the boundary unwraps it once.
 */
export interface PrRef {
  /** The UUID of the repository the pull request belongs to, unwrapped. */
  repoUuid: string;
  /** The number of the pull request. */
  prId: number;
}

/**
 * Why a check could not give a full answer.
 *
 * `unknown` means the check could not be performed — the model was not
 * enabled, the context could not be read. `skipped` means the check did not
 * apply — there is no Confluence on this site, so there is nothing to drift
 * from. Neither is a pass, and neither blocks a merge.
 */
export type DegradedStatus = 'unknown' | 'skipped';

/**
 * A check that could not answer, and why.
 *
 * `reason` is the sentence a person reads: "Rovo isn't enabled on this
 * site". A degradation without a reason is a stack trace in a panel.
 */
export interface Degradation {
  /** Whether the check could not be performed or did not apply. */
  status: DegradedStatus;
  /** The sentence a person reads, naming what was missing. */
  reason: string;
}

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

/**
 * One thing the check found.
 *
 * A finding names the file it is about — in `changedFiles` — and, when the
 * finding is about a ticket, the ticket itself. The panel shows both, so a
 * finding that cannot name its ticket is a finding the developer cannot act
 * on.
 */
export interface CheckFinding<Kind extends string = string> extends CoreFinding<Kind> {
  /** The key of the Jira issue the finding is about, when it is about one. */
  issueKey?: string | undefined;
}

/**
 * What a contributor to the check found, and what it could not answer.
 *
 * Both kinds of contributor produce findings and both can degrade, so the
 * two share this shape and differ only in the word they answer with.
 */
export interface Contribution {
  /** The findings it produced, in the order it produced them. */
  findings: CheckFinding[];
  /** Set when it could not give a full answer. */
  degraded: Degradation | null;
}

/**
 * What one deterministic check concluded about a pull request.
 *
 * The invariant a caller can rely on: a result that is degraded has an
 * outcome equal to its degradation's status, and a result that is not
 * degraded has an outcome of `pass` or `fail`. `verdictOutcome()` reads the
 * degradation first, so a result that says `pass` and carries a degradation
 * cannot reach a verdict as a pass.
 */
export interface CheckResult extends Contribution {
  /** The name of the check that ran, for example `test-evidence`. */
  check: string;
  /** What the check concluded. */
  outcome: CheckOutcome;
}

/**
 * What one heuristic concluded about a pull request.
 *
 * Its findings never block a merge: a heuristic flags, and only a
 * deterministic check fails.
 */
export interface HeuristicResult extends Contribution {
  /** The name of the heuristic that ran, for example `mixed-intent`. */
  heuristic: string;
  /** What the heuristic concluded, in its own vocabulary. */
  outcome: HeuristicOutcome;
}

/**
 * What the check concluded about a pull request.
 *
 * The verdict holds the contributors, not a summary of them: the outcome,
 * the findings and the degradations are all read off it by
 * `verdictOutcome()`, `verdictFindings()` and `verdictDegradations()`. A
 * stored summary could disagree with the parts it summarises; a derived one
 * cannot.
 */
export interface CheckVerdict {
  /** The pull request the verdict is about. */
  pr: PrRef;
  /** The deterministic checks that ran. */
  checks: CheckResult[];
  /** The heuristics that ran. */
  heuristics: HeuristicResult[];
}
