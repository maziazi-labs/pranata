/**
 * The two Lead decisions of the Decide module.
 *
 * A Lead reads the reading guide and the drift notice, and then does one of
 * two things: **approve and split the rest** (the code is right, but new
 * requirements appeared) or **send back with a fix plan** (the code does not
 * meet its own ticket). Both are destructive, so both take **two clicks**
 * (R7): the first one proposes, the second one confirms.
 *
 * The rules, in one place:
 *
 * - **The first click changes nothing.** `proposeSplitOrFixPlan` is a pure
 *   function: it reads nothing and writes nothing, and it hands the Lead a
 *   plan to look at. Nothing outside this file can be reached from it.
 * - **The second click is the only thing that writes.** Every mutation of
 *   this module lives in `confirmLeadDecision`, and it refuses to do
 *   anything without an explicit confirmation.
 * - **The plan that is confirmed is the plan that was proposed.** The
 *   proposal carries an id that is the digest of the plan, and the
 *   confirmation recomputes it: a plan that was changed between the two
 *   clicks is refused.
 * - **The confirmation names the same pull request as the proposal.** The
 *   repository of the confirmation is checked against the repository of the
 *   proposal before anything is written: a decision about one pull request
 *   never lands on another one.
 * - **A step that failed is named, and the steps that landed are named
 *   too.** A pull request that was approved and whose comment did not post
 *   is a partial outcome, and it is reported as one — never as a success.
 * - **The writes run as the Lead.** The approval and the comment are made
 *   under the name of the person who confirmed them, so the platform
 *   attributes them to that person and refuses them when that person may not
 *   approve (ECOHELP-195876). A decision nobody made is not made as the
 *   app.
 * - **The split is proposed, not created.** This app is the Bitbucket app:
 *   one manifest cannot carry the Bitbucket scopes together with the Jira
 *   ones, so the app approves the pull request and posts the proposed
 *   follow-up — title, acceptance criteria, suggested owner — as a
 *   structured comment. The Lead carries it into Jira.
 */

import { createHash } from 'node:crypto';

import { approvePullRequest, postPullRequestComment } from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { canonicalJson } from '../../../../../src/core/diffHash';
import type { PullRequestStatus, PrRef } from '../../../../../src/core/types';
import { unwrapUuid } from '../../../../../src/core/uuid';
import { savePrState } from '../../../../../src/data/kvsStore';
import type { WriteScope } from '../../../../../src/data/kvsStore';

/**
 * A drift the Lead read, as the plan needs it.
 *
 * The shape is deliberately narrow: the plan needs the sentence of the drift
 * and nothing else, so a notice from any source that carries one fits.
 */
export interface LeadDrift {
  /** What the drift is, in one sentence. */
  summary: string;
}

/**
 * What the Lead wants to do.
 *
 * The set is closed: a decision that is not one of these two is not a
 * decision this module knows.
 */
export const LEAD_INTENTS = ['split', 'fix'] as const;

/** What the Lead wants to do. */
export type LeadIntent = (typeof LEAD_INTENTS)[number];

/**
 * The follow-up the Lead proposes, when the Lead approves and splits.
 */
export interface SplitProposal {
  /** The title of the work that is out of scope of this pull request. */
  title: string;
  /** The acceptance criteria of that work. */
  acceptanceCriteria: string[];
  /** Who should take it, when a hint is known. */
  suggestedOwner: string | null;
}

/**
 * The work to fix, when the Lead sends the pull request back.
 */
export interface FixProposal {
  /** The findings that hold the pull request, one line each. */
  findings: string[];
}

/**
 * The plan the first click proposes.
 *
 * The comment is part of the plan: what the Lead reads on the second click is
 * exactly what will be posted, so the Lead confirms the text and not a
 * summary of it.
 */
export interface LeadPlan {
  /** What the Lead wants to do. */
  intent: LeadIntent;
  /** The follow-up, when the Lead approves and splits. */
  split: SplitProposal | null;
  /** The work to fix, when the Lead sends the pull request back. */
  fix: FixProposal | null;
  /** The comment the second click posts, verbatim. */
  comment: string;
}

/**
 * The proposal of the first click.
 *
 * It is what the Lead looked at, and it is what the second click confirms.
 */
export interface LeadProposal {
  /** The digest of the plan — the proof that the plan was not changed. */
  id: string;
  /** The pull request the proposal is about. */
  pr: PrRef;
  /** The commit the proposal was made against. */
  commitSha: string;
  /** The plan. */
  plan: LeadPlan;
}

