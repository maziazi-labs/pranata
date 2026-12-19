import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assignBugToAuthor, readBugTrace } from './bugPanel';
import {
  PANEL_BADGE_NO_OWNER,
  PANEL_BADGE_OWNER_NAMED,
  PANEL_BADGE_UNKNOWN,
  REASON_ATTRIBUTION_UNREADABLE,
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
import type { BugHistoryEntry } from '../../../../../src/core/riskRank';
import type {
  BugAttributionRecord,
  OwnershipRecordRead,
} from '../../../../../src/data/ownershipRepo';

/**
 * The panel of a bug.
 *
 * The panel names the likely owner of a bug, the pull request the bug was
 * attributed to when this app traced it, and the people who could take the
 * bug. It reads no pull request of the other app of Pranata: it may not.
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
  workloads: new Map<string, TwgOutcome<WorkloadItem[]>>(),
  assignment: [] as { issueKey: string; accountId: string }[],
  assignmentResult: null as ApiResult<null> | null,
  attribution: null as BugAttributionRecord | null,
  attributionFailure: false,
  history: [] as BugHistoryEntry[],
  ownership: null as OwnershipRecordRead | null,
  files: [] as string[],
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
  readAssignedWorkItems: async ({ accountId }: { accountId: string }) => {
    const answer = fake.workloads.get(accountId);
    if (answer !== undefined) return answer;
    return fake.workload as TwgOutcome<WorkloadItem[]>;
  },
}));

// The attribution and the history of the files are read out of the database
// of this app. The store is stood in for, so that the panel can be read
// without a Forge runtime.
vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../../../src/data/ownershipRepo',
  );
  return {
    ...actual,
    readBugAttribution: async () => {
      if (fake.attributionFailure) throw new Error('the store could not answer');
      return fake.attribution;
    },
    readBugHistory: async () => fake.history,
    readOwnershipByPrKey: async () => fake.ownership,
    readOwnershipFilesByPrKey: async () => fake.files,
  };
});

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

/** A workload that holds a number of work items. */
function workloadOfItems(count: number): TwgOutcome<WorkloadItem[]> {
  const items: WorkloadItem[] = [];
  for (let index = 0; index < count; index += 1) {
    items.push({ key: `PROJ-${index + 1}`, summary: `Work item ${index + 1}`, webUrl: null });
  }

  return {
    ok: true,
    value: items,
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
  fake.workloads = new Map();
  fake.assignment = [];
  fake.assignmentResult = { ok: true, value: null, status: 204 };
  fake.attribution = null;
  fake.attributionFailure = false;
  fake.history = [];
  fake.ownership = null;
  fake.files = [];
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

  it('names the pull request only when this app traced the bug to one', async () => {
    const answer = await readBugTrace('PROJ-114');

    // The view carries the owner, the modules and the triage — and the
    // attribution this app made, which is empty for a bug that was never
    // traced. The pull request of the other app is not read at all.
    expect(Object.keys(answer.view).sort()).toEqual([
      'assignable',
      'attribution',
      'badge',
      'candidates',
      'headline',
      'issueKey',
      'modules',
      'owner',
      'recommendation',
      'state',
      'workload',
    ]);
    expect(answer.view.attribution).toBeNull();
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

describe('the card of the attribution of the bug', () => {
  it('names the pull request this app traced the bug to', async () => {
    fake.attribution = {
      prKey: 'repo-uuid-1:42',
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      priorBugs: 3,
    };
    fake.ownership = {
      prKey: 'repo-uuid-1:42',
      authorId: '5b10a2844c20165700ede21g',
      reviewerId: null,
      jiraKeys: [],
      mergedAt: null,
      summary: 'Fix the export of the billing',
    };
    fake.files = ['src/core/billing.ts'];

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution).toEqual({
      prKey: 'repo-uuid-1:42',
      prNumber: '42',
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      summary: 'Fix the export of the billing',
      files: ['src/core/billing.ts'],
      priorBugCount: 3,
    });
    expect(answer.degradations).toEqual([]);
  });

  it('shows the count the decision wrote down and not the live history', async () => {
    // The live history already counts this bug and every bug after it, so
    // the number of bugs the files carried *before* is the one the decision
    // wrote down.
    fake.attribution = {
      prKey: 'repo-uuid-1:42',
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      priorBugs: 2,
    };
    fake.history = [
      { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-12-01T10:00:00.000Z' },
    ];

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution?.priorBugCount).toBe(2);
  });

  it('shows a count of zero when the files had carried no bug before', async () => {
    fake.attribution = {
      prKey: 'repo-uuid-1:42',
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      priorBugs: 0,
    };
    fake.history = [
      { path: 'src/core/billing.ts', bugCount: 1, lastBugAt: '2026-12-01T10:00:00.000Z' },
    ];

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution?.priorBugCount).toBe(0);
  });

  it('shows no count when the decision wrote none, even when the history is not empty', async () => {
    fake.attribution = {
      prKey: 'repo-uuid-1:42',
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      priorBugs: null,
    };
    fake.history = [
      { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-12-01T10:00:00.000Z' },
    ];

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution?.priorBugCount).toBeNull();
  });

  it('says that it could not tell when the attribution could not be read', async () => {
    // A decision that could not be read is not a decision that was never
    // made: the panel says that it does not know.
    fake.attributionFailure = true;

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution).toBeNull();
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_ATTRIBUTION_UNREADABLE,
    );
  });

  it('shows no card when the bug was never traced', async () => {
    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.attribution).toBeNull();
    expect(answer.degradations).toEqual([]);
  });
});

