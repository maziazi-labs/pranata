/**
 * The rules of the Check panel.
 *
 * The panel is the first thing a developer reads about a pull request, so
 * what it says has to be the truth of the check and nothing more. These
 * rules decide **what** the panel says; the sentences it says it with live
 * in `src/modules/check/reasons.ts`, where every other sentence of the
 * module lives.
 *
 * The rules, in one place:
 *
 * - **The state is the answer.** The panel reads the state the Check
 *   pipeline wrote and it decides from that state alone. It does not re-run
 *   the check to know where the pull request stands — the panel that renders
 *   reads, and the run that decides is a separate path.
 * - **A state that could not be read is `unknown`,** and a pull request
 *   nobody has checked yet is `skipped`. Neither is a pass: a check nobody
 *   performed is not a check that passed (R9).
 * - **Only the check's own verdict is a pass or a failure.** `READY_FOR_LEAD`
 *   is a pass, `NEEDS_FIX` is a failure, and every other state — checked
 *   with gaps, sent back, behind `main`, merged — is neither: the check
 *   decided nothing complete about this pull request, and the panel says
 *   which of those it is.
 * - **The count is the count of the things that are shown.** A finding that
 *   is blank is not a thing a person could act on, so it is not counted and
 *   not shown.
 *
 * The rules are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota.
 */

import type { CheckOutcome, Degradation, PullRequestStatus } from './types';

/**
 * The state of a pull request, as the panel reads it.
 *
 * It is the shape the store writes, and it carries the fields the panel
 * shows: where the pull request stands, the commit the answer was reached
 * at, and the findings that hold it.
 */
export interface PanelState {
  /** Where the pull request stands in the Check → Decide loop. */
  status: PullRequestStatus;
  /** The commit the state was reached at. */
  commitSha: string;
  /** When the decision was reached. */
  decidedAt: string;
  /** The findings that hold the pull request. */
  failures: string[];
}

/**
 * What a read of the state of a pull request found.
 *
 * The four kinds are the four things such a read can be: the state is
 * there, nothing is stored for the pull request, the value that is stored
 * is not the shape the app writes, or the store could not be reached.
 */
export type PanelStateRead =
  /** The state of the pull request is there and could be read. */
  | { kind: 'found'; state: PanelState }
  /** Nothing is stored for this pull request. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape the app writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * What the panel concludes about a pull request.
 *
 * The outcome is the vocabulary of the core — `pass`, `fail`, `unknown` and
 * `skipped` — and it is read the way the merge gate reads a status:
 *
 * - `pass` — the check answered and found nothing to fix.
 * - `fail` — the check is holding the pull request.
 * - `unknown` — the app could not read what it remembers, or the check could
 *   not answer everything it was asked.
 * - `skipped` — the check decided nothing about this pull request: nobody
 *   has checked it yet, or its state is one that is not the check's own
 *   verdict (sent back, behind `main`, merged).
 */
export type PanelOutcome = CheckOutcome;

/** What the panel concluded about a pull request. */
export interface PanelDecision {
  /** What the panel concluded. */
  outcome: PanelOutcome;
  /** The status the state held, when there was one. */
  status: PullRequestStatus | null;
  /** The findings that hold the pull request, in the order the state holds them. */
  failures: string[];
  /** How many of the findings are things a person could act on. */
  fixCount: number;
}

/**
 * What the panel concludes about a pull request.
 *
 * The status is read, and only the status decides. A state that could not be
 * read is `unknown`, and a pull request nobody has checked yet is
 * `skipped`: neither is a pass, and neither says that the check found
 * nothing.
 *
 * @param read what the panel read from the store
 * @returns what the panel concludes
 */
export function decidePanel(read: PanelStateRead): PanelDecision {
  if (read.kind === 'missing') {
    return { outcome: 'skipped', status: null, failures: [], fixCount: 0 };
  }
  if (read.kind !== 'found') {
    return { outcome: 'unknown', status: null, failures: [], fixCount: 0 };
  }

  const failures = read.state.failures
    .map((failure) => failure.trim())
    .filter((failure) => failure.length > 0);

  switch (read.state.status) {
    case 'NEEDS_FIX':
      return {
        outcome: 'fail',
        status: read.state.status,
        failures,
        fixCount: failures.length,
      };
    case 'READY_FOR_LEAD':
      return {
        outcome: 'pass',
        status: read.state.status,
        failures: [],
        fixCount: 0,
      };
    case 'CHECKED_WITH_GAPS':
      // The check answered what it could and could not answer everything: the
      // deterministic checks passed and an advisory one could not tell. That
      // is not a pass — a check nobody could finish is not a check that
      // passed (R9) — and it is not a failure either: the check holds
      // nothing.
      return {
        outcome: 'unknown',
        status: read.state.status,
        failures: [],
        fixCount: 0,
      };
    case 'RETURNED_FOR_FIX':
    case 'OUTDATED_WITH_MAIN':
    case 'MERGED':
      // The state is not the check's own verdict: the check decided nothing
      // about this pull request, and the panel says which of these it is.
      return {
        outcome: 'skipped',
        status: read.state.status,
        failures: [],
        fixCount: 0,
      };
    default:
      return assertNever(read.state.status);
  }
}

/**
 * What the panel shows about a pull request.
 *
 * The vocabulary is the core's own: `pass`, `fail`, `unknown` and
 * `skipped`. The badge and the headline are what a person reads, and the
 * sentences they are made of live in `src/modules/check/reasons.ts`.
 */
export interface PanelView {
  /** What the panel concluded. */
  outcome: PanelOutcome;
  /** The short word that says where the pull request stands. */
  badge: string;
  /** The sentence the panel shows under the badge. */
  headline: string;
  /** The things to fix, when the check is holding the pull request. */
  failures: string[];
  /** The sentence that names the commit the state was reached at. */
  checkedAt: string | null;
  /** The status the state held, when there was one. */
  status: PullRequestStatus | null;
}

/**
 * What the panel answers.
 *
 * It is the contract between the server and the page: the server reads the
 * state and puts it in this shape, and the page shows it without knowing
 * where it came from.
 */
export interface PanelAnswer {
  /** What the panel shows. */
  view: PanelView;
  /**
   * What the run could not tell.
   *
   * A panel that only reads knows nothing about the runs that came before
   * it, so this list is empty for a read. A run that a person asked for
   * knows exactly what it could not tell, and it says so here.
   */
  degradations: Degradation[];
}

/**
 * The proof that a status without a rule is a mistake.
 *
 * The compiler refuses a status that the switch does not name, so a list of
 * statuses that grows cannot leave the panel without a rule to follow.
 *
 * @param value the status the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the check panel does not know the status ${String(value)}`);
}
