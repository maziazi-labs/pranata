import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './resolver';
import {
  PANEL_BADGE_CLEARED,
  PANEL_BADGE_HOLDING,
  PANEL_BADGE_UNKNOWN,
  REASON_MERGE_STATE_UNREADABLE,
  REASON_PANEL_NO_TARGET,
  REASON_PANEL_RUN_FAILED,
} from './reasons';
import { PANEL_ACTION_FIELD, PANEL_ACTION_RUN_CHECK, PANEL_PRESS_ACTIONS } from '../../core/panelContext';
import type * as PanelModule from './panel';

/**
 * The resolver of the Check panel.
 *
 * The two definitions are the whole design, and the tests here are about the
 * difference between them: the reading one asks the panel for the state and
 * writes nothing, and the writing one refuses a request that names no
 * button somebody pressed.
 */

/** A stand-in for `@forge/kvs`, so the store module loads outside the platform. */
const fake = vi.hoisted(() => ({
  kvs: {
    async get<T>(): Promise<T | undefined> {
      return undefined;
    },
    async set(): Promise<void> {
      return undefined;
    },
    async delete(): Promise<void> {
      return undefined;
    },
    query(): never {
      throw new Error('the query API is not available on this install');
    },
  },
}));

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/**
 * The pipeline, stood in for.
 *
 * The panel module imports it, and the real pipeline reaches the reasoning
 * layer — which needs the platform's runtime and has none in a test.
 */
vi.mock('./pipeline', () => ({
  runCheck: async () => ({
    status: null,
    verdict: { pr: { repoUuid: '', prId: 0 }, checks: [], heuristics: [] },
    written: false,
    degradations: [],
  }),
}));

/** The panel module, stood in for. */
const panelModule = vi.hoisted(() => ({
  reads: [] as unknown[],
  runs: [] as unknown[],
  failRun: false,
  failRead: false,
}));

vi.mock('./panel', async (importOriginal) => {
  const actual = await importOriginal<typeof PanelModule>();
  return {
    ...actual,
    readPanelAnswer: async (target: unknown) => {
      panelModule.reads.push(target);
      if (panelModule.failRead) {
        throw new Error('the store fell over in a way nobody planned for');
      }
      return {
        view: {
          outcome: 'pass' as const,
          badge: PANEL_BADGE_CLEARED,
          headline: 'Cleared for review',
          failures: [],
          checkedAt: null,
          status: 'READY_FOR_LEAD' as const,
        },
        degradations: [],
      };
    },
    runCheckNow: async (target: unknown, scope: unknown) => {
      panelModule.runs.push({ target, scope });
      if (panelModule.failRun) {
        throw new Error('the run fell over');
      }
      return {
        view: {
          outcome: 'fail' as const,
          badge: PANEL_BADGE_HOLDING,
          headline: 'Holding — 1 thing to fix first',
          failures: ['No test file changed.'],
          checkedAt: null,
          status: 'NEEDS_FIX' as const,
        },
        degradations: [],
      };
    },
    failedRunAnswer: async (target: unknown) => {
      panelModule.reads.push(target);
      return {
        view: {
          outcome: 'pass' as const,
          badge: PANEL_BADGE_CLEARED,
          headline: 'Cleared for review',
          failures: [],
          checkedAt: null,
          status: 'READY_FOR_LEAD' as const,
        },
        degradations: [{ status: 'unknown' as const, reason: REASON_PANEL_RUN_FAILED }],
      };
    },
  };
});

/** The request the platform delivers to a resolver. */
function request(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): { call: { functionKey: string; payload?: unknown }; context: Record<string, unknown> } {
  return { call: { functionKey, payload }, context };
}

/** The context of a pull request panel. */
function context(prId: number = 7): Record<string, unknown> {
  return {
    extension: {
      pullRequest: { id: prId },
      repository: { uuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}' },
    },
  };
}

/** The answer of the resolver. */
async function answerOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<{
  view: { outcome: string; badge: string; headline: string };
  degradations: { reason: string }[];
}> {
  return (await handler(request(functionKey, payload, context))) as {
    view: { outcome: string; badge: string; headline: string };
    degradations: { reason: string }[];
  };
}

beforeEach(() => {
  panelModule.reads.length = 0;
  panelModule.runs.length = 0;
  panelModule.failRun = false;
  panelModule.failRead = false;
});

