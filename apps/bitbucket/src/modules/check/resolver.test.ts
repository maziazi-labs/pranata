import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './resolver';
import {
  PANEL_BADGE_CLEARED,
  PANEL_BADGE_HOLDING,
  PANEL_BADGE_UNKNOWN,
  REASON_PANEL_NO_TARGET,
  REASON_PANEL_REFUSED,
  REASON_PANEL_RUN_FAILED,
  REASON_PANEL_UNVERIFIED,
} from './reasons';
import { PANEL_ACTION_FIELD, PANEL_ACTION_RUN_CHECK, PANEL_PRESS_ACTIONS } from '../../../../../src/core/panelContext';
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

/**
 * The workspace of the site, as the context of the platform spells it.
 *
 * The context of a panel carries the workspace under `workspaceId` — the uuid
 * of the workspace, spelled with the braces the platform spells it with
 * (measured on the development site on 2026-12-01).
 */
const WORKSPACE = vi.hoisted(() => '{11111111-2222-4333-8444-555555555555}');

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

/**
 * The access guard, stood in for.
 *
 * The guard asks the platform — **as the person** — whether the person may
 * read the pull request. The stand-in answers what the test arranged, so
 * the resolver's own rule (ask before anything is read) is what is under
 * test here.
 */
const access = vi.hoisted(() => ({
  result: 'allowed' as 'allowed' | 'refused' | 'unverified',
  workspace: undefined as string | undefined,
}));

vi.mock('../readAccess', () => ({
  readAccessOf: async (_repoUuid: string, _prId: number, workspace?: string) => {
    access.workspace = workspace;
    return access.result;
  },
}));

/** The panel module, stood in for. */
const panelModule = vi.hoisted(() => ({
  reads: [] as unknown[],
  runs: [] as unknown[],
}));

vi.mock('./panel', async (importOriginal) => {
  const actual = await importOriginal<typeof PanelModule>();
  return {
    ...actual,
    readPanelAnswer: async (target: unknown) => {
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
        degradations: [],
      };
    },
    runCheckNow: async (target: unknown, scope: unknown) => {
      panelModule.runs.push({ target, scope });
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
    workspaceId: WORKSPACE,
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
  access.result = 'allowed';
  access.workspace = undefined;
});

describe('reading the state of a pull request', () => {
  it('reads the state of the pull request the platform names', async () => {
    const answer = await answerOf('getCheckStatus', {}, context());

    expect(panelModule.reads).toHaveLength(1);
    expect(panelModule.reads[0]).toEqual({
      repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
      prId: 7,
      workspace: WORKSPACE,
    });
    expect(answer.view.outcome).toBe('pass');
  });

  it('does not read what the words of the page name', async () => {
    // The words of the page are not a fallback: the page is not trusted to
    // name a pull request, and a pull request named by it would be one the
    // app reads for a person who may not read it. Nothing is read at all
    // when the server's own context names no pull request.
    const answer = await answerOf('getCheckStatus', {
      repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
      prId: 3,
    });

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_NO_TARGET);
  });

  it('says that it could not tell when nothing names a pull request', async () => {
    const answer = await answerOf('getCheckStatus', {}, {});

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_NO_TARGET);
  });

  it('answers the card through the server\'s own context', async () => {
    // The card's context is not measured, and it may name no pull request at
    // all: the read answers through the server's own context — the same rule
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

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.headline).toBe(REASON_PANEL_NO_TARGET);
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
      {
        repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
        prId: 7,
        workspace: '{11111111-2222-4333-8444-555555555555}',
      },
    ]);
    expect(answer.view.outcome).toBe('pass');
  });
});

describe('the permission of the person', () => {
  it('is asked before anything is read', async () => {
    access.result = 'refused';

    const answer = await answerOf('getCheckStatus', {}, context());

    // The state of a pull request the person may not see is not read for
    // them, and the answer names neither the pull request nor the cause.
    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_REFUSED);
  });

  it('says that the app could not check the access when it could not', async () => {
    access.result = 'unverified';

    const answer = await answerOf('getCheckStatus', {}, context());

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.headline).toBe(REASON_PANEL_UNVERIFIED);
  });

  it('keeps the run from happening when the person may not read the pull request', async () => {
    access.result = 'refused';

    const answer = await answerOf(
      'runCheckNow',
      { [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK },
      context(),
    );

    // A run spends a credit and writes down what the check found, and it is
    // made for a pull request the person who pressed the button may read.
    expect(panelModule.runs).toHaveLength(0);
    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.degradations.map((degradation) => degradation.reason)).toEqual([
      REASON_PANEL_REFUSED,
      REASON_PANEL_RUN_FAILED,
    ]);
  });

  it('keeps the state from being read when the person may not read the pull request', async () => {
    // A request that names no button is a panel that renders, and the panel
    // answers with the state the pull request has. That state is the state
    // of a pull request the person may not read, and it is not read for them:
    // the person is asked before **anything** is read, and a press that could
    // not be made is not a way around the question.
    access.result = 'refused';

    const answer = await answerOf('runCheckNow', {}, context());

    expect(panelModule.reads).toHaveLength(0);
    expect(panelModule.runs).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.headline).toBe(REASON_PANEL_REFUSED);
  });

  it('asks the platform under the address of the site', async () => {
    // The platform answers a repository under its workspace and its slug and
    // never under the repository alone, so the guard is asked under the
    // address the context of the platform names.
    await answerOf('getCheckStatus', {}, context());

    expect(access.workspace).toBe(WORKSPACE);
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
    // read path used — the server's own context, which names none here — and
    // the sentence that says the run did not happen is said beside it.
    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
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
});

describe('the guard of a definition', () => {
  it('is the module’s, and the resolver holds no catch of its own', () => {
    // The module holds the failures it knows about — a store that fell over,
    // a run that did not happen — and the resolver asks it for nothing else.
    // A catch around a call that cannot fail is a path nobody walks, and the
    // guards of the resolver already refuse every request the app may not
    // answer.
    const source = readFileSync(new URL('./resolver.ts', import.meta.url), 'utf8');

    expect(source).not.toContain('catch {');
    expect(source).not.toContain('catch (');
  });
});
