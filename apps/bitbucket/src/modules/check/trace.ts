/**
 * The trace of one run of the Check pipeline.
 *
 * A run of the pipeline decides something — a verdict, or the fact that it
 * decided nothing — and writes it down. What it does not do is say anything
 * about itself: the state store holds the verdict of a run that reached one,
 * and it holds nothing at all of a run that decided nothing. The line this
 * module builds is that trace: the pull request, the verdict, the checks
 * that could not tell and why, and whether the model was asked at all.
 *
 * The line is a **log line**, not a sentence a person reads in a panel. It
 * carries the name of the state the run reached and the sentences the naming
 * document fixes, and it invents no new one: nothing in it is a claim about
 * latency, duration or credit, because the app cannot observe those.
 */

import type { PrRef, PullRequestStatus } from '../../../../../src/core/types';

/** Where the answer of the audit came from. */
export type AuditAnswer = 'from-cache' | 'from-model' | 'none';

/** One thing that could not be told, and the name of the thing it belongs to. */
export interface TraceDegradation {
  /**
   * The name of the check or the heuristic that could not tell —
   * `test-evidence`, `mixed-intent`, `context-audit` — or `null` when the
   * run itself could not do something, outside any check.
   */
  name: string | null;
  /** The sentence the check gave. */
  reason: string;
}

/** What one run of the pipeline says about itself. */
export interface CheckTrace {
  /** The pull request the run was about. */
  pr: PrRef;
  /** The state the run reached, or `null` when it reached none. */
  status: PullRequestStatus | null;
  /** The checks that could not tell, and the reasons they gave. */
  degraded: TraceDegradation[];
  /** Where the answer of the audit came from. */
  answer: AuditAnswer;
}

/**
 * The line one run of the pipeline leaves.
 *
 * The line names the pull request and the state the run reached — or says
 * that the run reached none — the checks that could not tell and the reasons
 * they gave, and whether the audit answered from the cache or from the model.
 * It carries no number that was not measured.
 *
 * @param trace what the run says about itself
 * @returns the line the run leaves in the log of the app
 */
export function traceLine(trace: CheckTrace): string {
  const pr = `${trace.pr.repoUuid}#${trace.pr.prId}`;
  const verdict = trace.status ?? 'no verdict';
  const degraded =
    trace.degraded.length === 0
      ? 'none'
      : trace.degraded
          .map((entry) => `${entry.name ?? 'the run'}: ${entry.reason}`)
          .join(' | ');
  return `pranata: check of ${pr}: ${verdict}; degraded: ${degraded}; audit: ${answerOf(trace.answer)}`;
}

/**
 * The words the audit is described in.
 *
 * @param answer where the answer of the audit came from
 * @returns the words the line uses
 */
function answerOf(answer: AuditAnswer): string {
  if (answer === 'from-cache') return 'from the cache';
  if (answer === 'from-model') return 'from the model';
  return 'no answer';
}
