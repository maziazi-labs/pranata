import { beforeEach, describe, expect, it, vi } from 'vitest';

import { failedRunAnswer, panelTargetOf, pressScopeOf, readPanelAnswer, runCheckNow, toPanelView } from './panel';
import {
  PANEL_BADGE_BEHIND_MAIN,
  PANEL_BADGE_CLEARED,
  PANEL_BADGE_HOLDING,
  PANEL_BADGE_MERGED,
  PANEL_BADGE_NOT_CHECKED,
  PANEL_BADGE_SENT_BACK,
  PANEL_BADGE_UNKNOWN,
  REASON_MERGE_ALREADY_MERGED,
  REASON_MERGE_BEHIND_MAIN,
  REASON_MERGE_SENT_BACK,
  REASON_PANEL_RUN_FAILED,
} from './reasons';
import { prStateKey } from '../../data/kvsStore';
import type { PanelStateRead } from '../../core/checkPanel';
import type * as KvsStore from '../../data/kvsStore';

/**
 * The panel of the Check module.
 *
 * The panel has one rule above the others: **it reads.** The tests here are
 * about that rule: the reading path writes nothing and asks no model, and
 * the writing path needs a request that names the button somebody pressed.
 */

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store of the panel is stood in for at the platform's boundary, so the
 * path from the request to the answer is the path the app takes.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0 };
  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      return store.get(key) as T | undefined;
    },
    async set<T>(key: string, value: T): Promise<void> {
      counters.writes += 1;
      store.set(key, value);
    },
    async delete(key: string): Promise<void> {
      counters.deletes += 1;
      store.delete(key);
    },
    query(): never {
      throw new Error('the query API is not available on this install');
    },
  };
  return { store, counters, kvs };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/**
 * The store module, with a switch for a read that never answers and for one
 * that throws.
 *
 * The panel gives up on a read that does not answer in time, and a promise
 * that never settles is what such a read looks like. A store that throws
 * instead of answering is a store that could not be reached, and the panel
 * has to give up on that read as well.
 */
const storeModule = vi.hoisted(() => ({ hangs: false, throws: false }));

vi.mock('../../data/kvsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof KvsStore>();
  return {
    ...actual,
    readPrState: async (repoUuid: string, prId: number) => {
      if (storeModule.throws) {
        throw new Error('the store fell over');
      }
      if (storeModule.hangs) {
        return new Promise<never>(() => undefined);
      }
      return actual.readPrState(repoUuid, prId);
    },
  };
});

/**
 * The pipeline, stood in for.
 *
 * The run of the panel is the pipeline's, and the panel's own rule is about
 * what it asks of it: a press scope, and the cooldown bypassed.
 *
 * The stand-in **writes the state** of the pull request, as the pipeline
 * does when it decides something — otherwise a panel that never read the
 * state again would look the same as one that did. It writes it under the
 * uuid it was **given**, the way the pipeline does: the pipeline writes
 * under the uuid the repository answered with, and the repository keeps the
 * uuid it was given. A stand-in that pinned a uuid of its own would hold
 * nothing of that.
 */
const pipeline = vi.hoisted(() => ({
  calls: [] as unknown[],
  degradations: [] as { status: 'unknown' | 'skipped'; reason: string }[],
  throws: false,
}));

vi.mock('./pipeline', () => ({
  runCheck: async (input: unknown) => {
    pipeline.calls.push(input);
    if (pipeline.throws) {
      throw new Error('the pipeline fell over in a way nobody planned for');
    }
    const target = input as {
      repository: { uuid: string };
      pr: { repoUuid: string; prId: number };
    };
    fake.store.set(
      prStateKey(target.repository.uuid, target.pr.prId),
      state({ status: 'NEEDS_FIX', failures: ['No test file changed.'] }),
    );
    return {
      status: 'NEEDS_FIX',
      verdict: { pr: { repoUuid: '', prId: 0 }, checks: [], heuristics: [] },
      written: true,
      degradations: pipeline.degradations,
    };
  },
}));