/** What the first click needs to know. */
export interface LeadProposalInput {
  /** The pull request the decision is about. */
  pr: PrRef;
  /** The commit the decision is made against. */
  commitSha: string;
  /** What the Lead wants to do. */
  intent: LeadIntent;
  /** The ticket the pull request is about, when it is about one. */
  issueKey?: string | null;
  /** The acceptance criteria the diff does not address. */
  uncoveredCriteria?: readonly string[];
  /** The drift the ticket shows. */
  drift?: readonly LeadDrift[];
  /** The findings that hold the pull request. */
  failures?: readonly string[];
  /** Who should take the follow-up work, when a hint is known. */
  suggestedOwner?: string | null;
}

/**
 * What the second click needs to know.
 */
export interface ConfirmLeadDecisionInput {
  /** The proposal the Lead looked at. */
  proposal: LeadProposal;
  /**
   * The second click.
   *
   * It is `true` when a person pressed the button. It is `false` — or
   * missing — when anything else asks, and nothing is written then.
   */
  confirmed: boolean;
  /** The repository the pull request is in. */
  repository: RepositoryRef;
  /** The scope the writes happen under. */
  scope: WriteScope;
  /** The moment the decision is carried out at. */
  now?: number;
}

/**
 * What one step of the decision did.
 */
export interface LeadStep {
  /** What the step was. */
  step: 'confirmation' | 'approve' | 'comment' | 'state';
  /** Whether it happened. */
  ok: boolean;
  /** Why it did not happen, when it did not. */
  reason: string | null;
}

/**
 * What the second click ended in.
 */
export interface LeadDecisionResult {
  /** What the decision was. */
  outcome: 'approved-and-split' | 'sent-back' | 'unknown';
  /** The steps, in the order they were tried. */
  steps: LeadStep[];
  /** The status the state holds now, when the decision changed it. */
  status: PullRequestStatus | null;
  /** The comment that was posted, when one was. */
  comment: string | null;
}

/**
 * The sentences the product says when the decision could not be carried out.
 */
export const REASON_LEAD_NOT_CONFIRMED =
  "Nothing was done — the Lead has not confirmed the decision yet.";
export const REASON_LEAD_PLAN_CHANGED =
  "Nothing was done — the plan changed between the proposal and the confirmation.";
export const REASON_LEAD_REPOSITORY_CHANGED =
  "Nothing was done — the repository of the confirmation is not the repository of the proposal.";
export const REASON_LEAD_APPROVE_FAILED =
  'The pull request could not be approved, so nothing was posted.';
export const REASON_LEAD_COMMENT_FAILED =
  'The comment could not be posted.';
export const REASON_LEAD_STATE_FAILED = 'The state of the pull request could not be written.';

/**
 * Proposes the plan of a Lead decision.
 *
 * The function is **pure**: it reads nothing, writes nothing and calls
 * nothing. What it hands back is the plan and the id of that plan — the
 * first click of the two, and the only one that may be taken without a
 * consequence.
 *
 * @param input what the Lead wants to do, and what it is about
 * @returns the proposal
 */
export function proposeSplitOrFixPlan(input: LeadProposalInput): LeadProposal {
  const plan =
    input.intent === 'split' ? splitPlan(input) : fixPlan(input);
  return {
    id: proposalId(input.pr, input.commitSha, plan),
    pr: input.pr,
    commitSha: input.commitSha,
    plan,
  };
}

/**
 * The plan of an *approve and split* decision.
 *
 * The follow-up is the work that is not in this pull request: the
 * acceptance criteria the diff does not address, and the drift the ticket
 * shows. The owner is a hint: when none is known, the plan says so rather
 * than naming nobody.
 *
 * @param input what the Lead wants to do, and what it is about
 * @returns the plan
 */
function splitPlan(input: LeadProposalInput): LeadPlan {
  const criteria = [
    ...(input.uncoveredCriteria ?? []),
    ...(input.drift ?? []).map((notice) => notice.summary),
  ].filter((line) => line.trim().length > 0);

  const split: SplitProposal = {
    title: splitTitle(input, criteria),
    acceptanceCriteria: criteria,
    suggestedOwner: input.suggestedOwner ?? null,
  };

  return { intent: 'split', split, fix: null, comment: splitComment(split, input) };
}

/**
 * The title of the proposed follow-up.
 *
 * @param input what the decision is about
 * @param criteria the acceptance criteria of the follow-up
 * @returns the title
 */
