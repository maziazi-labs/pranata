/**
 * Turning the core's own results into the domain contracts.
 *
 * The checks in `src/core/` were written before the contracts were, and
 * each of them answers in its own shape: the test-evidence check names the
 * source files it covered, the mixed-intent heuristic names the commit
 * titles it read. The verdict needs one shape — a contribution with a name,
 * an outcome, findings and a degradation — so that the panel can render a
 * finding without knowing which check produced it.
 *
 * These two adapters are the bridge. They add nothing and decide nothing:
 * the outcome and the findings are the ones the check already produced.
 */

import type { MixedIntentResult } from './mixedIntentHeuristic';
import type { TestEvidenceResult } from './testEvidence';
import type {
  CheckFinding,
  CheckOutcome,
  CheckResult,
  Degradation,
  HeuristicOutcome,
  HeuristicResult,
} from './types';

/**
 * The degradation of a result that did not answer, if it has one.
 *
 * The reason is the sentence the result already produced: a check that could
 * not answer says so in a finding, and that sentence is what a person reads
 * in the panel. A check that could not decide about several files says so
 * once per file, and **every** one of those sentences is kept: a reason that
 * named only the first file would quietly drop the files the check did not
 * decide about.
 *
 * A result that did not answer and produced no finding has no sentence to
 * give, so it carries no degradation — its outcome still says `unknown` or
 * `skipped`, and the verdict still refuses to call it a pass.
 */
export function degradationOf(
  outcome: CheckOutcome | HeuristicOutcome,
  findings: CheckFinding[],
): Degradation | null {
  if (outcome !== 'unknown' && outcome !== 'skipped') {
    return null;
  }
  const reason = findings
    .map((finding) => finding.message.trim())
    .filter((message) => message.length > 0)
    .join(' ');
  if (reason.length === 0) {
    return null;
  }
  return { status: outcome, reason };
}

/**
 * The test-evidence check as a contribution to the verdict.
 */
export function toCheckResult(result: TestEvidenceResult): CheckResult {
  return {
    check: 'test-evidence',
    outcome: result.outcome,
    findings: result.findings,
    degraded: degradationOf(result.outcome, result.findings),
  };
}

/**
 * The mixed-intent heuristic as a contribution to the verdict.
 *
 * Its findings carry `blocking: false` — a heuristic flags, and only a
 * deterministic check fails.
 */
export function toHeuristicResult(result: MixedIntentResult): HeuristicResult {
  return {
    heuristic: 'mixed-intent',
    outcome: result.outcome,
    findings: result.findings,
    degraded: degradationOf(result.outcome, result.findings),
  };
}
