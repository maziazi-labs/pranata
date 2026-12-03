import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './bugResolver';
import {
  PANEL_BADGE_NOT_TRACED,
  PANEL_BADGE_TRACED,
  PANEL_BADGE_UNKNOWN,
  REASON_AUTHOR_UNMATCHED,
  REASON_PANEL_NOT_TRACED,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_PANEL_TRACED,
  REASON_WORKLOAD_FROM_JIRA,
  REASON_WORKLOAD_UNREADABLE,
  assignRefusedSentence,
  assignUnavailableSentence,
  assignWithoutAuthorSentence,
  assignWithoutCauseSentence,
  assignWithoutIssueSentence,
  assignedSentence,
} from './reasons';
import type { BugAssignAnswer, BugTraceAnswer } from '../../../../../src/core/bugTrace';
import type { ApiResult } from '../../../../../src/api/http';
import type { PullRequestAuthor } from '../../api/bitbucket';
import type { BugAttributionRecord, OwnershipRecordRead } from '../../../../../src/data/ownershipRepo';
import type { TwgOutcome, WorkloadItem } from '../../data/twgClient';

/**
 * The resolver of the Bug Trace panel.
 *
 * The tests here are the three the issue names — the graph answering, the
 * graph falling back to Jira, and a bug nothing was traced to — and the
 * two that keep the design honest: the reading definition writes nothing,
 * and the writing definition writes only for a bug the server itself names.
 */

/** The stands-in for the world the panel reads. */
const fake = vi.hoisted(() => ({
  attribution: null as BugAttributionRecord | null,
  attributionFails: false,
  ownership: null as OwnershipRecordRead | null,
  author: null as ApiResult<PullRequestAuthor> | null,
  workload: null as TwgOutcome<WorkloadItem[]> | null,
  assignment: [] as { issueKey: string; accountId: string }[],
  assignmentResult: null as ApiResult<null> | null,
}));

vi.mock('../../../../../src/data/ownershipRepo', () => ({
  readBugAttribution: async (issueKey: string) => {
    if (fake.attributionFails) throw new Error(`the store of ${issueKey} fell over`);
    return fake.attribution;
  },
  readOwnershipByPrKey: async () => fake.ownership,
}));

vi.mock('../../api/bitbucket', () => ({
  readPullRequestAuthor: async () => fake.author as ApiResult<PullRequestAuthor>,
}));

vi.mock('../../api/jira', () => ({
  assignJiraIssue: async (issueKey: string, accountId: string) => {
    fake.assignment.push({ issueKey, accountId });
    return fake.assignmentResult as ApiResult<null>;
  },
}));

vi.mock('../../data/twgClient', () => ({
  readAssignedWorkItems: async () => fake.workload as TwgOutcome<WorkloadItem[]>,
}));

/** The request the platform delivers to a resolver. */
function request(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): { call: { functionKey: string; payload?: unknown }; context: Record<string, unknown> } {
  return { call: { functionKey, payload }, context };
}

/** The context of a Jira issue panel. */
function context(issueKey: string = 'PROJ-114'): Record<string, unknown> {
  return { extension: { issue: { key: issueKey } } };
}

/** The answer the reading definition gives. */
async function answerOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<BugTraceAnswer> {
  return (await handler(request(functionKey, payload, context))) as BugTraceAnswer;
}

/** The answer the writing definition gives. */
async function assignOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<BugAssignAnswer> {
  return (await handler(request(functionKey, payload, context))) as BugAssignAnswer;
}

/** An attribution that names a pull request. */
function attributionOf(): BugAttributionRecord {
  return {
    prKey: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:42',
    occurredAt: '2026-12-01T10:00:00.000Z',
    source: 'model',
  };
}

/** The merge record of that pull request. */
function ownershipOf(): OwnershipRecordRead {
  return {
    prKey: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:42',
    authorId: '{c4d5e6f7-a8b9-4c0d-8e1f-2a3b4c5d6e7f}',
    reviewerId: null,
    jiraKeys: [],
    mergedAt: '2026-11-30T09:00:00.000Z',
    summary: 'Fix the billing total',
  };
}

/** An author Jira can name. */
function authorOf(): ApiResult<PullRequestAuthor> {
  return {
    ok: true,
    value: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
    status: 200,
  };
}

/** A workload that the graph answered. */
function workloadFromGraph(): TwgOutcome<WorkloadItem[]> {
  return {
    ok: true,
    value: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
    source: 'teamwork-graph',
    failure: null,
    complete: true,
    degradations: [],
  };
}

/** A workload that Jira answered for the graph. */
function workloadFromJira(): TwgOutcome<WorkloadItem[]> {
  return {
    ok: true,
    value: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
    source: 'jira-rest',
    failure: null,
    complete: true,
    degradations: [],
  };
}

beforeEach(() => {
  fake.attribution = attributionOf();
  fake.attributionFails = false;
  fake.ownership = ownershipOf();
  fake.author = authorOf();
  fake.workload = workloadFromGraph();
  fake.assignment = [];
  fake.assignmentResult = { ok: true, value: null, status: 204 };
});

