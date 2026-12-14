export type ModuleName = 'check' | 'decide' | 'watch' | 'trace';

/**
 * The states a pull request can be in.
 *
 * The list is written down once and the type is taken from it, so a state
 * that is added here cannot be a state the rest of the app does not know.
 *
 * `CHECKED_WITH_GAPS` is the state of a run whose **deterministic checks
 * passed** while an **advisory** one could not answer — the model was out of
 * reach, or there was nothing to ask it about. It is neither a pass nor a
 * hold: the check said what it could and could not say everything (R9).
 */
export const PULL_REQUEST_STATUSES = [
  'READY_FOR_LEAD',
  'NEEDS_FIX',
  'CHECKED_WITH_GAPS',
  'RETURNED_FOR_FIX',
  'OUTDATED_WITH_MAIN',
  'MERGED',
] as const;

/** Where a pull request stands in the Check → Decide loop. */
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

/**
 * What the Watch module could do with the list of the open pull requests.
 *
 * `compared` — every open pull request was looked at, and the answer is the
 * whole truth.
 *
 * `not-compared` — the list could not be looked at whole, so the answer may
 * be missing a collision. A radar that could not compare is not a radar that
 * found nothing: the two are told apart, so that an empty answer is never
 * read as "there is no overlap".
 */
export type WatchState = 'compared' | 'not-compared';

/**
 * The decisions the app records.
 *
 * One row of `delivery_event` per decision. The list is written down once
 * and the type is taken from it, so a decision that is added here cannot be
 * a decision the dashboard does not know how to read.
 */
export const DELIVERY_EVENT_TYPES = [
  'CHECK_PASS',
  'CHECK_HOLD',
  'SENT_TO_LEAD',
  'APPROVED',
  'APPROVED_AND_SPLIT',
  'SENT_BACK',
  'WATCH_WARNED',
  'REBASED',
  'BUG_ATTRIBUTED',
  'MERGED',
] as const;

/** One decision the app records. */
export type DeliveryEventType = (typeof DELIVERY_EVENT_TYPES)[number];

/**
 * The outcome of a deterministic check.
 *
 * `pass` and `fail` are answers; `unknown` is "could not tell"; `skipped` is
 * "did not apply". The last two are not passes: they say that the check did
 * not happen, and they never block a merge.
 *
 * The list is written down once, like the pull request states, so that the
 * guards that check an outcome cannot drift away from the type.
 */
export const CHECK_OUTCOMES = ['pass', 'fail', 'unknown', 'skipped'] as const;

/** What a deterministic check concluded. */
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

/**
 * The outcome of a heuristic.
 *
 * A heuristic has no business saying `fail`, because `fail` elsewhere means
 * "this may stop a merge". It says `flagged`, and every finding it produces
 * carries `blocking: false`.
 */
export const HEURISTIC_OUTCOMES = ['clean', 'flagged', 'unknown'] as const;

/** What a heuristic concluded, in its own vocabulary. */
export type HeuristicOutcome = (typeof HEURISTIC_OUTCOMES)[number];

/**
 * What a changed path is, as far as the deterministic rules are concerned.
 *
 * It is written down here, next to the other vocabularies, because a file
 * that the checks classify is a domain fact rather than a detail of one
 * check.
 */
export const CHANGED_FILE_KINDS = [
  'source',
  'test',
  'documentation',
  'configuration',
  'asset',
  'ignored',
] as const;

/** What a changed path is, as far as the deterministic rules are concerned. */
export type ChangedFileKind = (typeof CHANGED_FILE_KINDS)[number];

/**
 * What happened to a changed file.
 *
 * The first four are the statuses this app understands. The fifth is what
 * the app says when the platform reported a status it does not know: the
 * file is still a changed file, and dropping it because its status was new
 * would lose it from the check for no reason.
 *
 * The platform's diffstat was measured on the dev site on 2026-11-30: each
 * entry carries a `status`, the two line counts and an `old` and a `new`
 * path. The values it uses for `status` are not written down anywhere we
 * can check, which is why the last word here is `unknown` rather than a
 * guess.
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
 * The path is the file's **new** path, or its **old** path when the file was
 * removed — a removed file has no new one. The line counts are the ones the
 * platform's diffstat reports for that file.
 *
 * This is the domain contract, not the wire shape: the boundary turns the
 * platform's diffstat into these, and everything above the boundary works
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
 * rejects the braced form, and the boundary unwraps it once. `isPrRef()`
 * refuses the braced form, so a value that reached the domain without being
 * unwrapped is caught rather than used to build a key.
 */
