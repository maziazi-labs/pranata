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
  const counters = { reads: 0, writes: 0 };
  /** Every key the store was asked for. */
  const readKeys: string[] = [];
  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      readKeys.push(key);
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
      store.delete(key);
    },
    query(): never {
      throw new Error('the query API is not available on this install');
    },
  };
  /**
   * What the person's own read of the pull request answers.
   *
   * The permission check of the tools is `asUser().requestBitbucket()` on the
   * pull request itself, so this is the status that read answers with. 200 is
   * a person who may read it; 403 and 404 are a person who may not, and the
   * tools must answer them the same way.
   */
  const permission = {
    status: 200,
    /**
     * Statuses for the person's reads, in order, when a test needs the two
     * spellings of the repository path to answer differently. Empty means
     * `status` answers every call.
     */
    queue: [] as number[],
  };
  /** Every URL the person's read was made against. */
  const permissionCalls: string[] = [];
  return {
    store,
    counters,
    readKeys,
    kvs,
    fails: false,
    sqlFails: false,
    chatCalls: 0,
    rows: [] as Record<string, unknown>[],
    /** The rows of the files of a pull request. */
    fileRows: [] as Record<string, unknown>[],
    permission,
    permissionCalls,
  };
});

/**
 * A stand-in for `@forge/api`.
 *
 * The tools' permission check is a read of the pull request **as the person**,
 * so the stand-in keeps the two callers apart: `asUser` answers the status the
 * test arranged, and `asApp` is the app's own read, which the guard must never
 * use — an app read passes for everybody and guards nothing.
 *
 * `route` refuses a segment that walks up the path, as the real one does, so
 * the path the test sees is the path the platform would see.
 */