function splitTitle(input: LeadProposalInput, criteria: readonly string[]): string {
  const first = criteria[0];
  if (first !== undefined) {
    const trimmed = first.trim();
    const short = trimmed.length > 72 ? `${trimmed.slice(0, 69)}...` : trimmed;
    return `Follow-up: ${short}`;
  }
  if (input.issueKey !== null && input.issueKey !== undefined && input.issueKey !== '') {
    return `Follow-up work for ${input.issueKey}`;
  }
  return 'Follow-up work for this pull request';
}

/**
 * The comment of an *approve and split* decision.
 *
 * @param split the proposed follow-up
 * @param input what the decision is about
 * @returns the comment
 */
function splitComment(split: SplitProposal, input: LeadProposalInput): string {
  const lines: string[] = [];
  lines.push('**Approved, and the rest of the work is proposed below.**');
  lines.push('');
  lines.push(`**Proposed follow-up:** ${split.title}`);
  lines.push('');
  if (split.acceptanceCriteria.length > 0) {
    lines.push('**Acceptance criteria**');
    for (const criterion of split.acceptanceCriteria) {
      lines.push(`- ${criterion}`);
    }
    lines.push('');
  }
  lines.push(
    `**Suggested owner:** ${split.suggestedOwner ?? 'to be confirmed by the Lead'}`,
  );
  lines.push('');
  lines.push(
    'This pull request was approved. Nothing was created outside it: the work above is proposed, and it is the Lead who carries it into the tracker.',
  );
  if (input.issueKey !== null && input.issueKey !== undefined && input.issueKey !== '') {
    lines.push('');
    lines.push(`It belongs to ${input.issueKey}.`);
  }
  return lines.join('\n');
}

/**
 * The plan of a *send back* decision.
 *
 * The findings are the ones the check found: the plan is what the check
 * holds the pull request for, and the Lead confirms it as it stands.
 *
 * @param input what the Lead wants to do, and what it is about
 * @returns the plan
 */
function fixPlan(input: LeadProposalInput): LeadPlan {
  const findings = (input.failures ?? []).filter((finding) => finding.trim().length > 0);
  const fix: FixProposal = { findings };
  return { intent: 'fix', split: null, fix, comment: fixComment(fix) };
}

/**
 * The comment of a *send back* decision.
 *
 * @param fix the work to fix
 * @returns the comment
 */
function fixComment(fix: FixProposal): string {
  const lines: string[] = [];
  lines.push('**Sent back — here is the plan to fix it.**');
  lines.push('');
  if (fix.findings.length > 0) {
    lines.push('**What the check found**');
    for (const finding of fix.findings) {
      lines.push(`- ${finding}`);
    }
    lines.push('');
  }
  lines.push(
    'The pull request does not meet its own ticket yet. Please address the items above, or say why they do not apply.',
  );
  return lines.join('\n');
}

/**
 * The id of a proposal.
 *
 * The id is the digest of the pull request, the commit and the plan: the
 * second click recomputes it, and a plan that was changed between the two
 * clicks does not match it any more.
 *
 * @param pr the pull request the proposal is about
 * @param commitSha the commit the proposal was made against
 * @param plan the plan
 * @returns the id of the proposal
 */
function proposalId(pr: PrRef, commitSha: string, plan: LeadPlan): string {
  return createHash('sha256')
    .update(canonicalJson({ pr, commitSha, plan }))
    .digest('hex');
}

/**
 * Carries out a Lead decision.
 *
 * This is the only function of this module that writes anything, and it
 * writes only when the Lead confirmed:
 *
 * - **approve and split** — the pull request is approved, and the proposed
 *   follow-up is posted as a comment. A pull request that could not be
 *   approved is not commented on: a comment that says it was approved would
 *   be a lie.
 * - **send back** — the state of the pull request becomes
 *   `RETURNED_FOR_FIX`, and the fix plan is posted as a comment.
 *
 * Every step is reported, the ones that landed and the ones that did not.
 * A step that failed does not undo the steps that landed: it is reported,
 * so that the Lead is told what the state of the pull request is.
 *
 * @param input what the Lead confirmed
 * @returns what the decision ended in
 */
