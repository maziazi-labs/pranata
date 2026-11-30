/**
 * The rules that read a verdict.
 *
 * A verdict is a value: the pull request it is about, the deterministic
 * checks that ran and the heuristics that ran. Everything else — the
 * outcome, the findings, the degradations, whether the check holds the pull
 * request — is **read off it** by the functions below rather than stored in
 * it. A stored summary could disagree with the parts it summarises; a
 * derived one cannot, and every rule here is a pure function over plain
 * data, so it is unit-tested without a tunnel, a dev site or a quota.
 *
 * The rules, in one place:
 *
 * - **Only a deterministic failure holds the pull request.** A heuristic
 *   flags, and every finding it produces carries `blocking: false`; a check
 *   that could not answer is `unknown` and holds nothing (R9).
 * - **A check that could not answer is never a pass.** A result that says
 *   `pass` and carries a degradation has not answered, so the degradation is
 *   read before the outcome in that case.
 * - **Nothing that ran is nothing.** A verdict whose deterministic checks
 *   never ran is `unknown`, not `pass`: a check nobody performed is not a
 *   check that passed.
 *
 * Where the rules sit: this is the **Check pipeline's** gate — the step in
 * the Check pipeline that decides whether the pull request is cleared or
 * held. The merge check is a different thing: it reads the status the
 * pipeline wrote to KVS and blocks on `NEEDS_FIX`. It never recomputes a
 * verdict, because it must not run anything (see the use cases, module 1).
 */

import type {
  CheckFinding,
  CheckOutcome,
  CheckResult,
  CheckVerdict,
  Degradation,
  HeuristicResult,
} from './types';

/**
 * The outcome a deterministic check contributes to the verdict.
 *
 * A failure is never softened: if the check found something, the verdict has
 * to be able to say so, whatever else the result carries. Otherwise the
 * outcome is the answer — `unknown` and `skipped` are answers of their own —
 * except for the one contradiction that matters: a result that says `pass`
 * and carries a degradation has not answered, and the degradation is read
 * instead.
 */
export function effectiveCheckOutcome(result: CheckResult): CheckOutcome {
  if (result.outcome === 'fail') {
    return 'fail';
  }
  if (result.outcome === 'pass' && result.degraded !== null) {
    return result.degraded.status;
  }
  return result.outcome;
}

/**
 * The outcome a heuristic contributes to the verdict.
 *
 * `clean` and `flagged` both contribute `pass`: a flag is advisory and its
 * findings carry `blocking: false`, so it never holds a pull request. A
 * heuristic that could not tell contributes `unknown`, because "couldn't
 * check" is what a person has to read (R9).
 */
export function effectiveHeuristicOutcome(result: HeuristicResult): CheckOutcome {
  if (result.outcome === 'unknown') {
    return 'unknown';
  }
  if (result.degraded !== null) {
    return result.degraded.status;
  }
  return 'pass';
}

/**
 * What the check concluded about the pull request, as a whole.
 *
 * The order is deliberate: a failure wins over everything, an unknown comes
 * next, and a verdict made only of skipped checks is `skipped` rather than
 * `pass`. A verdict with no deterministic check at all is `unknown` — the
 * checks that were supposed to run did not, and nothing was decided.
 */
export function verdictOutcome(verdict: CheckVerdict): CheckOutcome {
  if (verdict.checks.length === 0) {
    return 'unknown';
  }

  const outcomes = [
    ...verdict.checks.map(effectiveCheckOutcome),
    ...verdict.heuristics.map(effectiveHeuristicOutcome),
  ];

  if (outcomes.includes('fail')) {
    return 'fail';
  }
  if (outcomes.includes('unknown')) {
    return 'unknown';
  }
  if (outcomes.every((outcome) => outcome === 'skipped')) {
    return 'skipped';
  }
  return 'pass';
}

/**
 * The findings of every contributor, in the order the contributors ran.
 *
 * The heuristic findings come last: they are advisory, and a reader who
 * stops at the first finding should have read the blocking ones first.
 */
export function verdictFindings(verdict: CheckVerdict): CheckFinding[] {
  return [
    ...verdict.checks.flatMap((check) => check.findings),
    ...verdict.heuristics.flatMap((heuristic) => heuristic.findings),
  ];
}

/**
 * The degradations of every contributor, in the order the contributors ran.
 *
 * Each one carries the sentence a person reads, so a panel can say what was
 * missing instead of showing a check that silently did nothing.
 */
export function verdictDegradations(verdict: CheckVerdict): Degradation[] {
  return [
    ...verdict.checks.flatMap((check) => (check.degraded === null ? [] : [check.degraded])),
    ...verdict.heuristics.flatMap((heuristic) =>
      heuristic.degraded === null ? [] : [heuristic.degraded],
    ),
  ];
}

/**
 * Whether the check holds the pull request.
 *
 * This is the Check pipeline's gate: it decides whether the pipeline writes
 * `NEEDS_FIX` or `READY_FOR_LEAD`. The merge check does not call it — the
 * merge check reads the status the pipeline wrote and blocks on
 * `NEEDS_FIX`, and nothing else (see the use cases, module 1).
 *
 * A pull request is held when a deterministic check **failed** and one of
 * its findings says it may stop a merge — the outcome and the finding are
 * read together, because a finding that does not block is a note for the
 * reviewer, not a hold.
 *
 * A check that could not answer holds nothing: it reports `unknown` and the
 * reason (R9). A heuristic holds nothing at all.
 */
export function verdictBlocks(verdict: CheckVerdict): boolean {
  return verdict.checks.some(
    (check) =>
      effectiveCheckOutcome(check) === 'fail' &&
      check.findings.some((finding) => finding.blocking),
  );
}
