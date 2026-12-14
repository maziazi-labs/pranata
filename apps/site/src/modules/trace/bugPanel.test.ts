import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assignBugToAuthor, readBugTrace } from './bugPanel';
import {
  PANEL_BADGE_NO_OWNER,
  PANEL_BADGE_OWNER_NAMED,
  PANEL_BADGE_UNKNOWN,
  REASON_ISSUE_NOT_READABLE,
  REASON_ISSUE_UNREADABLE,
  REASON_MODULE_SEARCH_NOT_READABLE,
  REASON_MODULE_SEARCH_UNREADABLE,
  REASON_PANEL_NO_OWNER,
  REASON_PANEL_OWNER_NAMED,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_WORKLOAD_FROM_JIRA,
  REASON_WORKLOAD_UNREADABLE,
  assignWithoutOwnerSentence,
  assignedSentence,
} from './reasons';
import type { BugAssignAnswer, BugTraceAnswer } from '../../../../../src/core/bugTrace';
import type { ApiResult } from '../../../../../src/api/http';
import type { JiraIssueRead, JiraModuleMention } from '../../api/jira';
import type { TwgOutcome, WorkloadItem } from '../../data/twgClient';

/**
 * The panel of a bug.
 *
 * The panel names the likely owner of a bug, and it names no pull request:
 * the pull request that caused a bug lives in the other app of Pranata, and
 * this app may not read it.
 */

// The scope of the report is read by the attribution, and the attribution
// reaches the store and the model — neither of which the panel touches. They
// are stood in for, so that the panel can be read without a Forge runtime.
vi.mock('@forge/sql', () => ({
  sql: {},
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: async () => ({}),
  list: async () => [],
}));

/** The stand-in for the world the panel reads. */
const fake = vi.hoisted(() => ({
  bug: null as ApiResult<JiraIssueRead> | null,
  mentions: new Map<string, ApiResult<JiraModuleMention[]>>(),
  searches: [] as string[],
  excluded: [] as (string | undefined)[],
  workload: null as TwgOutcome<WorkloadItem[]> | null,
  assignment: [] as { issueKey: string; accountId: string }[],
  assignmentResult: null as ApiResult<null> | null,
}));

vi.mock('../../api/jira', () => ({
  readJiraIssue: async () => fake.bug as ApiResult<JiraIssueRead>,
  readIssuesMentioningModule: async (prefix: string, excludeKey?: string) => {
    fake.searches.push(prefix);
    fake.excluded.push(excludeKey);
    const answer = fake.mentions.get(prefix);
    if (answer === undefined) {
      return { ok: false, failure: { code: 'not_found', status: 404 } };
    }
    return answer;
  },
  assignJiraIssue: async (issueKey: string, accountId: string) => {
    fake.assignment.push({ issueKey, accountId });
    return fake.assignmentResult as ApiResult<null>;
  },
}));

vi.mock('../../data/twgClient', () => ({
  readAssignedWorkItems: async () => fake.workload as TwgOutcome<WorkloadItem[]>,
}));

/** A bug whose report names the files it is about. */
function bugOf(summary: string): ApiResult<JiraIssueRead> {
  return {
    ok: true,
    value: {
      issue: { key: 'PROJ-114', fields: { summary } },
      refusedCriteriaFields: [],
      unreadableCriteriaFields: [],
      unreadableFields: [],
      siteHost: null,
    },
    status: 200,
  };
}