vi.mock('@forge/api', () => {
  const asRoute = (value: unknown): { value: string } | null => {
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as { value?: unknown };
    return typeof candidate.value === 'string' ? { value: candidate.value } : null;
  };

  const buildRoute = (
    template: TemplateStringsArray,
    ...parameters: unknown[]
  ): { value: string } => {
    let mode: 'path' | 'query' = 'path';
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      const fragment = template[index] ?? '';
      if (fragment.includes('?') || fragment.includes('#')) mode = 'query';
      result += fragment;
      if (index >= parameters.length) break;

      const parameter = parameters[index];
      if (parameter instanceof URLSearchParams) {
        result += parameter.toString();
        continue;
      }
      const route = asRoute(parameter);
      if (mode === 'query') {
        result += encodeURIComponent(route === null ? String(parameter) : route.value);
        continue;
      }
      if (route !== null) {
        result += route.value;
        continue;
      }
      const text = String(parameter);
      if (/[/?#\\]/.test(text) || text.includes('..')) {
        throw new Error('Disallowing path manipulation attempt.');
      }
      result += text;
    }
    return { value: result };
  };

  const urlOf = (path: { value: string } | string): string =>
    typeof path === 'string' ? path : path.value;

  const answer = (status: number, body: string) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    headers: { get: () => null },
  });

  return {
    default: {
      asApp: () => ({
        requestBitbucket: async (path: { value: string } | string) => {
          // The guard must not read the pull request as the app: the app holds
          // the site's repository permission, so this answer would be 200 for
          // a caller who may read nothing. A test that reaches this line has
          // already lost.
          throw new Error(`the app read the pull request itself: ${urlOf(path)}`);
        },
      }),
      asUser: () => ({
        requestBitbucket: async (path: { value: string } | string) => {
          const url = urlOf(path);
          fake.permissionCalls.push(url);
          const status = fake.permission.queue.shift() ?? fake.permission.status;
          return answer(status, JSON.stringify({ id: PR_ID }));
        },
      }),
    },
    route: buildRoute,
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
 * The tools never write to the durable tables, but the module they import
 * does — and the module has to be importable before the test can say so.
 * The stand-in answers the one statement the cause tool runs with the rows
 * the test prepared, and refuses to answer when the test says the store is
 * down.
 */
vi.mock('@forge/sql', () => ({
  sql: {
    prepare(query: string) {
      const statement = (params: unknown[]) => ({
        query,
        params,
        bindParams(...bound: unknown[]) {
          return statement(bound);
        },
        async execute() {
          if (fake.sqlFails) {
            throw new Error('the durable tables are not available on this install');
          }
          // The file list of a pull request is read by its own statement,
          // and the attribution by another one: the stand-in answers each
          // of them with the rows the test prepared for it.
          if (query.includes('SELECT file_path')) {
            return { rows: fake.fileRows };
          }
          return { rows: fake.rows };
        },
      });
      return statement([]);
    },
  },
  migrationRunner: {
    enqueue: (): void => undefined,
    run: async (): Promise<string[]> => [],
  },
}));

/**
 * A stand-in for `@forge/llm`.
 *
 * The tools never run the model, and the stand-in counts the calls so that
 * "the tool spent no credit" is a claim about this call and about nothing
 * else.
 */
vi.mock('@forge/llm', () => ({
  chat: async (): Promise<never> => {
    fake.chatCalls += 1;
    throw new Error('no model is listed on this install');
  },
  list: async (): Promise<never> => {
    throw new Error('no model is listed on this install');
  },
}));

/**
 * The check pipeline, stood in for.
 *
 * The panel is imported by the clearance tool for its rules, and the panel
 * imports the pipeline. The pipeline is stood in for so that the module can
 * be loaded without the platform's API client.
 */
vi.mock('../modules/check/pipeline', () => ({
  runCheck: async (): Promise<never> => {
    throw new Error('the check pipeline is not used by the MCP tools');
  },
}));

import {
  findProbableCause,
  getPrClearance,
  getReadingGuide,
  prClearanceResult,
  probableCauseResult,
  readingGuideResult,
  REASON_MCP_FORBIDDEN,
  REASON_MCP_PERMISSION_UNVERIFIED,
  EXPECTED_MCP_PERMISSION,
  EXPECTED_MCP_STORE,
} from './mcpTools';
import type { McpToolFailure, McpToolResult } from './mcpTools';
import { REASON_GUIDE_DETERMINISTIC } from '../modules/decide/readingGuide';
import { PR_KEY_PREFIX, prLastLlmRunAtKey, prStateKey } from '../../../../src/data/kvsStore';

/** The repository of the pull request of the tests. */
const REPO_UUID = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';

/** The pull request of the tests. */
const PR_ID = 7;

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
function cachedAudit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'answered',
    audit: {
      coveredCriteria: [],
      uncoveredCriteria: [
        {
          criterion: 'The invoice total rounds the way the ticket says.',
          reason: 'Nothing in this diff rounds the total.',
        },
      ],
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
    ...overrides,
  };
}

/** The cached reading guide, as the store holds it. */
function cachedGuide(entries: number): Record<string, unknown> {
  return {
    kind: 'answered',
    guide: {
      entries: Array.from({ length: entries }, (_unused, index) => ({
        path: `src/billing/file-${index}.ts`,
        lookFor: 'the rounding of the total',
        question: 'Does the total still round the way the ticket says?',
      })),
      summary: 'Read the billing service first: the total is rounded there.',
    },
    droppedPaths: [],
  };
}

/** The envelope the store keeps a cached value in. */
function envelope(value: unknown): Record<string, unknown> {
  return { value, writtenAt: Date.now() };
}

/** The state of the pull request of the tests, in the store. */
function storeState(value: Record<string, unknown>): void {
  fake.store.set(prStateKey(REPO_UUID, PR_ID), value);
}

/** The record of the last model run of the pull request. */
function storeLastRun(diffHash: string, contextDigest: string): void {
  fake.store.set(prLastLlmRunAtKey(REPO_UUID, PR_ID), {
    id: 'run-1',
    at: Date.now(),
    diffHash,
    contextDigest,
  });
}