describe('the panel of a bug that was traced to a pull request', () => {
  it('shows the cause and the workload when the graph answers', async () => {
    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.state).toBe('attributed');
    expect(answer.view.badge).toBe(PANEL_BADGE_TRACED);
    expect(answer.view.headline).toBe(REASON_PANEL_TRACED);
    expect(answer.view.issueKey).toBe('PROJ-114');
    expect(answer.view.cause).toEqual({
      prId: 42,
      summary: 'Fix the billing total',
      mergedAt: '2026-11-30T09:00:00.000Z',
      source: 'model',
    });
    expect(answer.view.workload).toEqual({
      items: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
      source: 'teamwork-graph',
      complete: true,
    });
    expect(answer.view.assignable).toBe(true);
    expect(answer.degradations).toEqual([]);
  });

  it('shows the workload of Jira when the graph did not answer', async () => {
    fake.workload = workloadFromJira();

    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.workload?.source).toBe('jira-rest');
    expect(answer.view.workload?.items).toHaveLength(1);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_WORKLOAD_FROM_JIRA,
    );
  });

  it('says that the workload could not be read when neither answered', async () => {
    fake.workload = {
      ok: false,
      value: null,
      source: null,
      failure: { code: 'forbidden', status: 403, reason: REASON_WORKLOAD_UNREADABLE },
      complete: false,
      degradations: [],
    };

    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.workload).toBeNull();
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_WORKLOAD_UNREADABLE,
    );
    // The cause is still there: the workload is not the trace.
    expect(answer.view.state).toBe('attributed');
  });
});

describe('the panel of a bug nothing was traced to', () => {
  it('says that no pull request was traced to it', async () => {
    fake.attribution = null;

    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.state).toBe('unattributed');
    expect(answer.view.badge).toBe(PANEL_BADGE_NOT_TRACED);
    expect(answer.view.headline).toBe(REASON_PANEL_NOT_TRACED);
    expect(answer.view.cause).toBeNull();
    expect(answer.view.workload).toBeNull();
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations).toEqual([]);
  });

  it('says that it could not tell when the store could not be read', async () => {
    fake.attributionFails = true;

    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_STATE_UNREADABLE);
    expect(answer.view.assignable).toBe(false);
  });
});

describe('the panel of a bug whose author Jira cannot name', () => {
  it('does not offer the assignment', async () => {
    fake.author = {
      ok: true,
      value: { accountId: null, displayName: 'Sam Lee' },
      status: 200,
    };

    const answer = await answerOf('getBugTrace', {}, context());

    expect(answer.view.state).toBe('attributed');
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_AUTHOR_UNMATCHED,
    );
  });
});

describe('the assignment of a bug to its author', () => {
  it('assigns the bug and says what it did', async () => {
    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(answer.result).toBe('assigned');
    expect(answer.sentence).toBe(assignedSentence('PROJ-114', 'Sam Lee'));
    expect(answer.issueKey).toBe('PROJ-114');
    expect(fake.assignment).toEqual([
      { issueKey: 'PROJ-114', accountId: '5b10a2844c20165700ede21g' },
    ]);
  });

  it('says that Jira refused the change', async () => {
    fake.assignmentResult = {
      ok: false,
      failure: { code: 'forbidden', status: 403 },
    };

    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(answer.result).toBe('refused');
    expect(answer.sentence).toBe(assignRefusedSentence('PROJ-114'));
  });

  it('says that Jira could not be reached', async () => {
    fake.assignmentResult = {
      ok: false,
      failure: { code: 'unreachable', status: null },
    };

    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(answer.result).toBe('unavailable');
    expect(answer.sentence).toBe(assignUnavailableSentence('PROJ-114'));
  });

  it('does not assign a bug nothing was traced to', async () => {
    fake.attribution = null;

    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(answer.result).toBe('refused');
    // Jira never refused anything here: there was nothing to assign.
    expect(answer.sentence).toBe(assignWithoutCauseSentence('PROJ-114'));
    expect(fake.assignment).toEqual([]);
  });

  it('says that there is nobody to assign the bug to when Jira cannot name the author', async () => {
    fake.author = {
      ok: true,
      value: { accountId: null, displayName: 'Sam Lee' },
      status: 200,
    };

    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(answer.result).toBe('refused');
    expect(answer.sentence).toBe(assignWithoutAuthorSentence('PROJ-114'));
    expect(fake.assignment).toEqual([]);
  });

  it('assigns the bug the server names, not the one the page names', async () => {
    const answer = await assignOf('assignBugToAuthor', { issueKey: 'OTHER-1' }, context('PROJ-114'));

    expect(answer.issueKey).toBe('PROJ-114');
    expect(fake.assignment).toEqual([
      { issueKey: 'PROJ-114', accountId: '5b10a2844c20165700ede21g' },
    ]);
  });

  it('does not assign a bug that nothing names', async () => {
    const answer = await assignOf('assignBugToAuthor', {}, {});

    expect(answer.result).toBe('refused');
    expect(answer.sentence).toBe(assignWithoutIssueSentence());
    expect(fake.assignment).toEqual([]);
  });
});

describe('the shape of the resolver', () => {
  it('holds no catch of its own', () => {
    const source = readFileSync(new URL('./bugResolver.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/catch\s*[({]/);
  });
});
