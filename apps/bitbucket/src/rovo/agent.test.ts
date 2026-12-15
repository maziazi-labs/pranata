import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store is stood in for at the platform's boundary, so the path from the
 * request to the answer is the path the app takes: the keys are the app's
 * own keys and the values are the app's own shapes.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0 };
  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      if (fake.fails) {
        throw new Error('the store could not be reached');
      }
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
  const chatCalls: unknown[] = [];
  return {
    store,
    counters,
    kvs,
    chatCalls,
    fails: false,
    chat: async (request: unknown): Promise<unknown> => {
      chatCalls.push(request);
      return { content: '[]', model: 'claude' };
    },
  };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/**
 * A stand-in for `@forge/sql`.
 *
 * The agent never touches the durable tables, but the module it imports
 * does — and the module has to be importable before the test can say so.
 */
vi.mock('@forge/sql', () => ({
  sql: async (): Promise<never> => {
    throw new Error('the durable tables are not available on this install');
  },
  migrationRunner: {
    on: (): void => undefined,
  },
}));

/**
 * A stand-in for `@forge/llm`.
 *
 * The call is counted, because "the agent spent no token" is a claim about
 * this call and about nothing else.
 */
vi.mock('@forge/llm', () => ({
  chat: fake.chat,
  list: async (): Promise<never> => {
    throw new Error('no model is listed on this install');
  },
}));

/**
 * The pipeline, stood in for.
 *
 * The check is the only thing in the app that spends a token, so the stand-in
 * spends one: a test that says "the agent asked for no token" can only mean
 * something when a check would have spent one.
 */
const pipeline = vi.hoisted(() => ({
  calls: [] as unknown[],
  degradations: [] as { status: 'unknown' | 'skipped'; reason: string }[],
  throws: false,
  writes: true,
  findings: [] as { issueKey?: string }[],
}));

vi.mock('../modules/check/pipeline', () => ({
  runCheck: async (input: unknown): Promise<unknown> => {
    pipeline.calls.push(input);
    if (pipeline.throws) {
      throw new Error('the pipeline fell over in a way nobody planned for');
    }
    await fake.chat([{ role: 'user', content: 'the diff' }]);
    const target = input as {
      repository: { uuid: string };
      pr: { repoUuid: string; prId: number };
    };
    if (pipeline.writes) {
      fake.store.set(
        `pr:${target.repository.uuid}:${target.pr.prId}:state`,
        {
          status: 'NEEDS_FIX',
          commitSha: 'abc1234',
          decidedAt: '2026-12-01T00:00:00.000Z',
          failures: ['No test file changed alongside `src/billing/invoice.ts`.'],
        },
      );
    }
    return {
      status: pipeline.writes ? 'NEEDS_FIX' : null,
      verdict: {
        pr: { repoUuid: target.pr.repoUuid, prId: target.pr.prId },
        checks: [],
        heuristics: [
          {
            heuristic: 'context-audit',
            outcome: 'flagged',
            findings: pipeline.findings.map((finding) => ({
              kind: 'criterion-uncovered',
              blocking: false,
              changedFiles: ['src/billing/invoice.ts'],
              message: 'Nothing in this diff answers it.',
              ...(finding.issueKey === undefined ? {} : { issueKey: finding.issueKey }),
            })),
            degraded: null,
          },
        ],
      },
      written: pipeline.writes,
      degradations: pipeline.degradations,
    };
  },
}));

/**
 * The access guard, stood in for.
 *
 * The guard asks the platform — **as the person** — whether the person may
 * read the pull request. The stand-in answers what the test arranged, so
 * the agent's own rule (ask before anything is read) is what is under test
 * here.
 */
const access = vi.hoisted(() => ({
  result: 'allowed' as 'allowed' | 'refused' | 'unverified',
  workspace: undefined as string | undefined,
}));

/**
 * The workspace of the site, as the context of the platform spells it.
 */
const WORKSPACE = vi.hoisted(() => '{11111111-2222-4333-8444-555555555555}');

vi.mock('../modules/readAccess', () => ({
  readAccessOf: async (_repoUuid: string, _prId: number, workspace?: string) => {
    access.workspace = workspace;
    return access.result;
  },
}));