/** The cached verdict of the last model run, in the store. */
function storeCachedAudit(diffHash: string, contextDigest: string): void {
  fake.store.set(`audit:${diffHash}:${contextDigest}`, envelope(cachedAudit()));
}

/** The cached reading guide, in the store. */
function storeCachedGuide(diffHash: string, entries: number): void {
  fake.store.set(`guide:${diffHash}`, envelope(cachedGuide(entries)));
}

/** The changed files of the pull request, in the store. */
function storeFiles(files: string[]): void {
  fake.store.set(`pr:${REPO_UUID}:${PR_ID}:files`, files);
}

/** The changed files of the pull request with their churn, in the store. */
function storeDiffstat(files: Record<string, unknown>[]): void {
  fake.store.set(`pr:${REPO_UUID}:${PR_ID}:diffstat`, files);
}

/** A request of a tool, as the platform may deliver it. */
function request(extra: Record<string, unknown> = {}): unknown {
  return {
    payload: { repoUuid: REPO_UUID, prId: PR_ID, ...extra },
  };
}

/** The failure of a result, when it is one. */
function failureOf(result: McpToolResult<unknown>): McpToolFailure {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('the result was not a failure');
  return result;
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.fails = false;
  fake.sqlFails = false;
  fake.chatCalls = 0;
  fake.rows = [];
  fake.fileRows = [];
  fake.permission.status = 200;
  fake.permission.queue.length = 0;
  fake.permissionCalls.length = 0;
});