export async function confirmLeadDecision(
  input: ConfirmLeadDecisionInput,
): Promise<LeadDecisionResult> {
  const steps: LeadStep[] = [];

  if (!input.confirmed) {
    // The second click did not happen. Nothing is written, and the Lead is
    // told that nothing was done.
    return {
      outcome: 'unknown',
      steps: [{ step: 'confirmation', ok: false, reason: REASON_LEAD_NOT_CONFIRMED }],
      status: null,
      comment: null,
    };
  }

  const expected = proposalId(input.proposal.pr, input.proposal.commitSha, input.proposal.plan);
  if (expected !== input.proposal.id) {
    // The plan was changed between the two clicks: what would be done is not
    // what was proposed.
    return {
      outcome: 'unknown',
      steps: [{ step: 'confirmation', ok: false, reason: REASON_LEAD_PLAN_CHANGED }],
      status: null,
      comment: null,
    };
  }

  // The repository of the confirmation must be the repository of the proposal.
  // The digest above proves the *plan* was not changed; the repository is a
  // field beside it, and a caller that names another repository would approve
  // and comment on a pull request the Lead never looked at.
  const confirmed = unwrapUuid(input.repository.uuid);
  if (confirmed !== unwrapUuid(input.proposal.pr.repoUuid)) {
    return {
      outcome: 'unknown',
      steps: [{ step: 'confirmation', ok: false, reason: REASON_LEAD_REPOSITORY_CHANGED }],
      status: null,
      comment: null,
    };
  }

  if (input.proposal.plan.intent === 'split') {
    return await carryOutSplit(input, steps);
  }
  return await carryOutFix(input, steps);
}

/**
 * Approves the pull request and posts the proposed follow-up.
 *
 * @param input what the Lead confirmed
 * @param steps the steps that were tried
 * @returns what the decision ended in
 */
async function carryOutSplit(
  input: ConfirmLeadDecisionInput,
  steps: LeadStep[],
): Promise<LeadDecisionResult> {
  const approved = await approvePullRequest(input.repository, input.proposal.pr.prId, 'user');
  if (!approved.ok) {
    steps.push({ step: 'approve', ok: false, reason: REASON_LEAD_APPROVE_FAILED });
    return { outcome: 'unknown', steps, status: null, comment: null };
  }
  steps.push({ step: 'approve', ok: true, reason: null });

  const comment = input.proposal.plan.comment;
  const posted = await postPullRequestComment(
    input.repository,
    input.proposal.pr.prId,
    comment,
    'user',
  );
  if (!posted.ok) {
    steps.push({ step: 'comment', ok: false, reason: REASON_LEAD_COMMENT_FAILED });
    return { outcome: 'approved-and-split', steps, status: null, comment: null };
  }
  steps.push({ step: 'comment', ok: true, reason: null });

  return { outcome: 'approved-and-split', steps, status: null, comment };
}

/**
 * Marks the pull request as sent back and posts the fix plan.
 *
 * @param input what the Lead confirmed
 * @param steps the steps that were tried
 * @returns what the decision ended in
 */
async function carryOutFix(
  input: ConfirmLeadDecisionInput,
  steps: LeadStep[],
): Promise<LeadDecisionResult> {
  const now = input.now ?? Date.now();
  let stored: boolean;
  try {
    await savePrState(
      input.scope,
      input.proposal.pr.repoUuid,
      input.proposal.pr.prId,
      {
        status: 'RETURNED_FOR_FIX',
        commitSha: input.proposal.commitSha,
        decidedAt: new Date(now).toISOString(),
        failures: [],
      },
    );
    // The store skips a write when the state already says the same thing.
    // That is not a failure: the state the Lead wants is the state the
    // pull request has.
    stored = true;
  } catch {
    // The store refused the write. The state the pull request had is still
    // the state it has, and the Lead is told that it was not changed.
    stored = false;
  }
  if (!stored) {
    steps.push({ step: 'state', ok: false, reason: REASON_LEAD_STATE_FAILED });
    return { outcome: 'unknown', steps, status: null, comment: null };
  }
  steps.push({ step: 'state', ok: true, reason: null });

  const comment = input.proposal.plan.comment;
  const posted = await postPullRequestComment(
    input.repository,
    input.proposal.pr.prId,
    comment,
    'user',
  );
  if (!posted.ok) {
    steps.push({ step: 'comment', ok: false, reason: REASON_LEAD_COMMENT_FAILED });
    return { outcome: 'sent-back', steps, status: 'RETURNED_FOR_FIX', comment: null };
  }
  steps.push({ step: 'comment', ok: true, reason: null });

  return { outcome: 'sent-back', steps, status: 'RETURNED_FOR_FIX', comment };
}