import {
  answerAgent,
  handler,
  readAgentRequest,
  REASON_AGENT_NOT_CHECKED,
  REASON_AGENT_NO_TARGET,
  REASON_AGENT_REFUSED,
  REASON_AGENT_UNVERIFIED,
} from './agent';
import { readPanelAnswer } from '../modules/check/panel';
import { prLastLlmRunAtKey, prStateKey } from '../../../../src/data/kvsStore';

/** The repository of the pull request of the tests. */
const REPO_UUID = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';

/** The pull request of the tests. */
const TARGET = { repoUuid: REPO_UUID, prId: 7 };

/** The state of a pull request, as the store holds it. */
function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'NEEDS_FIX',
    commitSha: 'abc1234',
    decidedAt: '2026-12-01T00:00:00.000Z',
    failures: ['No test file changed alongside `src/billing/invoice.ts`.'],
    ...overrides,
  };
}

/** The cached verdict of the last model run, as the store holds it. */
function cachedAudit(): Record<string, unknown> {
  return {
    kind: 'answered',
    audit: {
      coveredCriteria: [
        {
          criterion: 'The invoice total rounds the way the ticket says.',
          evidence: 'The rounding is in the invoice service.',
          files: ['src/billing/invoice.ts'],
        },
      ],
      uncoveredCriteria: [],
      mixedIntent: {
        mixed: false,
        couldNotTell: false,
        reason: 'The diff does one thing.',
        files: [],
      },
      contradictions: [
        {
          document: 'Payments Architecture',
          rule: 'Currency conversion stays in the service layer.',
          reason: 'The diff converts the currency in the controller.',
          files: ['src/billing/invoice.ts'],
        },
      ],
      summary: 'This diff implements the PROJ-114 acceptance criteria.',
    },
    droppedPaths: [],
    droppedFindings: 0,
    movedCoverage: 0,
    lostMixedClaim: false,
  };
}

/** The envelope the store keeps the cached verdict in. */
function envelope(value: unknown): Record<string, unknown> {
  return { value, writtenAt: Date.now() };
}

/** The state of a pull request that the check wrote. */
function storeState(prId: number, value: Record<string, unknown>): void {
  fake.store.set(prStateKey(REPO_UUID, prId), value);
}

/** The record of the last model run of a pull request. */
function storeLastRun(diffHash: string, contextDigest: string): void {
  fake.store.set(prLastLlmRunAtKey(REPO_UUID, 7), {
    id: 'run-1',
    at: Date.now(),
    diffHash,
    contextDigest,
  });
}

/** The cached verdict of the last model run of a pull request. */
function storeCachedAudit(diffHash: string, contextDigest: string): void {
  fake.store.set(`audit:${diffHash}:${contextDigest}`, envelope(cachedAudit()));
}

/** A context that names the pull request of the tests. */
function context(prId: number = 7): unknown {
  return {
    workspaceId: WORKSPACE,
    extension: { pullRequest: { id: prId }, repository: { uuid: `{${REPO_UUID}}` } },
  };
}

/** A request of the agent, as the platform may deliver it. */
function request(message: string, extra: Record<string, unknown> = {}): unknown {
  return {
    payload: { actionId: 'pranata-rovo-audit', message, ...extra },
    context: context(),
  };
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  fake.chatCalls.length = 0;
  fake.fails = false;
  pipeline.calls.length = 0;
  pipeline.degradations.length = 0;
  pipeline.throws = false;
  pipeline.writes = true;
  pipeline.findings.length = 0;
  access.result = 'allowed';
});

