/**
 * The audit of one pull request, as the model answered it.
 *
 * The model is a **heuristic**: it flags, and every finding it produces is
 * advisory. Only a deterministic check may hold a pull request, so the audit
 * never says `fail` — it says `flagged`, `clean` or `unknown`, and the
 * findings it carries never block a merge.
 *
 * The messages of the findings are the ones the model wrote, or the ones the
 * grounding gate wrote when it took a claim away from the model. Both are
 * sentences a person reads, and neither is written here.
 */

import type { PrAudit } from '../../../../../src/llm/schemas';
import type { HeuristicFinding, HeuristicResult } from '../../../../../src/core/types';
import { findingSentence } from './reasons';

/** The kinds of finding the audit produces. */
export type AuditFindingKind = 'criterion-uncovered' | 'decision-contradicted' | 'mixed-intent';

/** One thing the audit found. */
export type AuditFinding = HeuristicFinding<AuditFindingKind>;

/**
 * The audit as a contribution to the verdict.
 *
 * @param audit the answer the model gave, already grounded
 * @param issueKey the ticket the pull request is about, when it is about one
 * @returns the heuristic the verdict reads
 */
export function toAuditResult(audit: PrAudit, issueKey: string | null): HeuristicResult {
  const findings: AuditFinding[] = [];

  for (const entry of audit.uncoveredCriteria) {
    findings.push({
      kind: 'criterion-uncovered',
      blocking: false,
      changedFiles: [],
      message: findingSentence(entry.criterion, entry.reason),
      ...(issueKey === null ? {} : { issueKey }),
    });
  }

  for (const entry of audit.contradictions) {
    findings.push({
      kind: 'decision-contradicted',
      blocking: false,
      changedFiles: [...entry.files],
      message: findingSentence(entry.document, entry.reason),
      ...(issueKey === null ? {} : { issueKey }),
    });
  }

  if (audit.mixedIntent.mixed) {
    findings.push({
      kind: 'mixed-intent',
      blocking: false,
      changedFiles: [...audit.mixedIntent.files],
      message: audit.mixedIntent.reason,
      ...(issueKey === null ? {} : { issueKey }),
    });
  }

  if (audit.mixedIntent.couldNotTell) {
    // The model said the diff mixes two intents and pointed at files this
    // pull request never touched. There is nothing a reader can act on, and
    // that is not the same as "it does not mix intents": the audit could not
    // tell, and says so.
    return {
      heuristic: 'context-audit',
      outcome: 'unknown',
      findings,
      degraded: { status: 'unknown', reason: audit.mixedIntent.reason },
    };
  }

  return {
    heuristic: 'context-audit',
    outcome: findings.length > 0 ? 'flagged' : 'clean',
    findings,
    degraded: null,
  };
}