describe('the permission of the caller', () => {
  /** The three pull request tools, and a request each of them accepts. */
  const tools: { name: string; run: () => Promise<McpToolResult<unknown>> }[] = [
    {
      name: 'get-pr-clearance',
      run: () => prClearanceResult(request()),
    },
    {
      name: 'get-reading-guide',
      run: () => readingGuideResult(request()),
    },
    {
      name: 'find-probable-cause',
      run: () => probableCauseResult(request()),
    },
  ];

  beforeEach(() => {
    // Everything these tools read is in place, so a refusal can only come
    // from the permission check and never from a store that had nothing.
    storeState(state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');
    storeCachedGuide('d1', 1);
    storeFiles(['src/billing/invoice.ts']);
  });

  it('reads the pull request as the person, not as the app', async () => {
    for (const tool of tools) {
      await tool.run();
    }

    // Every read of every tool addresses the pull request itself — the thing
    // the person's permission is about. Each tool reads every spelling of the
    // path, so the count is per tool the number of spellings, not one.
    expect(fake.permissionCalls.length).toBeGreaterThanOrEqual(3);
    for (const url of fake.permissionCalls) {
      expect(url).toContain(`/pullrequests/${PR_ID}`);
      expect(url).toContain(REPO_UUID);
    }
  });

  it('refuses a caller who may not read the pull request', async () => {
    fake.permission.status = 403;

    for (const tool of tools) {
      fake.counters.reads = 0;
      fake.counters.writes = 0;
      fake.readKeys.length = 0;
      const result = await tool.run();

      const failure = failureOf(result);
      expect(failure.error.code, tool.name).toBe('forbidden');
      expect(failure.error.message, tool.name).toBe(REASON_MCP_FORBIDDEN);
      // Nothing of the pull request was read: the check is before the read.
      // The one read is the address of the repository, which is where the
      // check itself is addressed to — the address is held under the
      // repository and not under the pull request.
      expect(fake.readKeys.filter((key) => key.startsWith(PR_KEY_PREFIX)), tool.name).toEqual([]);
      expect(fake.counters.writes, tool.name).toBe(0);
    }
  });

  it('says the same thing whether the pull request is missing or forbidden', async () => {
    // Telling the two apart would tell a caller whether a pull request they
    // may not see exists, which is the thing the refusal is for.
    const answers: string[] = [];
    for (const status of [403, 404]) {
      fake.permission.status = status;
      const result = await prClearanceResult(request());
      answers.push(failureOf(result).error.message);
    }

    expect(answers[0]).toBe(answers[1]);
    expect(answers[0]).toBe(REASON_MCP_FORBIDDEN);
  });

  it('answers a caller who may read the pull request exactly what it answered before', async () => {
    const allowed = await Promise.all(tools.map((tool) => tool.run()));

    for (const result of allowed) {
      expect(result.ok).toBe(true);
    }
  });

  it('spends the same number of reads whatever the pull request answers', async () => {
    // A read that stopped at the first non-404 would spend one request on a
    // refusal and two on a pull request that is not there. The number of
    // round trips would then be a clock the caller can read, and it would say
    // exactly what the shared sentence exists to hide. The number is the
    // **number of spellings** — two for a uuid-only reference, the raw uuid
    // and its braced form — and it does not move with the answer.
    const counts: { status: number; reads: number }[] = [];
    for (const status of [200, 401, 403, 404]) {
      fake.permission.status = status;
      fake.permissionCalls.length = 0;
      await prClearanceResult(request());
      counts.push({ status, reads: fake.permissionCalls.length });
    }

    const expected = new Set(counts.map((count) => count.reads));
    expect([...expected]).toHaveLength(1);
    expect(counts[0]?.reads).toBe(2);
  });

  it('allows the caller when one spelling answers and the other refuses', async () => {
    // The spellings address the same repository and differ only in how the
    // uuid is encoded, so an `ok` under one of them is proof the person may
    // read the pull request. A refusal under the other must not outweigh it —
    // the platform says `forbidden` about a path it knows, and a spelling it
    // does not know answers 404, not 403.
    fake.permission.queue.push(403, 200);

    const result = await prClearanceResult(request());

    expect(result.ok).toBe(true);
    expect(fake.permissionCalls).toHaveLength(2);
  });

  it('allows the caller whichever order the two answers arrive in', async () => {
    // The order must not decide the answer either: a guard that let the first
    // entry of the array speak would refuse this one.
    fake.permission.queue.push(200, 403);

    const result = await prClearanceResult(request());

    expect(result.ok).toBe(true);
    expect(fake.permissionCalls).toHaveLength(2);
  });

  it('stays a refusal when the repository path itself cannot be found', async () => {
    // Every spelling of the path answers 404. The guard fails closed — the
    // caller learns nothing — and the tool answers instead of throwing.
    fake.permission.status = 404;

    for (const tool of tools) {
      const result = await tool.run();
      expect(result.ok, tool.name).toBe(false);
      expect(!result.ok && result.error.code, tool.name).toBe('forbidden');
    }
  });

  it('refuses a caller the platform answers 401 for, as it refuses a 403', async () => {
    const answers: string[] = [];
    for (const status of [401, 403]) {
      fake.permission.status = status;
      answers.push(failureOf(await prClearanceResult(request())).error.message);
    }

    expect(answers[0]).toBe(answers[1]);
  });

  it('does not pretend the caller was refused when the check itself fails', async () => {
    // A 500 on the person's read says nothing about the person's permission:
    // the answer is the store that could not be read, not a refusal.
    fake.permission.status = 500;

    const result = await prClearanceResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('permission_unverified');
    expect(failure.error.code).not.toBe('forbidden');
    expect(failure.error.message).toBe(REASON_MCP_PERMISSION_UNVERIFIED);
    // The recovery hint names the platform, not the store: the read that
    // failed was the permission read, and a caller sent to the store would
    // look in the wrong place.
    expect(failure.error.expected).toBe(EXPECTED_MCP_PERMISSION);
    expect(failure.error.expected).not.toBe(EXPECTED_MCP_STORE);
  });
});

describe('the clearance tool', () => {
  it('answers with the verdict the panel shows', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const result = await prClearanceResult(request());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tool).toBe('get-pr-clearance');
    expect(result.data.outcome).toBe('fail');
    expect(result.data.status).toBe('NEEDS_FIX');
    expect(result.data.badge).toBe('Holding');
    expect(result.data.reason).toBe('Holding — 1 thing to fix first');
    expect(result.data.findings).toEqual([
      'No test file changed alongside `src/billing/invoice.ts`.',
    ]);
    expect(result.data.findingCount).toBe(1);
    expect(result.data.artifact).toEqual({
      ref: prStateKey(REPO_UUID, PR_ID),
      commitSha: 'abc1234',
      decidedAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('answers with the gaps of the cached verdict of the last model run', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const result = await prClearanceResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.gapCount).toBe(2);
    expect(result.data.gaps[0]?.message).toContain('Nothing in this diff rounds the total.');
    expect(result.data.gaps[1]?.message).toContain('Currency conversion stays in the service layer.');
    expect(result.data.gaps[1]?.files).toEqual(['src/billing/invoice.ts']);
    expect(result.data.degraded).toEqual([]);
  });

  it('says that the gaps could not be read when the cached verdict is gone', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');

    const result = await prClearanceResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.outcome).toBe('fail');
    expect(result.data.gaps).toEqual([]);
    expect(result.data.degraded).toHaveLength(1);
    expect(result.data.degraded[0]?.status).toBe('unknown');
  });

  it('holds five findings in the compact answer and every one in the full answer', async () => {
    storeState(
      state({
        failures: ['one', 'two', 'three', 'four', 'five', 'six', 'seven'],
      }),
    );

    const compact = await prClearanceResult(request());
    const full = await prClearanceResult(request({ detailLevel: 'full' }));
    if (!compact.ok || !full.ok) throw new Error('the tool did not answer');

    expect(compact.data.findings).toHaveLength(5);
    expect(compact.data.findingCount).toBe(7);
    expect(full.data.findings).toHaveLength(7);
    expect(full.data.findingCount).toBe(7);
  });

  it('holds five gaps in the compact answer and every one in the full answer', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');
    fake.store.set(
      `audit:d1:c1`,
      envelope(
        cachedAudit({
          audit: {
            coveredCriteria: [],
            uncoveredCriteria: Array.from({ length: 6 }, (_unused, index) => ({
              criterion: `criterion ${index}`,
              reason: 'nothing answers it',
            })),
            mixedIntent: { mixed: false, couldNotTell: false, reason: 'one thing', files: [] },
            contradictions: [],
            summary: 'six criteria',
          },
        }),
      ),
    );

    const compact = await prClearanceResult(request());
    const full = await prClearanceResult(request({ detailLevel: 'full' }));
    if (!compact.ok || !full.ok) throw new Error('the tool did not answer');

    expect(compact.data.gaps).toHaveLength(5);
    expect(compact.data.gapCount).toBe(6);
    expect(full.data.gaps).toHaveLength(6);
  });

  it('keeps the gaps of one file when the caller names that file', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');

    const result = await prClearanceResult(request({ filePath: 'src/billing/invoice.ts' }));
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.gaps).toHaveLength(1);
    expect(result.data.gaps[0]?.files).toEqual(['src/billing/invoice.ts']);
  });

  it('says that nobody checked the pull request when there is no state', async () => {
    const result = await prClearanceResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('not_checked');
    expect(failure.error.message).toContain('has not checked this pull request yet');
  });

  it('says that the store could not be read when the store is down', async () => {
    fake.fails = true;

    const result = await prClearanceResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('store_unreadable');
  });

  it('says that the request named no pull request when it named none', async () => {
    const result = await prClearanceResult({ payload: { repoUuid: REPO_UUID } });

    const failure = failureOf(result);
    expect(failure.error.code).toBe('invalid_input');
    expect(failure.error.message).toContain('did not name a pull request');
    expect(failure.error.expected).toContain('repoUuid');
  });

  it('says that the detail level is not one of the two when it is not', async () => {
    storeState(state());

    const result = await prClearanceResult(request({ detailLevel: 'deep' }));

    const failure = failureOf(result);
    expect(failure.error.code).toBe('invalid_input');
    expect(failure.error.message).toContain("detailLevel must be 'compact' or 'full'");
  });

  it('says that the detail level is not one of the two when it is null', async () => {
    storeState(state());

    const result = await prClearanceResult({
      payload: { repoUuid: REPO_UUID, prId: PR_ID },
      detailLevel: null,
    });

    const failure = failureOf(result);
    expect(failure.error.code).toBe('invalid_input');
    expect(failure.error.message).toContain("detailLevel must be 'compact' or 'full'");
  });

  it('reads a request that arrived as a JSON string of a JSON string', async () => {
    storeState(state());

    const result = await prClearanceResult(JSON.stringify(JSON.stringify(request())));

    expect(result.ok).toBe(true);
  });
});