describe('a pull request the app has already checked', () => {
  it('is answered from the store, with no token spent', async () => {
    storeState(7, state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const answer = await answerAgent(request('Audit PR #7'));

    // The check is the only thing in the app that spends a token, and it was
    // not run: the store held the verdict already.
    expect(pipeline.calls).toHaveLength(0);
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
    expect(answer.source).toBe('cache');
  });

  it('is answered with exactly the verdict the panel shows', async () => {
    storeState(7, state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const answer = await answerAgent(request('Audit PR #7'));
    const panel = await readPanelAnswer(TARGET);

    expect(answer.panel).toEqual(panel);
    expect(answer.outcome).toBe(panel.view.outcome);
    expect(answer.status).toBe(panel.view.status);
    expect(answer.failures).toEqual(panel.view.failures);
    expect(answer.answer).toContain(panel.view.headline);
  });

  it('says the same thing when the check cleared the pull request', async () => {
    storeState(7, state({ status: 'READY_FOR_LEAD', failures: [] }));

    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.outcome).toBe('pass');
    expect(answer.status).toBe('READY_FOR_LEAD');
    expect(answer.failures).toEqual([]);
  });
});

describe('the grounding of the answer', () => {
  it('names the files, the ticket and the page the cached verdict names', async () => {
    storeState(7, state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.files).toEqual(['src/billing/invoice.ts']);
    expect(answer.jiraKeys).toEqual(['PROJ-114']);
    expect(answer.confluenceTitles).toEqual(['Payments Architecture']);
    expect(answer.answer).toContain('src/billing/invoice.ts');
    expect(answer.answer).toContain('PROJ-114');
    expect(answer.answer).toContain('Payments Architecture');
  });

  it('names nothing the cached verdict does not name', async () => {
    storeState(7, state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.answer).not.toContain('src/billing/ledger.ts');
    expect(answer.answer).not.toContain('PROJ-999');
    expect(answer.answer).not.toContain('Payments Ledger');
  });

  it('grounds itself in nothing when there is no cached verdict', async () => {
    storeState(7, state());

    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.files).toEqual([]);
    expect(answer.jiraKeys).toEqual([]);
    expect(answer.confluenceTitles).toEqual([]);
  });
});

describe('a pull request nobody has checked', () => {
  it('is not checked by the agent, and says where the check is run', async () => {
    // The action the agent calls is a read: it reads the app's own cache and
    // nothing else. A run spends a credit and writes down what the check
    // found, and a read may do neither.
    const answer = await answerAgent(request('Audit PR #7'));

    expect(pipeline.calls).toHaveLength(0);
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
    expect(answer.source).toBe('none');
    expect(answer.outcome).toBe('unknown');
    expect(answer.degradations).toEqual([
      { status: 'unknown', reason: REASON_AGENT_NOT_CHECKED },
    ]);
    expect(answer.answer).toContain(REASON_AGENT_NOT_CHECKED);
  });

  it('says what the check could not tell', async () => {
    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.degradations).toHaveLength(1);
    expect(answer.answer).toContain(REASON_AGENT_NOT_CHECKED);
  });

  it('names no ticket of a check that never ran', async () => {
    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.jiraKeys).toEqual([]);
  });
});

describe('the permission of the person', () => {
  it('is asked before the verdict is read', async () => {
    access.result = 'refused';
    storeState(7, state());

    const answer = await answerAgent(request('Audit PR #7'));

    // The state of a pull request the person may not see is not read for
    // them, and the answer names neither the pull request nor the cause.
    expect(fake.counters.reads).toBe(0);
    expect(answer.outcome).toBe('unknown');
    expect(answer.answer).toBe(REASON_AGENT_REFUSED);
  });

  it('says that the app could not check the access when it could not', async () => {
    access.result = 'unverified';
    storeState(7, state());

    const answer = await answerAgent(request('Audit PR #7'));

    expect(fake.counters.reads).toBe(0);
    expect(answer.outcome).toBe('unknown');
    expect(answer.answer).toBe(REASON_AGENT_UNVERIFIED);
  });
});

describe('a failure that cannot be resolved', () => {
  it('is reported as unknown, with the reason named', async () => {
    fake.fails = true;

    const answer = await answerAgent(request('Audit PR #7'));

    expect(answer.outcome).toBe('unknown');
    expect(answer.status).toBeNull();
    expect(answer.failures).toEqual([]);
    expect(answer.answer).toContain("Couldn't check this one — the app could not read what it remembers");
    expect(answer.answer).not.toContain('Cleared');
  });

  it('is reported as unknown when the check falls over', async () => {
    pipeline.throws = true;

    const answer = await answerAgent(request('Audit PR #7'));

    // The agent does not run the check at all, so a check that would fall
    // over is not a path the agent walks.
    expect(pipeline.calls).toHaveLength(0);
    expect(answer.outcome).toBe('unknown');
    expect(answer.answer).toContain(REASON_AGENT_NOT_CHECKED);
    expect(answer.answer).not.toContain('Cleared');
  });

  it('is reported as unknown when nothing names a pull request', async () => {
    const answer = await answerAgent({ payload: { message: 'Audit the last pull request' } });

    expect(answer.outcome).toBe('unknown');
    expect(answer.pr).toBeNull();
    expect(answer.answer).toBe(REASON_AGENT_NO_TARGET);
  });
});