/** The repository of the pull request, as the store spells it. */
const BARE_REPO_UUID = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';

/** The pull request of the tests. */
const TARGET = { repoUuid: BARE_REPO_UUID, prId: 7 };

/** The state of a pull request, as the store holds it. */
function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'READY_FOR_LEAD',
    commitSha: 'abc1234',
    decidedAt: '2026-12-01T00:00:00.000Z',
    failures: [],
    ...overrides,
  };
}

/** The state of a pull request, as the store holds it. */
function storeState(prId: number, value: Record<string, unknown>): void {
  fake.store.set(prStateKey(BARE_REPO_UUID, prId), value);
}

/** A context that names the pull request of the tests. */
function context(prId: number = 7, uuid: string = `{${BARE_REPO_UUID}}`): unknown {
  return { extension: { pullRequest: { id: prId }, repository: { uuid } } };
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  storeModule.hangs = false;
  storeModule.throws = false;
  pipeline.calls.length = 0;
  pipeline.degradations.length = 0;
  pipeline.throws = false;
});

describe('the pull request the panel is about', () => {
  it('is the one the server knows', () => {
    // What the platform delivered wins over the words of the page: the page
    // may be stale, and the server is the one that addresses the store.
    const target = panelTargetOf(
      { repositoryUuid: '{99999999-9999-4999-8999-999999999999}', prId: 3 },
      context(7),
    );
    expect(target).toEqual({ repoUuid: BARE_REPO_UUID, prId: 7 });
  });

  it('falls back to the words of the page', () => {
    const target = panelTargetOf({ repositoryUuid: `{${BARE_REPO_UUID}}`, prId: 3 }, {});
    expect(target).toEqual({ repoUuid: BARE_REPO_UUID, prId: 3 });
  });

  it('falls back to the words of the page when the context names no repository', () => {
    // The context names the pull request but no repository: a spelling that
    // names nothing is not the end of the search, and the words of the page
    // may still name the repository.
    const target = panelTargetOf(
      { repositoryUuid: `{${BARE_REPO_UUID}}`, prId: 3 },
      { extension: { pullRequest: { id: 7 } } },
    );
    expect(target).toEqual({ repoUuid: BARE_REPO_UUID, prId: 3 });
  });

  it('is nothing when neither names one', () => {
    expect(panelTargetOf({}, {})).toBeNull();
  });
});

describe('reading the panel', () => {
  it('writes nothing', async () => {
    storeState(7, state());

    await readPanelAnswer(TARGET);

    expect(fake.counters.reads).toBe(1);
    expect(fake.counters.writes).toBe(0);
    expect(fake.counters.deletes).toBe(0);
    expect(pipeline.calls).toHaveLength(0);
  });

  it('shows what the check wrote', async () => {
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['No test file changed.'] }));

    const answer = await readPanelAnswer(TARGET);

    expect(answer.view.outcome).toBe('fail');
    expect(answer.view.badge).toBe(PANEL_BADGE_HOLDING);
    expect(answer.view.failures).toEqual(['No test file changed.']);
  });

  it('says that nobody has checked the pull request yet', async () => {
    const answer = await readPanelAnswer(TARGET);

    expect(answer.view.outcome).toBe('skipped');
    expect(answer.view.badge).toBe(PANEL_BADGE_NOT_CHECKED);
  });

  it('says that it could not read what it remembers when the store holds something that is not a state', async () => {
    // The store answers, and what it holds is a value of another shape: the
    // panel could not read what it remembers, and it says so rather than
    // showing a state nobody wrote.
    storeState(7, { not: 'a state' });

    const answer = await readPanelAnswer(TARGET);

    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
  });

  it('says that it could not read what it remembers when the store does not answer', async () => {
    vi.useFakeTimers();
    try {
      storeModule.hangs = true;
      const pending = readPanelAnswer(TARGET);
      await vi.advanceTimersByTimeAsync(10_000);
      const answer = await pending;

      expect(answer.view.outcome).toBe('unknown');
      expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that it could not read what it remembers when the store throws', async () => {
    // A store that throws instead of answering is a store that could not be
    // reached: the panel gives up on that read the same way it gives up on a
    // read that never answers, and it does not fall over.
    storeModule.throws = true;

    const answer = await readPanelAnswer(TARGET);

    expect(answer.view.outcome).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
  });
});