describe('the reading-guide tool', () => {
  it('answers with the cached guide', async () => {
    storeLastRun('d1', 'c1');
    storeCachedGuide('d1', 2);

    const result = await readingGuideResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.tool).toBe('get-reading-guide');
    expect(result.data.summary).toBe('Read the billing service first: the total is rounded there.');
    expect(result.data.entries).toHaveLength(2);
    expect(result.data.entryCount).toBe(2);
    expect(result.data.entries[0]?.path).toBe('src/billing/file-0.ts');
  });

  it('holds five entries in the compact answer and every one in the full answer', async () => {
    storeLastRun('d1', 'c1');
    storeCachedGuide('d1', 7);

    const compact = await readingGuideResult(request());
    const full = await readingGuideResult(request({ detailLevel: 'full' }));
    if (!compact.ok || !full.ok) throw new Error('the tool did not answer');

    expect(compact.data.entries).toHaveLength(5);
    expect(compact.data.entryCount).toBe(7);
    expect(full.data.entries).toHaveLength(7);
  });

  it('keeps the entry of one file when the caller names that file', async () => {
    storeLastRun('d1', 'c1');
    storeCachedGuide('d1', 3);

    const result = await readingGuideResult(request({ filePath: 'src/billing/file-1.ts' }));
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.entries).toHaveLength(1);
    expect(result.data.entries[0]?.path).toBe('src/billing/file-1.ts');
    expect(result.data.entryCount).toBe(1);
  });

  it('says that the cache holds nothing when nobody ran the model', async () => {
    const result = await readingGuideResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('cache_missing');
    expect(failure.error.expected).toContain('the reading guide is built by the Decide module');
  });

  it('says that the cache holds nothing when the guide is not in it', async () => {
    storeLastRun('d1', 'c1');

    const result = await readingGuideResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('cache_missing');
  });

  it('says that the cache holds nothing when the diff has no hash', async () => {
    fake.store.set(prLastLlmRunAtKey(REPO_UUID, PR_ID), {
      id: 'run-1',
      at: Date.now(),
      diffHash: null,
      contextDigest: null,
    });

    const result = await readingGuideResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('cache_missing');
  });

  it('does not write to the store and does not run the model', async () => {
    storeLastRun('d1', 'c1');
    storeCachedGuide('d1', 1);

    await readingGuideResult(request());

    expect(fake.counters.writes).toBe(0);
    expect(fake.chatCalls).toBe(0);
  });

  it('says that the cached guide came out of the cache', async () => {
    storeLastRun('d1', 'c1');
    storeCachedGuide('d1', 1);

    const result = await readingGuideResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.source).toBe('cache');
  });

  it('builds the guide out of the risk order when the cache holds none', async () => {
    // There is no guide in the cache, and the answer is the risk order of
    // the changed files: the same order the model would have been given,
    // without the model and without a credit.
    storeLastRun('d1', 'c1');
    storeDiffstat([
      { path: 'src/billing/invoice.ts', status: 'modified', linesAdded: 40, linesRemoved: 10 },
      { path: 'src/billing/tax.ts', status: 'modified', linesAdded: 5, linesRemoved: 1 },
    ]);

    const result = await readingGuideResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.source).toBe('deterministic-fallback');
    expect(result.data.entries.map((entry) => entry.path)).toEqual([
      'src/billing/invoice.ts',
      'src/billing/tax.ts',
    ]);
    expect(result.data.degraded.map((degradation) => degradation.reason)).toContain(
      REASON_GUIDE_DETERMINISTIC,
    );
  });

  it('runs no model for the guide it builds itself', async () => {
    storeLastRun('d1', 'c1');
    storeDiffstat([
      { path: 'src/billing/invoice.ts', status: 'modified', linesAdded: 40, linesRemoved: 10 },
    ]);

    await readingGuideResult(request());

    expect(fake.chatCalls).toBe(0);
    expect(fake.counters.writes).toBe(0);
  });

  it('says that the cache holds nothing when the changed files are not known', async () => {
    storeLastRun('d1', 'c1');

    const result = await readingGuideResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('cache_missing');
  });
});