/** One issue that mentions a module, and the person it is assigned to. */
function mentionOf(
  accountId: string,
  updated: string,
  displayName: string | null = 'Sam Lee',
): JiraModuleMention {
  return { accountId, displayName, updated };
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

beforeEach(() => {
  fake.bug = bugOf('The export of src/core/billing.ts is wrong');
  fake.mentions = new Map([
    [
      'src/core',
      {
        ok: true,
        value: [
          mentionOf('5b10a2844c20165700ede21g', '2026-11-30T09:00:00.000Z'),
          mentionOf('5b10a2844c20165700ede21g', '2026-12-01T09:00:00.000Z'),
          mentionOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', '2026-11-20T09:00:00.000Z'),
        ],
        status: 200,
      } as ApiResult<JiraModuleMention[]>,
    ],
  ]);
  fake.searches = [];
  fake.excluded = [];
  fake.workload = workloadFromGraph();
  fake.assignment = [];
  fake.assignmentResult = { ok: true, value: null, status: 204 };
});

describe('the panel of a bug', () => {
  it('names the owner who carries the most of the issues that mention the module', async () => {
    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('named');
    expect(answer.view.badge).toBe(PANEL_BADGE_OWNER_NAMED);
    expect(answer.view.headline).toBe(REASON_PANEL_OWNER_NAMED);
    expect(answer.view.owner).toEqual({
      accountId: '5b10a2844c20165700ede21g',
      displayName: 'Sam Lee',
    });
    expect(answer.view.modules).toEqual(['src/core']);
    expect(answer.view.assignable).toBe(true);
    expect(answer.view.issueKey).toBe('PROJ-114');
    expect(answer.degradations).toEqual([]);
  });

  it('shows the workload of the owner when the graph answers', async () => {
    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.workload).toEqual({
      items: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
      source: 'teamwork-graph',
      complete: true,
    });
  });

  it('shows the workload of Jira when the graph did not answer', async () => {
    fake.workload = {
      ok: true,
      value: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
      source: 'jira-rest',
      failure: null,
      complete: true,
      degradations: [],
    };

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.workload?.source).toBe('jira-rest');
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_WORKLOAD_FROM_JIRA,
    );
  });

  it('names no pull request at all', async () => {
    const answer = await readBugTrace('PROJ-114');

    // The view carries the owner and the modules, and nothing that names
    // where the bug came from: this app may not read the pull request.
    expect(Object.keys(answer.view).sort()).toEqual([
      'assignable',
      'badge',
      'headline',
      'issueKey',
      'modules',
      'owner',
      'state',
      'workload',
    ]);
  });

  it('looks for at most three modules', async () => {
    fake.bug = bugOf(
      'src/core/one.ts, src/core/two.ts, src/api/three.ts, src/api/four.ts, src/ui/five.ts',
    );
    fake.mentions = new Map([
      ['src/core', { ok: true, value: [], status: 200 } as ApiResult<JiraModuleMention[]>],
    ]);

    const answer = await readBugTrace('PROJ-114');

    expect(fake.searches).toHaveLength(3);
    expect(answer.view.modules).toHaveLength(3);
  });

  it('leaves the bug itself out of the search for the owner', async () => {
    await readBugTrace('PROJ-114');

    // The bug names the module and it is assigned to whoever reported it,
    // so counting it would make the reporter the likely owner of their own
    // bug.
    expect(fake.excluded).toEqual(['PROJ-114']);
  });
});

describe('the panel of a bug nobody carries', () => {
  it('says that no issue that names the module is assigned', async () => {
    fake.mentions = new Map([
      ['src/core', { ok: true, value: [], status: 200 } as ApiResult<JiraModuleMention[]>],
    ]);

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('none');
    expect(answer.view.badge).toBe(PANEL_BADGE_NO_OWNER);
    expect(answer.view.headline).toBe(REASON_PANEL_NO_OWNER);
    expect(answer.view.owner).toBeNull();
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations).toEqual([]);
  });

  it('says the same when the bug names no module at all', async () => {
    fake.bug = bugOf('The export is wrong');

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('none');
    expect(answer.view.modules).toEqual([]);
    expect(fake.searches).toHaveLength(0);
  });
});

