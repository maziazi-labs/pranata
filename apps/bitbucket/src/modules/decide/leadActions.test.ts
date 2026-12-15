import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  confirmLeadDecision,
  proposeSplitOrFixPlan,
  REASON_LEAD_APPROVE_FAILED,
  REASON_LEAD_COMMENT_FAILED,
  REASON_LEAD_NOT_CONFIRMED,
  REASON_LEAD_PLAN_CHANGED,
  REASON_LEAD_REPOSITORY_CHANGED,
} from './leadActions';
import type { LeadProposal, LeadProposalInput } from './leadActions';
import { approvePullRequest, postPullRequestComment } from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import type { PrRef } from '../../../../../src/core/types';
import { savePrState } from '../../../../../src/data/kvsStore';
import type { WriteScope } from '../../../../../src/data/kvsStore';

vi.mock('../../api/bitbucket', () => ({
  approvePullRequest: vi.fn(),
  postPullRequestComment: vi.fn(),
}));

vi.mock('../../../../../src/data/kvsStore', () => ({
  savePrState: vi.fn(),
}));

/** The pull request the decisions are about. */
const pr: PrRef = { repoUuid: 'repo-uuid-1', prId: 7 };

/** The repository the pull request is in. */
const repository: RepositoryRef = { uuid: 'repo-uuid-1' };

/** The scope the writes happen under. */
const scope: WriteScope = { kind: 'event' };

/**
 * What the first click needs to know.
 *
 * @param overrides the parts of the input the test changes
 * @returns the input
 */
function inputOf(overrides: Partial<LeadProposalInput> = {}): LeadProposalInput {
  return {
    pr,
    commitSha: 'abc123',
    intent: 'split',
    issueKey: 'PROJ-114',
    uncoveredCriteria: ['The gate holds a merge on a failing check'],
    failures: ['The missing test evidence'],
    suggestedOwner: 'Rani',
    ...overrides,
  };
}

