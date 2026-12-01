import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './resolver';
import { PANEL_BADGE_UNKNOWN } from './reasons';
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
          badge: 'Cleared',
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
          badge: 'Holding',
          headline: 'Holding — 1 thing to fix first',
          failures: ['No test file changed.'],
          checkedAt: null,
          status: 'NEEDS_FIX' as const,
        },
        degradations: [],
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

beforeEach(() => {
  panelModule.reads.length = 0;
  panelModule.runs.length = 0;
});

describe('the resolver of the panel', () => {
  it('reads the state of the pull request the platform names', async () => {
    const answer = (await handler(
      request('getCheckStatus', {}, context()),
    )) as { view: { outcome: string } };

    expect(panelModule.reads).toHaveLength(1);
    expect(panelModule.reads[0]).toEqual({
      repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
      prId: 7,
    });
    expect(answer.view.outcome).toBe('pass');
  });

  it('says that it could not tell when nothing names a pull request', async () => {
    const answer = (await handler(
      request('getCheckStatus', {}, {}),
    )) as { view: { outcome: string; badge: string } };

    expect(panelModule.reads).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
  });

  it('runs the check when the request names the button that was pressed', async () => {
    const answer = (await handler(
      request('runCheckNow', { panelAction: 'runCheck' }, context()),
    )) as { view: { outcome: string } };

    expect(panelModule.runs).toHaveLength(1);
    expect(answer.view.outcome).toBe('fail');
  });

  it('refuses a request that names no button that was pressed', async () => {
    // A panel that renders is not a person asking: the run may not happen,
    // and nothing is written.
    const answer = (await handler(
      request('runCheckNow', {}, context()),
    )) as { view: { outcome: string } };

    expect(panelModule.runs).toHaveLength(0);
    expect(answer.view.outcome).toBe('unknown');
  });

  it('refuses an unknown function', async () => {
    await expect(handler(request('somethingElse', {}, context()))).rejects.toThrow();
  });
});