describe('the probable-cause tool', () => {
  it('answers with the pull requests that touched the same files', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.rows = [
      {
        pr_key: 'repo-uuid:41',
        author_id: 'account-author',
        reviewer_id: 'account-reviewer',
        jira_keys: 'PROJ-114',
        merged_at: '2026-11-20 10:00:00',
        summary: 'PROJ-114: the export writes one file per invoice',
      },
    ];

    const result = await probableCauseResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.tool).toBe('find-probable-cause');
    expect(result.data.paths).toEqual(['src/billing/invoice.ts']);
    expect(result.data.candidateCount).toBe(1);
    expect(result.data.candidates[0]).toEqual({
      prKey: 'repo-uuid:41',
      authorId: 'account-author',
      reviewerId: 'account-reviewer',
      jiraKeys: ['PROJ-114'],
      mergedAt: '2026-11-20T10:00:00.000Z',
      summary: 'PROJ-114: the export writes one file per invoice',
    });
  });

  it('holds five candidates in the compact answer and every one in the full answer', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.rows = Array.from({ length: 7 }, (_unused, index) => ({
      pr_key: `repo-uuid:${index}`,
      author_id: 'account-author',
      reviewer_id: null,
      jira_keys: '',
      merged_at: '2026-11-20 10:00:00',
      summary: `pull request ${index}`,
    }));

    const compact = await probableCauseResult(request());
    const full = await probableCauseResult(request({ detailLevel: 'full' }));
    if (!compact.ok || !full.ok) throw new Error('the tool did not answer');

    expect(compact.data.candidates).toHaveLength(5);
    expect(compact.data.candidateCount).toBe(7);
    expect(full.data.candidates).toHaveLength(7);
  });

  it('looks for the file the caller names, and for nothing else', async () => {
    const result = await probableCauseResult(request({ filePath: 'src/billing/ledger.ts' }));
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.paths).toEqual(['src/billing/ledger.ts']);
  });

  it('says that nobody checked the pull request when there is no file list', async () => {
    const result = await probableCauseResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('not_checked');
  });

  it('says that the database could not be read when it could not be read', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.sqlFails = true;

    const result = await probableCauseResult(request());

    const failure = failureOf(result);
    expect(failure.error.code).toBe('store_unreadable');
  });

  it('answers with the files of a merged pull request when the store forgot them', async () => {
    // The store forgets the file list when the check of a pull request is
    // done with it, and the ownership table still holds the files of a pull
    // request that landed.
    fake.fileRows = [{ file_path: 'src/billing/invoice.ts' }];
    fake.rows = [
      {
        pr_key: 'repo-uuid:41',
        author_id: 'account-author',
        reviewer_id: null,
        jira_keys: 'PROJ-114',
        merged_at: '2026-11-20 10:00:00',
        summary: 'PROJ-114: the export writes one file per invoice',
      },
    ];

    const result = await probableCauseResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.paths).toEqual(['src/billing/invoice.ts']);
    expect(result.data.candidateCount).toBe(1);
  });

  it('leaves the pull request itself out of the candidates', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.rows = [
      {
        pr_key: `${REPO_UUID}:${PR_ID}`,
        author_id: 'account-author',
        reviewer_id: null,
        jira_keys: 'PROJ-114',
        merged_at: '2026-11-20 10:00:00',
        summary: 'the pull request itself',
      },
      {
        pr_key: 'repo-uuid:41',
        author_id: 'account-author',
        reviewer_id: null,
        jira_keys: 'PROJ-114',
        merged_at: '2026-11-19 10:00:00',
        summary: 'PROJ-114: the export writes one file per invoice',
      },
    ];

    const result = await probableCauseResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.candidates.map((candidate) => candidate.prKey)).toEqual(['repo-uuid:41']);
  });

  it('answers with an empty list when nothing touched the same files', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.rows = [];

    const result = await probableCauseResult(request());
    if (!result.ok) throw new Error('the tool did not answer');

    expect(result.data.candidates).toEqual([]);
    expect(result.data.candidateCount).toBe(0);
  });
});