describe('proposeSplitOrFixPlan', () => {
  beforeEach(() => {
    vi.mocked(approvePullRequest).mockReset();
    vi.mocked(postPullRequestComment).mockReset();
    vi.mocked(savePrState).mockReset();
  });

  it('changes nothing at all: the first click only proposes', () => {
    const proposal = proposeSplitOrFixPlan(inputOf());

    expect(proposal.plan.intent).toBe('split');
    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('proposes the follow-up the Lead is asked to confirm', () => {
    const proposal = proposeSplitOrFixPlan(inputOf());

    expect(proposal.plan.split?.title).toBe(
      'Follow-up: The gate holds a merge on a failing check',
    );
    expect(proposal.plan.split?.acceptanceCriteria).toEqual([
      'The gate holds a merge on a failing check',
    ]);
    expect(proposal.plan.split?.suggestedOwner).toBe('Rani');
  });

  it('says in the comment what it will post', () => {
    const proposal = proposeSplitOrFixPlan(inputOf());

    expect(proposal.plan.comment).toContain('Follow-up: The gate holds a merge');
    expect(proposal.plan.comment).toContain('The gate holds a merge on a failing check');
    expect(proposal.plan.comment).toContain('Rani');
  });

  it('proposes the fix plan when the Lead sends the pull request back', () => {
    const proposal = proposeSplitOrFixPlan(inputOf({ intent: 'fix' }));

    expect(proposal.plan.fix?.findings).toEqual(['The missing test evidence']);
    expect(proposal.plan.comment).toContain('The missing test evidence');
    expect(proposal.plan.split).toBeNull();
  });
});

describe('confirmLeadDecision', () => {
  /**
   * A proposal to confirm.
   *
   * @param overrides the parts of the input the test changes
   * @returns the proposal
   */
  function proposalOf(overrides: Partial<LeadProposalInput> = {}): LeadProposal {
    return proposeSplitOrFixPlan(inputOf(overrides));
  }

  beforeEach(() => {
    vi.mocked(approvePullRequest).mockReset();
    vi.mocked(postPullRequestComment).mockReset();
    vi.mocked(savePrState).mockReset();
    vi.mocked(approvePullRequest).mockResolvedValue({ ok: true, value: null, status: 200 });
    vi.mocked(postPullRequestComment).mockResolvedValue({ ok: true, value: null, status: 201 });
    vi.mocked(savePrState).mockResolvedValue({
      written: true,
      droppedFindings: 0,
      droppedLines: 0,
      truncatedValues: 0,
    });
  });

  it('writes nothing when the Lead has not confirmed', async () => {
    const result = await confirmLeadDecision({
      proposal: proposalOf(),
      confirmed: false,
      repository,
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.steps[0]?.reason).toBe(REASON_LEAD_NOT_CONFIRMED);
    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('writes nothing when the plan changed between the two clicks', async () => {
    const proposal = proposalOf();
    const changed: LeadProposal = {
      ...proposal,
      plan: { ...proposal.plan, comment: 'A comment nobody proposed.' },
    };

    const result = await confirmLeadDecision({
      proposal: changed,
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.steps[0]?.reason).toBe(REASON_LEAD_PLAN_CHANGED);
    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('writes nothing when the confirmation names another repository', async () => {
    const result = await confirmLeadDecision({
      proposal: proposalOf(),
      confirmed: true,
      repository: { uuid: 'repo-uuid-2' },
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.steps[0]?.reason).toBe(REASON_LEAD_REPOSITORY_CHANGED);
    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('writes nothing when the confirmation names another repository for a send back', async () => {
    const result = await confirmLeadDecision({
      proposal: proposalOf({ intent: 'fix' }),
      confirmed: true,
      repository: { uuid: 'repo-uuid-2' },
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.steps[0]?.reason).toBe(REASON_LEAD_REPOSITORY_CHANGED);
    expect(savePrState).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
  });

  it('accepts a repository that spells the same uuid with braces', async () => {
    const result = await confirmLeadDecision({
      proposal: proposalOf(),
      confirmed: true,
      repository: { uuid: '{repo-uuid-1}' },
      scope,
    });

    expect(result.outcome).toBe('approved-and-split');
    expect(approvePullRequest).toHaveBeenCalledWith({ uuid: '{repo-uuid-1}' }, 7, 'user');
  });

  it('approves the pull request and posts the proposed split', async () => {
    const proposal = proposalOf();

    const result = await confirmLeadDecision({
      proposal,
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('approved-and-split');
    expect(result.steps.map((step) => step.step)).toEqual(['approve', 'comment']);
    expect(approvePullRequest).toHaveBeenCalledWith(repository, 7, 'user');
    expect(postPullRequestComment).toHaveBeenCalledWith(
      repository,
      7,
      proposal.plan.comment,
      'user',
    );
  });

  it('does not comment on a pull request it could not approve', async () => {
    vi.mocked(approvePullRequest).mockResolvedValue({
      ok: false,
      failure: { code: 'forbidden', status: 403 },
    });

    const result = await confirmLeadDecision({
      proposal: proposalOf(),
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.steps[0]?.reason).toBe(REASON_LEAD_APPROVE_FAILED);
    expect(postPullRequestComment).not.toHaveBeenCalled();
  });

  it('says that the approval stands when the comment did not land', async () => {
    vi.mocked(postPullRequestComment).mockResolvedValue({
      ok: false,
      failure: { code: 'server', status: 500 },
    });

    const result = await confirmLeadDecision({
      proposal: proposalOf(),
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('approved-and-split');
    expect(result.steps[1]?.reason).toBe(REASON_LEAD_COMMENT_FAILED);
    expect(result.comment).toBeNull();
  });

  it('sends the pull request back and posts the fix plan', async () => {
    const proposal = proposalOf({ intent: 'fix' });

    const result = await confirmLeadDecision({
      proposal,
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('sent-back');
    expect(result.status).toBe('RETURNED_FOR_FIX');
    expect(savePrState).toHaveBeenCalledWith(
      scope,
      'repo-uuid-1',
      7,
      expect.objectContaining({ status: 'RETURNED_FOR_FIX', commitSha: 'abc123' }),
    );
    expect(postPullRequestComment).toHaveBeenCalledWith(repository, 7, proposal.plan.comment, 'user');
  });

  it('says that the state did not change when the store refused the write', async () => {
    vi.mocked(savePrState).mockRejectedValue(new Error('the store fell over'));

    const result = await confirmLeadDecision({
      proposal: proposalOf({ intent: 'fix' }),
      confirmed: true,
      repository,
      scope,
    });

    expect(result.outcome).toBe('unknown');
    expect(result.status).toBeNull();
    expect(postPullRequestComment).not.toHaveBeenCalled();
  });
});
