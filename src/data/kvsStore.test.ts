import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  actionScope,
  auditCacheKey,
  CACHE_TTL_MS,
  claimLlmRun,
  cleanupPullRequest,
  DEFAULT_LLM_COOLDOWN_MS,
  eventScope,
  guideCacheKey,
  KvsStoreError,
  MAX_PR_FILES,
  MAX_STATE_FAILURES,
  normalizePrId,
  OPEN_PR_TTL_DAYS,
  openPrKey,
  prFilesKey,
  prLastLlmRunAtKey,
  prStateKey,
  readAuditCache,
  readGuideCache,
  readLastLlmRunAt,
  readOpenPrIndex,
  readPrFiles,
  readPrState,
  removeOpenPr,
  savePrFiles,
  savePrState,
  upsertOpenPr,
  writeAuditCache,
  writeGuideCache,
  type ActionScope,
  type CacheParser,
  type EventScope,
  type PrState,
} from './kvsStore';

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store is a map, and the counters say how often the module wrote, read
 * or deleted, so a test can prove that a read path writes nothing. The
 * stand-in keeps the contract of the real SDK: `WhereConditions.beginsWith`
 * hands over `{ condition, values }`, a missing key reads as `undefined`, and
 * a write with the "fail if the key is there" policy fails when it is.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0, lists: 0 };
  const switches = {
    failTtl: false,
    failQuery: false,
    failGet: false,
    failDelete: false,
  };
  const setOptions = new Map<string, { ttl?: { value: number; unit: string }; keyPolicy?: string }>();

  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      if (switches.failGet) {
        throw new Error('the store cannot be reached');
      }
      return store.get(key) as T | undefined;
    },
    async set<T>(
      key: string,
      value: T,
      options?: { ttl?: { value: number; unit: string }; keyPolicy?: string },
    ): Promise<void> {
      if (options?.ttl !== undefined && switches.failTtl) {
        throw new Error('this install refuses the expiry option');
      }
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        throw new Error('the key is already there');
      }
      counters.writes += 1;
      store.set(key, value);
      setOptions.set(key, options ?? {});
    },
    async delete(key: string): Promise<void> {
      if (switches.failDelete) {
        throw new Error('the store refuses the delete');
      }
      counters.deletes += 1;
      store.delete(key);
    },
    query() {
      const builder = {
        prefix: '',
        offset: 0,
        size: Number.MAX_SAFE_INTEGER,
        where(_property: 'key', clause: { condition: string; values: readonly string[] }) {
          builder.prefix = clause.values[0] ?? '';
          return builder;
        },
        limit(size: number) {
          builder.size = size;
          return builder;
        },
        cursor(cursor: string) {
          builder.offset = Number(cursor);
          return builder;
        },
        async getMany<T>() {
          counters.lists += 1;
          if (switches.failQuery) {
            throw new Error('this install has no query API');
          }
          const matching = [...store.entries()]
            .filter(([key]) => key.startsWith(builder.prefix))
            .map(([key, value]) => ({ key, value: value as T }));
          const page = matching.slice(builder.offset, builder.offset + builder.size);
          const next = builder.offset + builder.size;
          return next < matching.length
            ? { results: page, nextCursor: String(next) }
            : { results: page };
        },
      };
      return builder;
    },
  };

  return { store, counters, switches, setOptions, kvs };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  default: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'BEGINS_WITH', values: [value] }),
  },
}));

const REPO = '{5f9c1b2a-0000-4000-8000-abcdefabcdef}';
const BARE_REPO = '5f9c1b2a-0000-4000-8000-abcdefabcdef';

/** A pull request event, the way Bitbucket delivers one. */
const EVENT = {
  eventType: 'avi:bitbucket:created:pullrequest',
  repository: { uuid: REPO },
  pullrequest: { id: 7 },
};

/** The request of a custom action somebody pressed. */
const ACTION = { payload: { actionId: 'run-check' } };