describe('the envelope of every tool', () => {
  it('is a JSON string that holds the answer', async () => {
    storeState(state());

    const raw = await getPrClearance(request());

    const parsed = JSON.parse(raw) as McpToolResult<unknown>;
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.tool).toBe('get-pr-clearance');
  });

  it('is a JSON string that holds the failure', async () => {
    const raw = await getReadingGuide(request());

    const parsed = JSON.parse(raw) as McpToolResult<unknown>;
    expect(parsed.ok).toBe(false);
  });

  it('never throws, whatever it is given', async () => {
    const nonsense = [undefined, null, 42, 'not a request', [], { payload: 'not an object' }];

    for (const input of nonsense) {
      const clearance = await prClearanceResult(input);
      const guide = await readingGuideResult(input);
      const cause = await probableCauseResult(input);
      expect(clearance.ok).toBe(false);
      expect(guide.ok).toBe(false);
      expect(cause.ok).toBe(false);
    }
  });

  it('never throws when the store is down', async () => {
    fake.fails = true;

    const clearance = await prClearanceResult(request());
    const guide = await readingGuideResult(request());
    const cause = await probableCauseResult(request());

    expect(failureOf(clearance).error.code).toBe('store_unreadable');
    expect(failureOf(guide).error.code).toBe('store_unreadable');
    expect(failureOf(cause).error.code).toBe('store_unreadable');
  });

  it('never throws when the database is down', async () => {
    storeFiles(['src/billing/invoice.ts']);
    fake.sqlFails = true;

    const cause = await probableCauseResult(request());

    expect(failureOf(cause).error.code).toBe('store_unreadable');
  });

  it('never throws when the tool is handed a nonsense handler input', async () => {
    const raw = await findProbableCause('not a request at all');

    const parsed = JSON.parse(raw) as McpToolResult<unknown>;
    expect(parsed.ok).toBe(false);
  });

  it('says every failure in one sentence, with a code', async () => {
    const failure = failureOf(await prClearanceResult(request()));

    expect(failure.error.code).toBe('not_checked');
    expect(failure.error.message.split('.').filter((part) => part.length > 0)).toHaveLength(1);
  });

  it('spends no credit and writes nothing', async () => {
    storeState(state());
    storeLastRun('d1', 'c1');
    storeCachedAudit('d1', 'c1');
    storeCachedGuide('d1', 2);
    storeFiles(['src/billing/invoice.ts']);

    await prClearanceResult(request());
    await readingGuideResult(request());
    await probableCauseResult(request());

    expect(fake.chatCalls).toBe(0);
    expect(fake.counters.writes).toBe(0);
  });
});