export interface PrRef {
  /** The UUID of the repository the pull request belongs to, unwrapped. */
  repoUuid: string;
  /** The number of the pull request. */
  prId: number;
  /**
   * The workspace the repository is in, when it is known.
   *
   * The platform addresses a repository under its workspace and its slug,
   * and never under the repository alone: a read that names only the uuid
   * is answered with "there is no such thing" (measured 2026-12-09 against
   * the Bitbucket Cloud API). The workspace is the slug of the workspace or
   * the uuid of it — the uuid with the braces the platform spells it with.
   *
   * It is optional because it is not always known: a panel whose context
   * names no workspace knows only the repository, and a reference that
   * carries a name the platform does not know is worse than one that
   * carries none.
   */
  workspace?: string;
}

/**
 * Where a repository lives, as far as the app knows it.
 *
 * The platform addresses a repository under its **workspace** and its
 * **slug**, and never under the repository alone: a read that names only the
 * uuid is answered with "there is no such thing" (measured 2026-12-09
 * against the Bitbucket Cloud API). Every read therefore has to carry the
 * workspace, and the app has to remember it — the pull request that a panel
 * is about carries no workspace of its own, and neither does a scheduled run.
 *
 * The three fields are what the app learns about the address, and all three
 * are optional: an address that is half known is still worth carrying, and a
 * field that is not known is simply absent.
 */
export interface RepositoryAddress {
  /**
   * The workspace the repository is in.
   *
   * The workspace is known under its slug and under its uuid, and the uuid is
   * spelled with the braces the platform spells it with. A uuid that lost its
   * braces is a uuid and not a slug: the two are answered under two
   * different paths.
   */
  workspace?: string | undefined;
  /** The slug of the repository. */
  slug?: string | undefined;
  /**
   * The spelling of the repository's path that the platform answered with —
   * the text under `/2.0/repositories`.
   *
   * It is carried so that a later read of the same repository does not have
   * to ask again for a spelling the platform has already refused.
   */
  root?: string | undefined;
}

/**
 * Why a check could not give a full answer.
 *
 * `unknown` means the check could not be performed — the model was not
 * enabled, the context could not be read. `skipped` means the check did not
 * apply — there is no Confluence on this site, so there is nothing to drift
 * from. Neither is a pass, and neither blocks a merge.
 */
export const DEGRADED_STATUSES = ['unknown', 'skipped'] as const;

/** Why a check could not give a full answer. */
export type DegradedStatus = (typeof DEGRADED_STATUSES)[number];

/**
 * A check that could not answer, and why.
 *
 * `reason` is the sentence a person reads, and it is the sentence fixed in
 * the naming document: "Couldn't check this one — Rovo isn't enabled on this
 * site." A degradation without a reason is a stack trace in a panel, so
 * `isDegradation()` refuses one.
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
 * One thing a heuristic found.
 *
 * The `blocking` flag is narrowed to `false` in the type, not only in the
 * code that writes it: a heuristic flags, and a flag never stops a merge.
 * The two vocabularies are separate on purpose.
 */
export interface HeuristicFinding<Kind extends string = string> extends CheckFinding<Kind> {
  /** A heuristic never stops a merge. */
  blocking: false;
}

/**
 * What a contributor to the check found, and what it could not answer.
 *
 * Both kinds of contributor produce findings and both can degrade, so the
 * two share this shape and differ only in the word they answer with.
 */
export interface Contribution<F extends CoreFinding = CheckFinding> {
  /** The findings it produced, in the order it produced them. */
  findings: F[];
  /**
   * Set when it could not give a full answer.
   *
   * The **state** of the degradation is the outcome itself (`unknown` or
   * `skipped`); this field carries the reason for it. A result that carries
   * a degradation has not answered, so the degradation is read instead of
   * the outcome — except for a failure, which is read first and is never
   * softened by anything.
   */
  degraded: Degradation | null;
}

/**
 * What one deterministic check concluded about a pull request.
 *
 * The invariant, in one sentence: **a result that answered has an outcome of
 * `pass` or `fail` and carries no degradation; a result that did not answer
 * has an outcome of `unknown` or `skipped`, and its degradation — when it
 * has one — says which of the two it was.**
 *
 * The rule that reads a result is `effectiveCheckOutcome()`, which holds
 * even when a caller breaks the invariant: a failure is never softened, and
 * a degradation that disagrees with the outcome is read as `unknown`, the
 * conservative answer. `isCheckResult()` refuses the broken combinations at
 * a boundary, so a value that arrives from outside cannot carry them.
 */
export interface CheckResult extends Contribution<CheckFinding> {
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
export interface HeuristicResult extends Contribution<HeuristicFinding> {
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