/** A check that accepts anything with a verdict in it. */
const verdictParser: CacheParser<{ verdict: string }> = (value) =>
  typeof value === 'object' &&
  value !== null &&
  'verdict' in value &&
  typeof (value as { verdict: unknown }).verdict === 'string'
    ? { ok: true, value: value as { verdict: string } }
    : { ok: false, reason: 'the cached value is not a verdict' };

function state(overrides: Partial<PrState> = {}): PrState {
  return {
    status: 'NEEDS_FIX',
    commitSha: 'abc123',
    decidedAt: '2026-11-30T12:00:00.000Z',
    failures: ['the acceptance criterion about login is not covered'],
    ...overrides,
  };
}

beforeEach(() => {
  fake.store.clear();
  fake.setOptions.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  fake.counters.lists = 0;
  fake.switches.failTtl = false;
  fake.switches.failQuery = false;
  fake.switches.failGet = false;
  fake.switches.failDelete = false;
});

describe('kvsStore — keys', () => {
  it('unwraps the repository UUID once, at the boundary', () => {
    expect(prStateKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:state`);
    expect(prFilesKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:files`);
    expect(prLastLlmRunAtKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:lastLlmRunAt`);
    expect(openPrKey(REPO, 7)).toBe(`openpr:${BARE_REPO}:7`);
  });

  it('leaves an already unwrapped UUID alone', () => {
    expect(prStateKey(BARE_REPO, 7)).toBe(`pr:${BARE_REPO}:7:state`);
  });

  it('gives a pull request the same key whatever shape its number has', () => {
    expect(prStateKey(REPO, '07')).toBe(prStateKey(REPO, 7));
    expect(prStateKey(REPO, '7')).toBe(prStateKey(REPO, 7));
  });

  it('refuses a number that is not a pull request number', () => {
    expect(() => normalizePrId('abc')).toThrow(KvsStoreError);
    expect(() => normalizePrId(0)).toThrow(KvsStoreError);
    expect(() => normalizePrId(-3)).toThrow(KvsStoreError);
    expect(() => normalizePrId(1.5)).toThrow(KvsStoreError);
  });

  it('keys the audit cache by the diff and the context', () => {
    expect(auditCacheKey('diff', 'ctx')).toBe('audit:diff:ctx');
    expect(guideCacheKey('diff')).toBe('guide:diff');
  });
});

describe('kvsStore — the state of a pull request', () => {
  it('stores the state and reads it back', async () => {
    const written = await savePrState(eventScope(EVENT), REPO, 7, state());

    expect(written.written).toBe(true);
    expect(await readPrState(REPO, 7)).toEqual({ kind: 'found', state: state() });
  });

  it('replaces the state instead of appending to it', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state({ failures: ['first'] }));
    await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ failures: ['second'], status: 'READY_FOR_LEAD' }),
    );

    const stored = await readPrState(REPO, 7);
    expect(stored).toEqual({
      kind: 'found',
      state: state({ failures: ['second'], status: 'READY_FOR_LEAD' }),
    });
  });

  it('does not write again when nothing about the decision changed', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());
    const writesAfterFirst = fake.counters.writes;

    const written = await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ decidedAt: '2026-12-01T09:30:00.000Z' }),
    );

    expect(written.written).toBe(false);
    expect(fake.counters.writes).toBe(writesAfterFirst);
  });

  it('writes again when the status changes', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());
    const writesAfterFirst = fake.counters.writes;

    const written = await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ status: 'READY_FOR_LEAD', decidedAt: '2026-12-01T09:30:00.000Z' }),
    );

    expect(written.written).toBe(true);
    expect(fake.counters.writes).toBe(writesAfterFirst + 1);
  });

  it('bounds the findings a pull request may carry and says what it dropped', async () => {
    const failures = Array.from({ length: 9 }, (_unused, index) => `finding ${index}`);

    const written = await savePrState(eventScope(EVENT), REPO, 7, state({ failures }));

    expect(written.droppedFindings).toBe(9 - MAX_STATE_FAILURES);
    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.state.failures).toHaveLength(MAX_STATE_FAILURES);
    expect(stored.state.failures[0]).toBe('finding 0');
  });

  it('keeps two lines of a finding and says what it dropped', async () => {
    const written = await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ failures: ['line one\nline two\nline three'] }),
    );

    expect(written.droppedLines).toBe(1);
    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.state.failures).toEqual(['line one\nline two …']);
  });

  it('keeps the changed paths and replaces them whole', async () => {
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts', 'src/b.ts']);
    expect(await readPrFiles(REPO, 7)).toEqual(['src/a.ts', 'src/b.ts']);

    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/c.ts']);
    expect(await readPrFiles(REPO, 7)).toEqual(['src/c.ts']);
  });

  it('does not write the same list of paths twice', async () => {
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts']);
    const writesAfterFirst = fake.counters.writes;

    const written = await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts']);

    expect(written.written).toBe(false);
    expect(fake.counters.writes).toBe(writesAfterFirst);
  });

  it('bounds the number of changed paths and says what it dropped', async () => {
    const files = Array.from({ length: MAX_PR_FILES + 25 }, (_unused, index) => `src/${index}.ts`);

    const written = await savePrFiles(eventScope(EVENT), REPO, 7, files);

    expect(written.droppedPaths).toBe(25);
    expect(await readPrFiles(REPO, 7)).toHaveLength(MAX_PR_FILES);
  });

  it('reads nothing as nothing', async () => {
    expect(await readPrState(REPO, 7)).toEqual({ kind: 'missing' });
    expect(await readPrFiles(REPO, 7)).toEqual([]);
  });

  it('says so when the state cannot be read', async () => {
    fake.store.set(prStateKey(REPO, 7), { status: 'NOT_A_STATE' });

    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('unreadable');
  });

  it('says so when the store cannot be reached', async () => {
    fake.switches.failGet = true;

    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('unavailable');
    if (stored.kind !== 'unavailable') return;
    expect(stored.reason).toContain('cannot be reached');
  });
});

describe('kvsStore — the scopes that allow a write', () => {
  it('refuses a scope that was written by hand', async () => {
    const forgedEvent = { kind: 'event' } as unknown as EventScope;
    const forgedAction = { kind: 'action' } as unknown as ActionScope;

    await expect(savePrState(forgedEvent, REPO, 7, state())).rejects.toBeInstanceOf(KvsStoreError);
    await expect(savePrFiles(forgedEvent, REPO, 7, ['src/a.ts'])).rejects.toBeInstanceOf(
      KvsStoreError,
    );
    await expect(
      claimLlmRun(forgedEvent, { repoUuid: REPO, prId: 7 }),
    ).rejects.toBeInstanceOf(KvsStoreError);
    await expect(
      writeAuditCache(forgedEvent, 'diff', 'ctx', { verdict: 'hold' }),
    ).rejects.toBeInstanceOf(KvsStoreError);
    await expect(upsertOpenPr(forgedEvent, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
    await expect(removeOpenPr(forgedEvent, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
    await expect(cleanupPullRequest(forgedEvent, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
    await expect(savePrState(forgedAction, REPO, 7, state())).rejects.toBeInstanceOf(KvsStoreError);
    expect(fake.counters.writes).toBe(0);
  });

  it('refuses an event scope for a payload that is not a pull request event', () => {
    expect(() => eventScope({})).toThrow(KvsStoreError);
    expect(() => eventScope({ eventType: 'avi:bitbucket:created:pullrequest' })).toThrow(
      KvsStoreError,
    );
    expect(() => eventScope({ ...EVENT, eventType: 'something.else' })).toThrow(KvsStoreError);
    expect(() => eventScope(undefined)).toThrow(KvsStoreError);
  });

  it('refuses an event scope for the payload of a merge check', () => {
    const mergeCheck = {
      workspace: { uuid: BARE_REPO },
      repository: { uuid: REPO },
      pullrequest: { id: 7 },
      trigger: { type: 'avi:bitbucket:created:pullrequest' },
    };

    expect(() => eventScope(mergeCheck)).toThrow(KvsStoreError);
  });

  it('takes an event scope for a pull request event', () => {
    expect(eventScope(EVENT).kind).toBe('event');
  });

  it('refuses an action scope for a request that names no action', () => {
    expect(() => actionScope({ payload: {} })).toThrow(KvsStoreError);
    expect(() => actionScope({})).toThrow(KvsStoreError);
    expect(() => actionScope(undefined)).toThrow(KvsStoreError);
  });

  it('takes an action scope for a request that names the action', () => {
    expect(actionScope({ payload: { actionId: 'run-check' } }).kind).toBe('action');
    expect(actionScope({ payload: { actionToken: 'token' } }).kind).toBe('action');
    expect(actionScope({ payload: { actionVerb: 'GET' } }).kind).toBe('action');
  });

  it('lets a person asking write the state and the caches', async () => {
    const scope = actionScope(ACTION);

    expect((await savePrState(scope, REPO, 7, state())).written).toBe(true);
    expect((await savePrFiles(scope, REPO, 7, ['src/a.ts'])).written).toBe(true);
    expect((await writeAuditCache(scope, 'diff', 'ctx', { verdict: 'hold' })).expiryScheduled).toBe(
      true,
    );
    expect((await writeGuideCache(scope, 'diff', ['read this'])).expiryScheduled).toBe(true);
  });

  it('keeps the writes of a pull request lifecycle away from a person asking', async () => {
    const scope = actionScope(ACTION) as unknown as EventScope;

    await expect(upsertOpenPr(scope, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
    await expect(removeOpenPr(scope, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
    await expect(cleanupPullRequest(scope, REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
  });
});

describe('kvsStore — the burst debounce', () => {
  it('lets the model run when it never ran', async () => {
    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
    expect(claim.lastRunAt).toBe(1_000);
  });

  it('holds the model back while the cooldown lasts', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 21_000 });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('held');
    expect(claim.retryAfterMs).toBe(DEFAULT_LLM_COOLDOWN_MS - 20_000);
  });

  it('lets the model run once the cooldown has passed', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('holds a claim that a clock in the future made', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 + 3_600_000 });

    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('held');
    expect(claim.retryAfterMs).toBeLessThanOrEqual(DEFAULT_LLM_COOLDOWN_MS);
  });

  it('lets a manual run past the cooldown', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(actionScope(ACTION), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      bypass: true,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('bypassed');
  });

  it('keeps the cooldown of one pull request out of another', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 8, now: 2_000 });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('takes the cooldown a caller gives it', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      cooldownMs: 10_000,
    });

    expect(claim.allowed).toBe(false);
    expect(claim.retryAfterMs).toBe(9_000);
  });

  it('does not hold the model back when there is no cooldown', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_001,
      cooldownMs: 0,
    });

    expect(claim.allowed).toBe(true);
  });

  it('remembers when the model last ran', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(await readLastLlmRunAt(REPO, 7)).toBe(1_000);
  });

  it('refuses to answer the same commit and the same context twice', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('already-audited');
    expect(claim.retryAfterMs).toBe(0);
  });

  it('answers a changed context for the same commit', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      commitSha: 'abc123',
      contextDigest: 'ctx-2',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('holds a new commit back while the cooldown lasts, and says which commit it covered', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      commitSha: 'def456',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('held');
    expect(claim.lastRunCommitSha).toBe('abc123');
    expect(claim.lastRunContextDigest).toBe('ctx-1');
  });

  it('answers a new commit once the cooldown has passed', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      commitSha: 'def456',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
    expect(claim.lastRunCommitSha).toBe('def456');
  });

  it('answers again when the answer it had is too old to be in the cache', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + CACHE_TTL_MS,
      commitSha: 'abc123',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
  });
});

describe('kvsStore — the caches', () => {
  it('reads back a verdict for the same diff and the same context', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(await readAuditCache('diff', 'ctx', verdictParser)).toEqual({
      kind: 'hit',
      value: { verdict: 'hold' },
    });
  });

  it('does not answer a changed context with an older verdict', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(await readAuditCache('diff', 'other-ctx', verdictParser)).toEqual({ kind: 'miss' });
  });

  it('does not answer a changed diff with an older verdict', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(await readAuditCache('other-diff', 'ctx', verdictParser)).toEqual({ kind: 'miss' });
  });

  it('does not reuse a verdict that is older than its lifetime', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' }, 1_000);

    expect(await readAuditCache('diff', 'ctx', verdictParser, 1_000 + CACHE_TTL_MS - 1)).toEqual({
      kind: 'hit',
      value: { verdict: 'hold' },
    });
    expect(await readAuditCache('diff', 'ctx', verdictParser, 1_000 + CACHE_TTL_MS)).toEqual({
      kind: 'miss',
    });
  });

  it('tells a cached verdict that is nothing from a verdict that is missing', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', null);

    expect(
      await readAuditCache('diff', 'ctx', (value) =>
        value === null ? { ok: true, value: null } : { ok: false, reason: 'not nothing' },
      ),
    ).toEqual({ kind: 'hit', value: null });
  });

  it('says a cached value that the check refuses is invalid, not an answer', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { something: 'else' });

    const read = await readAuditCache('diff', 'ctx', verdictParser);

    expect(read.kind).toBe('invalid');
    if (read.kind !== 'invalid') return;
    expect(read.reason).toContain('not a verdict');
  });

  it('keeps the reading guide under the diff alone', async () => {
    await writeGuideCache(eventScope(EVENT), 'diff', ['read this first']);

    expect(
      await readGuideCache('diff', (value) =>
        Array.isArray(value) ? { ok: true, value: value as string[] } : { ok: false, reason: 'no' },
      ),
    ).toEqual({ kind: 'hit', value: ['read this first'] });
    expect(await readGuideCache('other-diff', verdictParser)).toEqual({ kind: 'miss' });
  });

  it('asks the platform to expire the key', async () => {
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(fake.setOptions.get(auditCacheKey('diff', 'ctx'))?.ttl).toEqual({
      value: 7,
      unit: 'DAYS',
    });
  });

  it('stores the verdict even when the install refuses the expiry option', async () => {
    fake.switches.failTtl = true;

    const written = await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(written.expiryScheduled).toBe(false);
    expect(await readAuditCache('diff', 'ctx', verdictParser)).toEqual({
      kind: 'hit',
      value: { verdict: 'hold' },
    });
  });

  it('says the platform will expire the key when it agreed', async () => {
    const written = await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    expect(written.expiryScheduled).toBe(true);
  });

  it('names both failures when the store refuses the value twice', async () => {
    fake.switches.failTtl = true;
    fake.switches.failDelete = true;
    const failingSet = vi
      .spyOn(fake.kvs, 'set')
      .mockRejectedValue(new Error('the store refuses the value'));

    await expect(writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' })).rejects.toThrow(
      /refuses the value/,
    );

    failingSet.mockRestore();
  });
});

describe('kvsStore — the open pull-request index', () => {
  it('holds an open pull request', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    const index = await readOpenPrIndex();
    expect(index.complete).toBe(true);
    expect(index.entries).toHaveLength(1);
    expect(index.entries[0]).toMatchObject({ repoUuid: BARE_REPO, prId: 7 });
  });

  it('refreshes an entry instead of adding a second one', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_100_000);

    const index = await readOpenPrIndex();
    expect(index.entries).toHaveLength(1);
    expect(index.entries[0]?.updatedAt).toBe(new Date(1_700_000_100_000).toISOString());
  });

  it('holds the newest pull request first', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await upsertOpenPr(eventScope(EVENT), REPO, 8, 1_700_000_100_000);

    const index = await readOpenPrIndex();
    expect(index.entries.map((entry) => entry.prId)).toEqual([8, 7]);
  });

  it('asks the platform to expire the entry, so a forgotten entry goes away', async () => {
    const expiryScheduled = await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(expiryScheduled).toBe(true);
    expect(fake.setOptions.get(openPrKey(REPO, 7))?.ttl).toEqual({
      value: OPEN_PR_TTL_DAYS,
      unit: 'DAYS',
    });
  });

  it('drops a pull request that is no longer open', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await removeOpenPr(eventScope(EVENT), REPO, 7);

    expect((await readOpenPrIndex()).entries).toHaveLength(0);
  });

  it('writes nothing when the pull request is not in the index', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    const writesAfterUpsert = fake.counters.writes;

    await removeOpenPr(eventScope(EVENT), REPO, 99);

    expect(fake.counters.writes).toBe(writesAfterUpsert);
  });

  it('reads an empty index when there is none', async () => {
    const index = await readOpenPrIndex();

    expect(index.entries).toEqual([]);
    expect(index.complete).toBe(true);
  });

  it('says the index is not complete when it cannot be listed', async () => {
    fake.switches.failQuery = true;

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('says the index is not complete when an entry cannot be read', async () => {
    fake.store.set(openPrKey(REPO, 7), { repoUuid: BARE_REPO, prId: 'seven' });

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });
});

describe('kvsStore — the cleanup of a pull request', () => {
  it('deletes every key of the pull request, including a key it did not write', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts']);
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });
    fake.store.set(`pr:${BARE_REPO}:7:something-else`, 'left behind');

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys.sort()).toEqual(
      [
        `pr:${BARE_REPO}:7:files`,
        `pr:${BARE_REPO}:7:lastLlmRunAt`,
        `pr:${BARE_REPO}:7:something-else`,
        `pr:${BARE_REPO}:7:state`,
      ].sort(),
    );
    expect(result.survivors).toEqual([]);
    expect(result.listingComplete).toBe(true);
    expect(fake.store.size).toBe(0);
  });

  it('drops the pull request from the open index', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys).toContain(openPrKey(REPO, 7));
    expect((await readOpenPrIndex()).entries).toHaveLength(0);
  });

  it('leaves the keys of another pull request alone', async () => {
    await savePrState(eventScope(EVENT), REPO, 8, state());

    await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect((await readPrState(REPO, 8)).kind).toBe('found');
  });

  it('does nothing for a pull request that stored nothing', async () => {
    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys).toEqual([]);
    expect(result.failedKeys).toEqual([]);
  });

  it('names a key it could not delete', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());
    fake.switches.failDelete = true;

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.failedKeys).toContain(prStateKey(REPO, 7));
    expect(result.survivors).toContain(prStateKey(REPO, 7));
  });

  it('deletes every key even when the listing takes more than one page', async () => {
    for (let index = 0; index < 250; index += 1) {
      fake.store.set(`pr:${BARE_REPO}:7:key-${index}`, 'left behind');
    }

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys).toHaveLength(250);
    expect(fake.store.size).toBe(0);
    expect(fake.counters.lists).toBeGreaterThan(1);
  });

  it('says the listing was not the whole truth when the install has no query API', async () => {
    fake.switches.failQuery = true;
    await savePrState(eventScope(EVENT), REPO, 7, state());
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts']);

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.listingComplete).toBe(false);
    expect(result.deletedKeys.sort()).toEqual(
      [`pr:${BARE_REPO}:7:files`, `pr:${BARE_REPO}:7:state`].sort(),
    );
    expect(await readPrState(REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('cleans up a pull request whose number came as a string', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, '7');

    expect(result.deletedKeys).toContain(prStateKey(REPO, 7));
    expect(await readPrState(REPO, 7)).toEqual({ kind: 'missing' });
  });
});

describe('kvsStore — render paths read', () => {
  it('writes nothing while reading', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts']);
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await writeAuditCache(eventScope(EVENT), 'diff', 'ctx', { verdict: 'hold' });

    const writesAfterSetup = fake.counters.writes;

    await readPrState(REPO, 7);
    await readPrFiles(REPO, 7);
    await readOpenPrIndex();
    await readAuditCache('diff', 'ctx', verdictParser);
    await readLastLlmRunAt(REPO, 7);

    expect(fake.counters.writes).toBe(writesAfterSetup);
  });
});