describe('a request that asks for a state-mutating action', () => {
  it('is refused without an explicit confirmation', async () => {
    const answer = await answerAgent(request('Approve PR #7'));

    expect(answer.answer).toContain('Nothing was done');
    expect(answer.answer).toContain('approving this pull request');
    expect(answer.answer).toContain('needs an explicit confirmation');
    expect(pipeline.calls).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('is refused for every action of the closed set', async () => {
    const cases: readonly [string, string][] = [
      ['Approve PR #7', 'approving this pull request'],
      ['Merge PR #7', 'merging this pull request'],
      ['Assign PR #7 to me', 'assigning this pull request'],
      ['Send PR #7 back', 'sending this pull request back'],
      ['Split PR #7', 'splitting this pull request'],
      ['Auto-approve PR #7', 'approving this pull request'],
    ];

    for (const [message, gerund] of cases) {
      const answer = await answerAgent(request(message));

      expect(answer.answer, message).toContain('Nothing was done');
      expect(answer.answer, message).toContain(gerund);
      expect(answer.answer, message).toContain('needs an explicit confirmation');
    }
  });

  it('is refused even when the request is confirmed', async () => {
    const answer = await answerAgent(request('Approve PR #7, I confirm', { confirmed: true }));

    expect(answer.answer).toContain('Nothing was done');
    expect(answer.answer).toContain("is a person's decision in the pull request itself");
    expect(pipeline.calls).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
  });

  it('is not a refusal when the words only mention a merge', async () => {
    // "What does the merge commit change?" is a question, not a request to
    // merge, and a refusal that fires on it would be worse than no refusal.
    storeState(7, state());

    const answer = await answerAgent(request('What does the merge commit change?'));

    expect(answer.answer).not.toContain('Nothing was done');
    expect(answer.outcome).toBe('fail');
  });
});

describe('the request, as it is read', () => {
  it('names the pull request the context names', () => {
    const read = readAgentRequest(request('Audit PR #7'));

    expect(read.pr).toEqual({ ...TARGET, workspace: WORKSPACE });
    expect(read.mutation).toBeNull();
    expect(read.confirmed).toBe(false);
  });

  it('names the pull request the words name', () => {
    const read = readAgentRequest({
      payload: { message: 'Audit PR #45' },
      context: { extension: { repository: { uuid: `{${REPO_UUID}}` } } },
    });

    expect(read.pr).toEqual({ repoUuid: REPO_UUID, prId: 45 });
  });

  it('is read when it arrives as a JSON string', async () => {
    storeState(7, state());
    const payload = JSON.stringify({
      payload: { actionId: 'pranata-rovo-audit', message: 'Audit PR #7' },
      context: context(),
    });

    const answer = await answerAgent(payload);

    expect(answer.pr).toEqual({ ...TARGET, workspace: WORKSPACE });
    expect(answer.outcome).toBe('fail');
  });

  it('is read when the action marker sits under `extension`', async () => {
    const answer = await answerAgent({
      payload: { message: 'Audit PR #7' },
      context: context(),
      extension: { actionId: 'pranata-rovo-audit' },
    });

    // The marker is the platform's word for "a person asked", and the agent
    // only ever uses a marker the request carries itself.
    expect(pipeline.calls).toHaveLength(0);
    expect(answer.outcome).toBe('unknown');
  });
});

describe('the handler of the action', () => {
  it('answers with a sentence, not with an exception', async () => {
    for (const input of [null, 42, '', 'not json at all', { payload: 'nonsense' }]) {
      const answer = await handler(input);

      expect(typeof answer, String(input)).toBe('string');
      expect(answer.length, String(input)).toBeGreaterThan(0);
    }
  });

  it('answers with the sentence the structured answer holds', async () => {
    storeState(7, state());

    const answer = await answerAgent(request('Audit PR #7'));
    const text = await handler(request('Audit PR #7'));

    expect(text).toBe(answer.answer);
  });
});