describe('the view of a decision', () => {
  it('names the commit the state was reached at', () => {
    const read: PanelStateRead = {
      kind: 'found',
      state: {
        status: 'READY_FOR_LEAD',
        commitSha: 'abc1234def',
        decidedAt: '2026-12-01T00:00:00.000Z',
        failures: [],
      },
    };

    const view = toPanelView(read);

    expect(view.badge).toBe(PANEL_BADGE_CLEARED);
    expect(view.checkedAt).toBe('Checked at commit abc1234.');
  });

  it('names no commit when there was no state to name', () => {
    expect(toPanelView({ kind: 'missing' }).checkedAt).toBeNull();
  });

  it('names no commit when the commit is not one', () => {
    // The commit the state was reached at is named only when it looks like a
    // commit: a state that carries something else names no commit, rather
    // than a sentence about a commit that was never there.
    const view = toPanelView({
      kind: 'found',
      state: {
        status: 'READY_FOR_LEAD',
        commitSha: 'not a commit',
        decidedAt: '2026-12-01T00:00:00.000Z',
        failures: [],
      },
    });

    expect(view.checkedAt).toBeNull();
  });

  it('names the state the lead decided, and the state the platform decided', () => {
    // The states that are not the check's own verdict have a badge and a
    // sentence of their own: a pull request the lead sent back, one that is
    // behind `main` and one that was merged. A wrong badge or a wrong
    // sentence there would ship green — the check's own verdict is the only
    // one the tests of the core reach.
    const sentBack = toPanelView({
      kind: 'found',
      state: {
        status: 'RETURNED_FOR_FIX',
        commitSha: 'abc1234',
        decidedAt: '2026-12-01T00:00:00.000Z',
        failures: [],
      },
    });
    expect(sentBack.badge).toBe(PANEL_BADGE_SENT_BACK);
    expect(sentBack.headline).toBe(REASON_MERGE_SENT_BACK);

    const behindMain = toPanelView({
      kind: 'found',
      state: {
        status: 'OUTDATED_WITH_MAIN',
        commitSha: 'abc1234',
        decidedAt: '2026-12-01T00:00:00.000Z',
        failures: [],
      },
    });
    expect(behindMain.badge).toBe(PANEL_BADGE_BEHIND_MAIN);
    expect(behindMain.headline).toBe(REASON_MERGE_BEHIND_MAIN);

    const merged = toPanelView({
      kind: 'found',
      state: {
        status: 'MERGED',
        commitSha: 'abc1234',
        decidedAt: '2026-12-01T00:00:00.000Z',
        failures: [],
      },
    });
    expect(merged.badge).toBe(PANEL_BADGE_MERGED);
    expect(merged.headline).toBe(REASON_MERGE_ALREADY_MERGED);
  });
});

describe('the scope of a press', () => {
  it('is taken only for a request that names the button that was pressed', () => {
    const scope = pressScopeOf({ payload: { panelAction: 'runCheck' } });
    expect(scope.kind).toBe('press');
  });

  it('is refused for a request that names none', () => {
    // A panel that renders is not a person asking, and the write path may
    // not be reached by accident.
    expect(() => pressScopeOf({ payload: {} })).toThrow();
    expect(() => pressScopeOf({ payload: { panelAction: '' } })).toThrow();
    expect(() => pressScopeOf({})).toThrow();
  });
});