describe('the panel of a bug the app could not read', () => {
  it('says that it could not tell when the bug could not be read', async () => {
    fake.bug = { ok: false, failure: { code: 'unreadable', status: null } };

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_STATE_UNREADABLE);
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_ISSUE_UNREADABLE,
    );
  });

  it('says that this account may not read the bug when the platform forbids the read', async () => {
    // The read runs as the person who is looking, so a refusal is a ticket
    // this account may not read — and the panel says that, rather than that
    // the bug could not be read at all.
    fake.bug = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_ISSUE_NOT_READABLE,
    );
    expect(answer.degradations.map((degradation) => degradation.reason)).not.toContain(
      REASON_ISSUE_UNREADABLE,
    );
  });

  it('says that this account may not read the bug when the bug is not there either', async () => {
    // Jira answers 404 for an issue the account may not read as well as for
    // one that is not there, so the two look the same from the outside. The
    // panel says the same thing for both: this account may not read it.
    fake.bug = { ok: false, failure: { code: 'not_found', status: 404 } };

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_ISSUE_NOT_READABLE,
    );
    expect(answer.degradations.map((degradation) => degradation.reason)).not.toContain(
      REASON_ISSUE_UNREADABLE,
    );
  });

  it('says that it could not tell when the issues that mention the module could not be read', async () => {
    fake.mentions = new Map([
      [
        'src/core',
        { ok: false, failure: { code: 'server', status: 500 } } as ApiResult<JiraModuleMention[]>,
      ],
    ]);

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.owner).toBeNull();
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODULE_SEARCH_UNREADABLE,
    );
  });

  it('says that this account may not read the issues that mention the module when the platform forbids the read', async () => {
    // The search is made as the person who is looking, so a refusal is
    // about that account — and the panel says that, rather than that the
    // issues could not be read at all.
    fake.mentions = new Map([
      [
        'src/core',
        { ok: false, failure: { code: 'forbidden', status: 403 } } as ApiResult<JiraModuleMention[]>,
      ],
    ]);

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODULE_SEARCH_NOT_READABLE,
    );
  });

  it('names nobody when one of the modules could not be read', async () => {
    // The bug names two modules, and only the issues of one of them could
    // be read. The owner of the one that was read is **not** named: the app
    // does not know whether the module it could not read carries more.
    fake.bug = bugOf('The export of src/core/billing.ts and the read of src/api/jira.ts are wrong');
    fake.mentions = new Map([
      [
        'src/core',
        {
          ok: true,
          value: [mentionOf('5b10a2844c20165700ede21g', '2026-11-30T09:00:00.000Z')],
          status: 200,
        } as ApiResult<JiraModuleMention[]>,
      ],
    ]);

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.owner).toBeNull();
    expect(answer.view.assignable).toBe(false);
    expect(fake.searches).toContain('src/core');
    expect(fake.searches).toContain('src/api');
    // The search that was not answered came back as a 404, and a 404 is
    // told the same way as a forbidden read: this account may not read it.
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODULE_SEARCH_NOT_READABLE,
    );
  });

  it('does not call a workload unreadable an empty workload', async () => {
    fake.workload = {
      ok: false,
      value: null,
      source: null,
      failure: { code: 'forbidden', status: 403, reason: REASON_WORKLOAD_UNREADABLE },
      complete: false,
      degradations: [],
    };

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.workload).toBeNull();
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_WORKLOAD_UNREADABLE,
    );
    // The owner is still known: the workload is not the owner.
    expect(answer.view.state).toBe('named');
    expect(answer.view.owner?.accountId).toBe('5b10a2844c20165700ede21g');
  });
});

describe('the assignment of a bug to its likely owner', () => {
  it('assigns the bug to the owner the panel names', async () => {
    const answer: BugAssignAnswer = await assignBugToAuthor('PROJ-114');

    expect(answer.result).toBe('assigned');
    expect(answer.sentence).toBe(assignedSentence('PROJ-114', 'Sam Lee'));
    expect(answer.issueKey).toBe('PROJ-114');
    expect(fake.assignment).toEqual([
      { issueKey: 'PROJ-114', accountId: '5b10a2844c20165700ede21g' },
    ]);
  });

  it('does not assign a bug that nobody carries', async () => {
    fake.mentions = new Map([
      ['src/core', { ok: true, value: [], status: 200 } as ApiResult<JiraModuleMention[]>],
    ]);

    const answer = await assignBugToAuthor('PROJ-114');

    expect(answer.result).toBe('refused');
    expect(answer.sentence).toBe(assignWithoutOwnerSentence('PROJ-114'));
    expect(fake.assignment).toEqual([]);
  });

  it('says that Jira refused the change', async () => {
    fake.assignmentResult = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await assignBugToAuthor('PROJ-114');

    expect(answer.result).toBe('refused');
    expect(fake.assignment).toHaveLength(1);
  });

  it('says that Jira could not be reached', async () => {
    fake.assignmentResult = { ok: false, failure: { code: 'unreachable', status: null } };

    const answer = await assignBugToAuthor('PROJ-114');

    expect(answer.result).toBe('unavailable');
  });
});

describe('the shape of the answer of the panel', () => {
  it('carries the view and the degradations, and nothing else', async () => {
    const answer: BugTraceAnswer = await readBugTrace('PROJ-114');

    expect(Object.keys(answer).sort()).toEqual(['degradations', 'view']);
  });
});
