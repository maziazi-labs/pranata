import { beforeEach, describe, expect, it, vi } from 'vitest';

import { writeClearance } from './clearance';
import { CLEARANCE_MARKER } from './scorecard';
import type { RepositoryRef } from '../../api/bitbucket';

/**
 * The clearance of a pull request: the one comment the Check module keeps on
 * a pull request, and the native tasks that carry what holds it.
 *
 * The boundary is stood in for here: what is tested is what the clearance
 * asks of the platform and how it answers when the platform refuses.
 */

const platform = vi.hoisted(() => ({
  comments: [] as { id: number; body: string }[],
  commentsOk: true,
  commentWritten: null as { id: number | null; body: string } | null,
  commentOk: true,
  tasks: [] as { id: number; state: 'RESOLVED' | 'UNRESOLVED'; body: string }[],
  tasksOk: true,
  created: [] as string[],
  states: [] as { id: number; state: string }[],
}));

vi.mock('../../api/bitbucket', () => ({
  readPullRequestComments: async () =>
    platform.commentsOk ? { ok: true, value: platform.comments, status: 200 } : {
      ok: false,
      failure: { code: 'unreadable', status: null },
    },
  upsertPullRequestComment: async (
    _repository: RepositoryRef,
    _prId: number,
    body: string,
    existingId: number | null,
  ) => {
    platform.commentWritten = { id: existingId, body };
    if (!platform.commentOk) {
      return { ok: false, failure: { code: 'refused', status: 400 } };
    }
    return { ok: true, value: existingId ?? 42, status: 200 };
  },
  readPullRequestTasks: async () =>
    platform.tasksOk ? { ok: true, value: platform.tasks, status: 200 } : {
      ok: false,
      failure: { code: 'unreadable', status: null },
    },
  createPullRequestTask: async (_repository: RepositoryRef, _prId: number, body: string) => {
    platform.created.push(body);
    return { ok: true, value: 7, status: 200 };
  },
  setPullRequestTaskState: async (
    _repository: RepositoryRef,
    _prId: number,
    taskId: number,
    state: 'RESOLVED' | 'UNRESOLVED',
  ) => {
    platform.states.push({ id: taskId, state });
    return { ok: true, value: null, status: 200 };
  },
}));

const repository = { uuid: 'repo-uuid', workspace: 'acme', slug: 'app' } as RepositoryRef;

const blocker = {
  message: 'The change of src/export/report.ts has no test beside it.',
  files: ['src/export/report.ts'],
};

const clearance = {
  status: 'NEEDS_FIX' as const,
  blockers: [blocker],
  criteria: ['The export writes one file per invoice.'],
  coverage: null,
  rules: [],
  bugHistory: [],
  degradations: [],
};

beforeEach(() => {
  platform.comments = [];
  platform.commentsOk = true;
  platform.commentWritten = null;
  platform.commentOk = true;
  platform.tasks = [];
  platform.tasksOk = true;
  platform.created = [];
  platform.states = [];
});

describe('the scorecard of a pull request', () => {
  it('is written when the pull request holds none yet', async () => {
    const outcome = await writeClearance(repository, 2, clearance);

    expect(outcome.comment).toBe(true);
    expect(platform.commentWritten?.id).toBeNull();
    expect(platform.commentWritten?.body).toContain(CLEARANCE_MARKER);
    expect(platform.commentWritten?.body).toContain('**HELD — NEEDS FIX**');
  });

  it('is updated in its place, so a pull request carries one of them', async () => {
    platform.comments = [
      { id: 1, body: 'A comment of a person.' },
      { id: 2, body: `${CLEARANCE_MARKER}\n**HELD — NEEDS FIX**` },
    ];

    await writeClearance(repository, 2, clearance);

    expect(platform.commentWritten?.id).toBe(2);
  });

  it('is not written when the comments cannot be read, because a second one is worse', async () => {
    platform.commentsOk = false;

    const outcome = await writeClearance(repository, 2, clearance);

    expect(outcome.comment).toBe(false);
    expect(platform.commentWritten).toBeNull();
  });

  it('costs the verdict nothing when the platform refuses it', async () => {
    platform.commentOk = false;

    const outcome = await writeClearance(repository, 2, clearance);

    // The comment was refused and the tasks were still written: the two are
    // separate, and a refusal of one is not a refusal of the other.
    expect(outcome.comment).toBe(false);
    expect(outcome.tasks).toBe(1);
  });
});

describe('the tasks of a pull request', () => {
  it('carries what holds the pull request', async () => {
    await writeClearance(repository, 2, clearance);

    expect(platform.created).toEqual([
      '[Pranata] The change of src/export/report.ts has no test beside it.',
    ]);
  });

  it('keeps at most five of them', async () => {
    const many = Array.from({ length: 8 }, (_unused, index) => ({
      message: `Blocker ${index}.`,
      files: [],
    }));

    await writeClearance(repository, 2, { ...clearance, blockers: many });

    expect(platform.created).toHaveLength(5);
  });

  it('resolves the task of a blocker that is fixed', async () => {
    platform.tasks = [
      { id: 3, state: 'UNRESOLVED', body: '[Pranata] The change has no test beside it.' },
    ];

    await writeClearance(repository, 2, { ...clearance, blockers: [], status: 'READY_FOR_LEAD' });

    expect(platform.states).toEqual([{ id: 3, state: 'RESOLVED' }]);
  });

  it('opens the task of a blocker that came back', async () => {
    platform.tasks = [
      { id: 3, state: 'RESOLVED', body: '[Pranata] The change of src/export/report.ts has no test beside it.' },
    ];

    await writeClearance(repository, 2, clearance);

    expect(platform.states).toEqual([{ id: 3, state: 'UNRESOLVED' }]);
    expect(platform.created).toEqual([]);
  });

  it('leaves the tasks of a person alone', async () => {
    platform.tasks = [
      { id: 4, state: 'UNRESOLVED', body: 'Review the migration by Friday.' },
    ];

    await writeClearance(repository, 2, clearance);

    expect(platform.states).toEqual([]);
  });

  it('costs the verdict nothing when the tasks cannot be read', async () => {
    platform.tasksOk = false;

    const outcome = await writeClearance(repository, 2, clearance);

    expect(outcome.tasks).toBe(0);
  });
});