describe('a run that could not be answered', () => {
  it('keeps the state the pull request had and says that the run failed', async () => {
    // A run that fell over does not take the state of the pull request away:
    // the state is read again and shown beside the failure.
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['No test file changed.'] }));

    const answer = await failedRunAnswer(TARGET);

    expect(answer.view.outcome).toBe('fail');
    expect(answer.view.failures).toEqual(['No test file changed.']);
    expect(answer.degradations).toEqual([
      { status: 'unknown', reason: REASON_PANEL_RUN_FAILED },
    ]);
  });

  it('says that the run failed when the state cannot be read either', async () => {
    const answer = await failedRunAnswer(TARGET);

    expect(answer.view.outcome).toBe('skipped');
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });

  it('says that the run failed when the store throws rather than answers', async () => {
    // The failure path reads the state again, and that read may fail too: the
    // failure of the run is said beside what could not be read, and the
    // answer is still an answer — the resolver's own doc says that neither
    // definition throws.
    storeModule.throws = true;

    const answer = await failedRunAnswer(TARGET);

    expect(answer.view.outcome).toBe('unknown');
    expect(answer.degradations[0]?.reason).toBe(REASON_PANEL_RUN_FAILED);
  });
});

describe('running the check from the panel', () => {
  it('runs the check under the scope of the press and ignores the cooldown', async () => {
    storeState(7, state());

    await runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));

    expect(pipeline.calls).toHaveLength(1);
    const call = pipeline.calls[0] as {
      scope: { kind: string };
      bypassCooldown?: boolean;
      pr: { repoUuid: string; prId: number };
    };
    expect(call.scope.kind).toBe('press');
    expect(call.bypassCooldown).toBe(true);
    expect(call.pr).toEqual(TARGET);
  });

  it('shows what the run wrote, and not the state that was there before', async () => {
    // The state that was there before the press said that the pull request
    // was cleared. The run wrote a different state, and the panel reads the
    // state **again** after the run: a panel that showed the state it read
    // before the press would show a stale one, and this test would still be
    // green.
    storeState(7, state());

    const answer = await runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));

    expect(answer.view.badge).toBe(PANEL_BADGE_HOLDING);
    expect(answer.view.outcome).toBe('fail');
    expect(answer.view.failures).toEqual(['No test file changed.']);
  });

  it('says that it could not read what it remembers when the state after the run never answers', async () => {
    // The read after the run has the same deadline as the read before it: a
    // store that never answers does not leave the panel waiting, and the
    // panel says that it could not read what it remembers.
    vi.useFakeTimers();
    try {
      storeModule.hangs = true;
      const pending = runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));
      await vi.advanceTimersByTimeAsync(10_000);
      const answer = await pending;

      expect(answer.view.outcome).toBe('unknown');
      expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what the run could not tell', async () => {
    storeState(7, state());
    pipeline.degradations.push({ status: 'unknown', reason: 'the store could not be read' });

    const answer = await runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));

    expect(answer.degradations).toHaveLength(1);
    expect(answer.degradations[0]?.reason).toBe('the store could not be read');
  });

  it('keeps the state when the run falls over', async () => {
    // The run fell over in a way nobody planned for: the panel does not
    // throw, the state the pull request had is still the state it has, and
    // the sentence that says the run did not happen is said beside it.
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['No test file changed.'] }));
    pipeline.throws = true;

    const answer = await runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));

    expect(answer.view.outcome).toBe('fail');
    expect(answer.view.failures).toEqual(['No test file changed.']);
    expect(answer.degradations).toEqual([
      { status: 'unknown', reason: REASON_PANEL_RUN_FAILED },
    ]);
  });

  it('runs the check under the uuid it reads the state under', async () => {
    // The panel gives the run the uuid it reads under, and the run writes
    // the state under the uuid it was given. The two agree because the
    // stand-in for the pipeline echoes what it was given — a panel that ran
    // the check under another uuid would find no state of the run and would
    // show the state that was there before.
    storeState(7, state());

    const answer = await runCheckNow(TARGET, pressScopeOf({ payload: { panelAction: 'runCheck' } }));

    expect(pipeline.calls[0]).toMatchObject({
      repository: { uuid: BARE_REPO_UUID },
      pr: { repoUuid: BARE_REPO_UUID, prId: 7 },
    });
    expect(answer.view.status).toBe('NEEDS_FIX');
  });
});