describe('reading the state of a pull request', () => {
  it('reads the state of the pull request the platform names', async () => {
    const answer = await answerOf('getCheckStatus', {}, context());

    expect(panelModule.reads).toHaveLength(1);
    expect(panelModule.reads[0]).toEqual({
      repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
      prId: 7,
    });
    expect(answer.view.outcome).toBe('pass');
  });

  it('falls back to the words of the page', async () => {
    // The read may fall back to the page: reading costs nothing.
    const answer = await answerOf('getCheckStatus', {
      repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
      prId: 3,
    });

    expect(panelModule.reads[0]).toEqual({
      repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
      prId: 3,
    });
    expect(answer.view.outcome).toBe('pass');
  });

  it('says that it could not tell when nothing names a pull request', async () => {
    const answer = await answerOf('getCheckStatus', {}, {});

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_NO_TARGET);
  });

  it('answers the card through the words of the page', async () => {
    // The card's context is not measured, and it may name no pull request at
    // all: the read answers through the words of the page — the same rule
    // the panel's read follows — and nothing is written.
    const answer = await answerOf(
      'getCheckStatus',
      { repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}', prId: 3 },
      {
        accountId: 'account-id-of-the-person-looking',
        workspaceId: '{11111111-2222-4333-8444-555555555555}',
        location: 'bitbucket.org',
      },
    );

    expect(panelModule.reads).toEqual([
      { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 3 },
    ]);
    expect(answer.view.outcome).toBe('pass');
  });

  it('names the pull request of the context, not the one the page names', async () => {
    // The card's context is not measured, and it may name a pull request all
    // the same: what the server knows wins over the words of the page, for
    // the read as well as for the write. The words of the page name another
    // pull request here, and the read is made for the one of the context.
    const answer = await answerOf(
      'getCheckStatus',
      { repositoryUuid: '{99999999-9999-4999-8999-999999999999}', prId: 3 },
      {
        accountId: 'account-id-of-the-person-looking',
        workspaceId: '{11111111-2222-4333-8444-555555555555}',
        location: 'bitbucket.org',
        extension: {
          pullRequest: { id: 7 },
          repository: { uuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}' },
        },
      },
    );

    expect(panelModule.reads).toEqual([
      { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 7 },
    ]);
    expect(answer.view.outcome).toBe('pass');
  });

  it('does not fall over when the read does', async () => {
    // The resolver's own doc says that neither definition throws, and a read
    // that falls over in a way nobody planned for is one of them: the panel
    // says that the app could not read what it remembers about this pull
    // request, and nothing is written.
    panelModule.failRead = true;

    const answer = await answerOf('getCheckStatus', {}, context());

    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    // The sentence a person reads on that path is the one of the module:
    // the resolver does not write a badge and a headline of its own.
    expect(answer.view.headline).toBe(REASON_MERGE_STATE_UNREADABLE);
    expect(answer.degradations).toEqual([]);
  });
});

describe('running the check from the panel', () => {
  it('runs the check when the request names the button that was pressed', async () => {
    const answer = await answerOf(
      'runCheckNow',
      { [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK },
      context(),
    );

    expect(panelModule.runs).toHaveLength(1);
    expect(answer.view.outcome).toBe('fail');
  });

  it('refuses a request that names no button that was pressed', async () => {
    // A panel that renders is not a person asking: the run may not happen,
    // and the state the pull request had is still the state it has.
    const answer = await answerOf('runCheckNow', {}, context());

    expect(panelModule.runs).toHaveLength(0);
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });

  it('refuses a request that names another action', async () => {
    const answer = await answerOf(
      'runCheckNow',
      { [PANEL_ACTION_FIELD]: 'somethingElse' },
      context(),
    );

    expect(panelModule.runs).toHaveLength(0);
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });

  it('serves every action of the core’s closed set', async () => {
    // The rule of the write path is the **core’s** closed set — the same set
    // the store reads when it hands out the scope of a press. A resolver
    // that compared against a literal of its own would refuse a button the
    // store accepts, and the press would die without saying why.
    for (const action of PANEL_PRESS_ACTIONS) {
      const answer = await answerOf(
        'runCheckNow',
        { [PANEL_ACTION_FIELD]: action },
        context(),
      );

      expect(panelModule.runs).toHaveLength(1);
      expect(answer.degradations).toEqual([]);
      panelModule.runs.length = 0;
    }
  });

  it('runs the check for the pull request the server knows, not the one the page names', async () => {
    // The write path names the pull request from the server's own context:
    // the words of the page may name another pull request, and a write is
    // not made for a pull request the page names.
    const answer = await answerOf(
      'runCheckNow',
      {
        [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK,
        repositoryUuid: '{99999999-9999-4999-8999-999999999999}',
        prId: 3,
      },
      context(7),
    );

    expect(panelModule.runs).toHaveLength(1);
    expect(panelModule.runs[0]).toMatchObject({
      target: { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 7 },
    });
    expect(answer.view.outcome).toBe('fail');
  });

  it('refuses a request whose pull request the server does not know', async () => {
    // The write path names the pull request from the server's own context:
    // the words of the page may name another pull request, and a write is
    // not made for a pull request the server does not know.
    const answer = await answerOf(
      'runCheckNow',
      {
        [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK,
        repositoryUuid: '{99999999-9999-4999-8999-999999999999}',
        prId: 3,
      },
      {},
    );

    expect(panelModule.runs).toHaveLength(0);
    // The press that could not be made does not take the state the panel
    // was showing away: the state is read again through the same target the
    // read path used — the words of the page, here — and the sentence that
    // says the run did not happen is said beside it.
    expect(panelModule.reads).toEqual([
      { repoUuid: '99999999-9999-4999-8999-999999999999', prId: 3 },
    ]);
    expect(answer.view.outcome).toBe('pass');
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });

  it('says that the run did not happen when nothing names a pull request at all', async () => {
    // There is no state to keep — there is no pull request — and the panel
    // says both things: that it could not tell which pull request it is
    // about, and that the run they asked for did not happen.
    const answer = await answerOf(
      'runCheckNow',
      { [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK },
      {},
    );

    expect(panelModule.runs).toHaveLength(0);
    expect(answer.view.headline).toBe(REASON_PANEL_NO_TARGET);
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });

  it('refuses an unknown function', async () => {
    await expect(handler(request('somethingElse', {}, context()))).rejects.toThrow();
  });

  it('does not fall over when the run does', async () => {
    // A run that fell over does not take the state the pull request had with
    // it: the state is read again, and the failure is said beside it.
    panelModule.failRun = true;

    const answer = await answerOf(
      'runCheckNow',
      { [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK },
      context(),
    );

    expect(panelModule.runs).toHaveLength(1);
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });
});