describe('the triage of the candidates', () => {
  it('keeps the three best candidates and what each of them carries', async () => {
    fake.mentions = new Map([
      [
        'src/core',
        {
          ok: true,
          value: [
            mentionOf('5b10a2844c20165700ede21g', '2026-11-30T09:00:00.000Z'),
            mentionOf('5b10a2844c20165700ede21g', '2026-12-01T09:00:00.000Z'),
            mentionOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', '2026-11-20T09:00:00.000Z'),
            mentionOf('7a1b2c3d:9f8e7d6c-5b4a-4392-8271-6a5b4c3d2e1f', '2026-11-19T09:00:00.000Z'),
          ],
          status: 200,
        } as ApiResult<JiraModuleMention[]>,
      ],
    ]);
    fake.workloads.set('5b10a2844c20165700ede21g', workloadOfItems(2));
    fake.workloads.set('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', workloadOfItems(1));

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.candidates).toHaveLength(3);
    expect(answer.view.candidates[0]?.owner.accountId).toBe('5b10a2844c20165700ede21g');
    expect(answer.view.candidates[0]?.owner.mentions).toBe(2);
    expect(answer.view.candidates[0]?.activeCount).toBe(2);
    expect(answer.view.candidates[1]?.activeCount).toBe(1);
    expect(answer.view.candidates[2]?.activeCount).toBe(1);
  });

  it('recommends the person who carries less when the likely owner is overloaded', async () => {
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
    fake.workloads.set('5b10a2844c20165700ede21g', workloadOfItems(9));
    fake.workloads.set('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', workloadOfItems(2));

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.candidates[0]?.overloaded).toBe(true);
    expect(answer.view.recommendation?.owner.accountId).toBe(
      '602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8',
    );
    expect(answer.view.recommendation?.reason).toBe('balanced');
  });

  it('does not read a workload that could not be read as an empty one', async () => {
    fake.workloads.set('5b10a2844c20165700ede21g', {
      ok: false,
      value: null,
      source: null,
      failure: { code: 'forbidden', status: 403, reason: REASON_WORKLOAD_UNREADABLE },
      complete: false,
      degradations: [],
    });

    const answer = await readBugTrace('PROJ-114');

    expect(answer.view.candidates[0]?.activeCount).toBeNull();
    expect(answer.view.candidates[0]?.overloaded).toBe(false);
    // The likely owner is not said to be overloaded: the app does not know
    // what they carry.
    expect(answer.view.recommendation?.owner.accountId).toBe('5b10a2844c20165700ede21g');
    expect(answer.view.recommendation?.reason).toBe('top-candidate');
  });

  it('gives the bug to the person the panel recommends', async () => {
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
    fake.workloads.set('5b10a2844c20165700ede21g', workloadOfItems(9));
    fake.workloads.set('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', workloadOfItems(2));

    const answer = await assignBugToAuthor('PROJ-114');

    expect(answer.result).toBe('assigned');
    expect(fake.assignment).toEqual([
      { issueKey: 'PROJ-114', accountId: '602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8' },
    ]);
  });
});
