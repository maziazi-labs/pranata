import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  actionScope,
  auditCacheKey,
  CACHE_TTL_MS,
  claimLlmRun,
  cleanupPullRequest,
  completeLlmRun,
  CUT_OFF_MARKER_TTL_MS,
  cutOffMarkerKey,
  DEFAULT_LLM_COOLDOWN_MS,
  eventScope,
  FORGET_AUDIT_KEY_PREFIX,
  FORGET_AUDIT_TTL_DAYS,
  FORGET_PROPOSAL_KEY_PREFIX,
  FORGET_PROPOSAL_TTL_DAYS,
  forgetAuditKey,
  forgetPressScope,
  forgetProposalKey,
  forgetProposalScope,
  guideCacheKey,
  isExpiryRefused,
  KvsStoreError,
  MAX_ASSIGNEE_BYTES,
  MAX_FAILURE_BYTES,
  MAX_PATH_BYTES,
  MAX_PR_FILES,
  markOutdatedWithMain,
  MAX_STATE_FAILURES,
  MIN_CLAIM_HOLD_MS,
  normalizePrId,
  OPEN_PR_MANIFEST_KEY,
  OPEN_PR_STATE_KEY,
  OPEN_PR_TTL_DAYS,
  openPrKey,
  prClaimKey,
  prFilesKey,
  prBriefAtOpenKey,
  prDiffstatKey,
  prLastDiffHashKey,
  prLastLlmRunAtKey,
  prStateKey,
  prStaleReminderKey,
  prOverlapClaimKey,
  prOverlapCommentKey,
  prTakeoverKey,
  pressScope,
  readAuditCache,
  readBriefAtOpen,
  readCutOffMarker,
  readForgetProposal,
  readGuideCache,
  readLastDiffHash,
  readLastLlmRun,
  readOpenPrIndex,
  readOpenPrIndexState,
  readPrDiffstat,
  readPrFiles,
  readPrState,
  readStaleReminder,
  removeOpenPr,
  savePrFiles,
  savePrDiffstat,
  savePrState,
  scheduledScope,
  spendForgetProposal,
  takeOverlapClaim,
  upsertOpenPr,
  writeAuditCache,
  writeBriefAtOpen,
  writeCutOffMarker,
  writeForgetAudit,
  writeForgetProposal,
  writeGuideCache,
  writeLastDiffHash,
  writeOpenPrIndexState,
  writeOverlapComment,
  writeStaleReminder,
  type ActionScope,
  type CacheParser,
  type EventScope,
  type ForgetProposalRecord,
  type PrState,
} from './kvsStore';
import { FORGET_ACTION_CONFIRM, FORGET_ACTION_PROPOSE } from '../core/forgetSurface';

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store is a map, and the counters say how often the module wrote, read
 * or deleted, so a test can prove that a read path writes nothing. The
 * stand-in keeps the contract of the real SDK: `WhereConditions.beginsWith`
 * hands over `{ condition, values }`, a missing key reads as `undefined`, the
 * cursor is an opaque token rather than a number, and a write with the "fail
 * if the key is there" policy fails when it is — unless the install ignores
 * the option, which the real platform may do.
 *
 * The hooks `onGet` and `onSet` are what another caller does in the window
 * between a read and a write: the stand-in calls them after the read and
 * after the write, so a test can put a claim of another run under the key
 * while the caller that is reading it is halfway through.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0, lists: 0 };
  const switches = {
    failTtl: false,
    failQuery: false,
    failGet: false,
    failDelete: false,
    ignoreFailIfExists: false,
    loseNextSetResponse: false,
    vanishOnGet: false,
    /** What the store does when it is written to, after the write. */
    onSet: null as ((key: string, value: unknown) => void) | null,
    /** What the store does when it is read, after the read. */
    onGet: null as ((key: string, value: unknown) => void) | null,
  };
  /** The keys the store refuses to write, one at a time. */
  const refusedWrites = new Set<string>();
  const setOptions = new Map<string, { ttl?: { value: number; unit: string }; keyPolicy?: string }>();
  /** The keys the store cannot be reached for, one at a time. */
  const unreadableKeys = new Set<string>();

  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      if (switches.failGet) {
        throw new Error('the store cannot be reached');
      }
      if (unreadableKeys.has(key)) {
        throw new Error('the store cannot be reached for this key');
      }
      if (switches.vanishOnGet) {
        store.delete(key);
        return undefined;
      }
      const value = store.get(key) as T | undefined;
      if (switches.onGet !== null) {
        switches.onGet(key, value);
      }
      return value;
    },
    async set<T>(
      key: string,
      value: T,
      options?: { ttl?: { value: number; unit: string }; keyPolicy?: string },
    ): Promise<void> {
      if (options?.ttl !== undefined && switches.failTtl) {
        throw new Error('this install refuses the expiry option');
      }
      if (refusedWrites.has(key)) {
        throw new Error('the store refuses the write');
      }
      if (
        options?.keyPolicy === 'FAIL_IF_EXISTS' &&
        store.has(key) &&
        !switches.ignoreFailIfExists
      ) {
        throw new Error('the key is already there');
      }
      counters.writes += 1;
      store.set(key, value);
      setOptions.set(key, options ?? {});
      if (switches.onSet !== null) {
        switches.onSet(key, value);
      }
      if (switches.loseNextSetResponse) {
        switches.loseNextSetResponse = false;
        throw new Error('the response was lost on the way back');
      }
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
        token: '',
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
          builder.token = cursor;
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
          const offset = builder.token === '' ? 0 : Number(builder.token.slice('page:'.length));
          const page = matching.slice(offset, offset + builder.size);
          const next = offset + builder.size;
          return next < matching.length
            ? { results: page, nextCursor: `page:${next}` }
            : { results: page };
        },
      };
      return builder;
    },
  };

  return { store, counters, switches, setOptions, unreadableKeys, refusedWrites, kvs };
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
  fake.unreadableKeys.clear();
  fake.refusedWrites.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  fake.counters.lists = 0;
  fake.switches.failTtl = false;
  fake.switches.failQuery = false;
  fake.switches.failGet = false;
  fake.switches.failDelete = false;
  fake.switches.ignoreFailIfExists = false;
  fake.switches.loseNextSetResponse = false;
  fake.switches.vanishOnGet = false;
  fake.switches.onSet = null;
  fake.switches.onGet = null;
});

describe('kvsStore — the brief at the open, the changed files and the last diff', () => {
  /** The brief a pull request carried when it was opened. */
  const brief = {
    digest: 'abcdef123456',
    criteria: ['The gate holds a merge'],
    compiledAt: '2026-12-01T09:00:00.000Z',
  };

  /** The files a pull request changed, with the churn of each. */
  const files = [
    { path: 'src/core/mergeGate.ts', status: 'modified' as const, linesAdded: 40, linesRemoved: 10 },
    { path: 'src/core/guards.ts', status: 'added' as const, linesAdded: 5, linesRemoved: 0 },
  ];

  it('keeps the brief of the open and reads it back', async () => {
    await writeBriefAtOpen(eventScope(EVENT), REPO, 7, brief);

    expect(await readBriefAtOpen(REPO, 7)).toEqual({ kind: 'found', brief });
  });

  it('keeps the brief of the open once, and never overwrites it', async () => {
    await writeBriefAtOpen(eventScope(EVENT), REPO, 7, brief);
    const writesAfterFirst = fake.counters.writes;

    await writeBriefAtOpen(eventScope(EVENT), REPO, 7, {
      ...brief,
      criteria: ['The gate holds a merge', 'The gate records the hold'],
    });

    // The snapshot is the brief as it read when the pull request was
    // opened: a later check does not get to say what it was.
    expect(fake.counters.writes).toBe(writesAfterFirst);
    const stored = await readBriefAtOpen(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.brief.criteria).toEqual(['The gate holds a merge']);
  });

  it('says that there is no brief at the open', async () => {
    expect(await readBriefAtOpen(REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('says so when the brief at the open cannot be read', async () => {
    fake.unreadableKeys.add(prBriefAtOpenKey(REPO, 7));

    const read = await readBriefAtOpen(REPO, 7);

    expect(read.kind).toBe('unavailable');
  });

  it('says so when the stored brief at the open is not the shape this module writes', async () => {
    fake.store.set(prBriefAtOpenKey(REPO, 7), { digest: 'abcdef123456' });

    const read = await readBriefAtOpen(REPO, 7);

    expect(read.kind).toBe('unreadable');
  });

  it('keeps the changed files with their churn and reads them back', async () => {
    await savePrDiffstat(eventScope(EVENT), REPO, 7, files);

    expect(await readPrDiffstat(REPO, 7)).toEqual({ kind: 'found', files });
  });

  it('does not write the same list of files twice', async () => {
    await savePrDiffstat(eventScope(EVENT), REPO, 7, files);
    const writesAfterFirst = fake.counters.writes;

    await savePrDiffstat(eventScope(EVENT), REPO, 7, files);

    expect(fake.counters.writes).toBe(writesAfterFirst);
  });

  it('says that there are no changed files', async () => {
    expect(await readPrDiffstat(REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('says so when the stored list of files is not the shape this module writes', async () => {
    fake.store.set(prDiffstatKey(REPO, 7), [{ path: 'src/a.ts' }]);

    const read = await readPrDiffstat(REPO, 7);

    expect(read.kind).toBe('unreadable');
  });

  it('keeps the hash of the last diff and reads it back', async () => {
    await writeLastDiffHash(eventScope(EVENT), REPO, 7, 'diff-hash-of-the-pull-request');

    expect(await readLastDiffHash(REPO, 7)).toBe('diff-hash-of-the-pull-request');
  });

  it('says that it knows no hash when the store holds none', async () => {
    expect(await readLastDiffHash(REPO, 7)).toBeNull();
  });

  it('says that it knows no hash when the store cannot be reached', async () => {
    fake.unreadableKeys.add(prLastDiffHashKey(REPO, 7));

    expect(await readLastDiffHash(REPO, 7)).toBeNull();
  });

  it('takes the three new keys away when the pull request goes', async () => {
    await writeBriefAtOpen(eventScope(EVENT), REPO, 7, brief);
    await savePrDiffstat(eventScope(EVENT), REPO, 7, files);
    await writeLastDiffHash(eventScope(EVENT), REPO, 7, 'diff-hash-of-the-pull-request');

    await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(await readBriefAtOpen(REPO, 7)).toEqual({ kind: 'missing' });
    expect(await readPrDiffstat(REPO, 7)).toEqual({ kind: 'missing' });
    expect(await readLastDiffHash(REPO, 7)).toBeNull();
  });
});

describe('kvsStore — keys', () => {
  it('unwraps the repository UUID once, at the boundary', () => {
    expect(prStateKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:state`);
    expect(prFilesKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:files`);
    expect(prLastLlmRunAtKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:lastLlmRunAt`);
    expect(prClaimKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:claim`);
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

  it('takes the audit and guide keys from the deterministic core', async () => {
    const { auditKey, guideKey } = await import('../core');

    expect(auditCacheKey('diff', 'ctx')).toBe(auditKey('diff', 'ctx'));
    expect(guideCacheKey('diff')).toBe(guideKey('diff'));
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

  it('cuts a finding that is too long and says that it did', async () => {
    const written = await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ failures: ['x'.repeat(MAX_FAILURE_BYTES + 500)] }),
    );

    expect(written.truncatedValues).toBe(1);
    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.state.failures[0]?.length).toBe(MAX_FAILURE_BYTES);
  });

  it('cuts an assignee hint that is too long and says that it did', async () => {
    const written = await savePrState(
      eventScope(EVENT),
      REPO,
      7,
      state({ assigneeHint: 'y'.repeat(MAX_ASSIGNEE_BYTES + 10) }),
    );

    expect(written.truncatedValues).toBe(1);
    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.state.assigneeHint?.length).toBe(MAX_ASSIGNEE_BYTES);
  });

  it('refuses a status this app does not know', async () => {
    await expect(
      savePrState(eventScope(EVENT), REPO, 7, state({ status: 'NEEDS_FIXES' as never })),
    ).rejects.toThrow(KvsStoreError);
    expect(fake.counters.writes).toBe(0);
  });

  it('refuses a finding that is not text', async () => {
    await expect(
      savePrState(eventScope(EVENT), REPO, 7, state({ failures: [7 as never] })),
    ).rejects.toThrow(KvsStoreError);
  });

  it('says so when the store refuses the value', async () => {
    const refusingSet = vi
      .spyOn(fake.kvs, 'set')
      .mockRejectedValue(new Error('the store refuses the value'));

    await expect(savePrState(eventScope(EVENT), REPO, 7, state())).rejects.toThrow(
      /refuses the value/,
    );

    refusingSet.mockRestore();
  });

  it('keeps the changed paths and replaces them whole', async () => {
    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts', 'src/b.ts']);
    const first = await readPrFiles(REPO, 7);
    expect(first).toEqual({ kind: 'found', files: ['src/a.ts', 'src/b.ts'] });

    await savePrFiles(eventScope(EVENT), REPO, 7, ['src/c.ts']);
    expect(await readPrFiles(REPO, 7)).toEqual({ kind: 'found', files: ['src/c.ts'] });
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
    const stored = await readPrFiles(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.files).toHaveLength(MAX_PR_FILES);
  });

  it('counts an entry that was not a path apart from a path the cap dropped', async () => {
    const written = await savePrFiles(eventScope(EVENT), REPO, 7, ['src/a.ts', 5 as never]);

    expect(written.rejectedPaths).toBe(1);
    expect(written.droppedPaths).toBe(0);
  });

  it('cuts a path that is too long and says that it did', async () => {
    const written = await savePrFiles(eventScope(EVENT), REPO, 7, [
      `${'z'.repeat(MAX_PATH_BYTES + 10)}.ts`,
    ]);

    expect(written.truncatedPaths).toBe(1);
    const stored = await readPrFiles(REPO, 7);
    expect(stored.kind).toBe('found');
    if (stored.kind !== 'found') return;
    expect(stored.files[0]?.length).toBe(MAX_PATH_BYTES);
  });

  it('reads nothing as nothing', async () => {
    expect(await readPrState(REPO, 7)).toEqual({ kind: 'missing' });
    expect(await readPrFiles(REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('says so when the state cannot be read', async () => {
    fake.store.set(prStateKey(REPO, 7), { status: 'NOT_A_STATE' });

    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('unreadable');
  });

  it('says so when the findings of a stored state are not a list', async () => {
    fake.store.set(prStateKey(REPO, 7), {
      status: 'NEEDS_FIX',
      commitSha: 'a',
      decidedAt: 'x',
      failures: 'boom',
    });

    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('unreadable');
  });

  it('says so when the changed paths cannot be read', async () => {
    fake.store.set(prFilesKey(REPO, 7), { nope: 1 });

    const stored = await readPrFiles(REPO, 7);
    expect(stored.kind).toBe('unreadable');
  });

  it('says so when the store cannot be reached', async () => {
    fake.switches.failGet = true;

    const stored = await readPrState(REPO, 7);
    expect(stored.kind).toBe('unavailable');
    if (stored.kind !== 'unavailable') return;
    expect(stored.reason).toContain('cannot be reached');
  });

  it('says so when the changed paths cannot be reached', async () => {
    fake.switches.failGet = true;

    expect((await readPrFiles(REPO, 7)).kind).toBe('unavailable');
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
      completeLlmRun(forgedEvent, REPO, 7, 'claim-token'),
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

  it('refuses an event scope for an event that is not about a pull request', () => {
    const repositoryEvent = {
      eventType: 'avi:bitbucket:updated:repository',
      repository: { uuid: REPO },
      pullrequest: { id: 7 },
    };

    expect(() => eventScope(repositoryEvent)).toThrow(KvsStoreError);
  });

  it('refuses an event scope for an event without a pull request', () => {
    const branchEvent = {
      eventType: 'avi:bitbucket:created:pullrequest',
      repository: { uuid: REPO },
    };

    expect(() => eventScope(branchEvent)).toThrow(KvsStoreError);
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

  it('refuses a press scope for a request that is not one', () => {
    // A press scope is the one a person pressing the button of the panel
    // gets. A request that is not a request at all, or a request whose
    // payload is not an object, names no pressed action — and a scope is
    // never handed out for one.
    expect(() => pressScope(null)).toThrow(KvsStoreError);
    expect(() => pressScope('the request')).toThrow(KvsStoreError);
    expect(() => pressScope({})).toThrow(KvsStoreError);
    expect(() => pressScope({ payload: 'the payload' })).toThrow(KvsStoreError);
    expect(() => pressScope({ payload: { panelAction: 42 } })).toThrow(KvsStoreError);
    // A payload that is an **array** is an object to `typeof` and not one
    // to the core's own reader: it names no pressed action, and a scope is
    // never handed out for one.
    expect(() => pressScope({ payload: [] })).toThrow(KvsStoreError);
    expect(() => pressScope({ payload: ['runCheck'] })).toThrow(KvsStoreError);
    expect(pressScope({ payload: { panelAction: 'runCheck' } }).kind).toBe('press');
  });

  it('refuses a press scope for an action that is not the panel’s own', () => {
    // The store keeps the closed set of the pressed actions as well as the
    // resolver does: a request that names another action is not a press of
    // this panel, and it is refused **here** — before a run has started.
    expect(() => pressScope({ payload: { panelAction: 'somethingElse' } })).toThrow(
      KvsStoreError,
    );
    expect(() => pressScope({ payload: { panelAction: 'run-check' } })).toThrow(KvsStoreError);
  });

  it('takes an action scope for a request that names the action', () => {
    expect(actionScope({ payload: { actionId: 'run-check' } }).kind).toBe('action');
    expect(actionScope({ payload: { actionToken: 'token' } }).kind).toBe('action');
    expect(actionScope({ payload: { actionVerb: 'GET' } }).kind).toBe('action');
  });

  it('says in plain words what a screen that cannot write may do', () => {
    let message = '';
    try {
      actionScope({ payload: {} });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toContain('can only read');
    expect(message).not.toContain('actionId');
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
    expect(claim.lastRunState).toBe('none');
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
    expect(claim.retryAfterMs).toBeGreaterThan(DEFAULT_LLM_COOLDOWN_MS);
  });

  it('lets a manual run past the cooldown', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    // The claim of the run before has gone cold: the person asking may take
    // it over, and the cooldown does not stand in the way.
    const claim = await claimLlmRun(actionScope(ACTION), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('bypassed');
  });

  it('does not let a press steal the claim of a run that is in flight', async () => {
    // A press that arrives while a run is asking the model is told that the
    // run is held: taking the claim would leave the run that holds it asking
    // without one, and two runs would ask the model at the same time.
    const inFlight = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
    });

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      bypass: true,
    });

    expect(press.allowed).toBe(false);
    expect(press.reason).toBe('held');
    expect(press.claimId).toBeNull();
    expect(press.retryAfterMs).toBeGreaterThan(0);
    // The claim of the run in flight is the one that is still there.
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, inFlight.claimId ?? '')).toBe(true);
    expect(fake.store.has(prClaimKey(REPO, 7))).toBe(false);
  });

  it('does not let a press take a claim it could not read', async () => {
    // A claim that cannot be read may be held by a run that is asking the
    // model right now, and the press may not take a claim it cannot see:
    // two runs asking the model at once spend two credits for one answer.
    const inFlight = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
    });
    fake.unreadableKeys.add(prClaimKey(REPO, 7));

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      bypass: true,
    });

    expect(press.allowed).toBe(false);
    expect(press.reason).toBe('unavailable');
    expect(press.claimId).toBeNull();

    fake.unreadableKeys.clear();
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, inFlight.claimId ?? '')).toBe(true);
  });

  it('takes over a value that is not a claim at all', async () => {
    // A value that is not a claim is not a claim: nothing is holding it, and
    // the press may take it over.
    fake.store.set(prClaimKey(REPO, 7), 'not a claim at all');

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      bypass: true,
    });

    expect(press.allowed).toBe(true);
    expect(press.reason).toBe('bypassed');
  });

  it('lets only one of two presses take over a cold claim', async () => {
    // The takeover of a cold claim is an overwrite, and an overwrite cannot
    // be atomic: the takeover has a key of its own, taken with the policy
    // that fails when the key is there, so that two presses that read the
    // same cold claim do not both take it over. The loser is told that the
    // run is held — not that the store could not be read.
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });
    const cold = 1_000 + DEFAULT_LLM_COOLDOWN_MS;
    const stored = fake.store.get(prClaimKey(REPO, 7)) as { id: string };
    const takeoverKey = prTakeoverKey(REPO, 7, stored.id);

    const [first, second] = await Promise.all([
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: cold,
        bypass: true,
      }),
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: cold,
        bypass: true,
      }),
    ]);

    const winners = [first, second].filter((claim) => claim.allowed);
    const losers = [first, second].filter((claim) => !claim.allowed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.reason).toBe('held');
    expect(losers[0]?.claimId).toBeNull();
    // The takeover was arbitrated: the key of the takeover is there, and the
    // winner of the race is the one that holds it.
    const takeover = fake.store.get(takeoverKey) as { id: string } | undefined;
    expect(takeover?.id).toBe(winners[0]?.claimId);
  });

  it('takes over a takeover that has gone cold', async () => {
    // A press that fell over leaves its takeover behind: the key that
    // arbitrates the takeover is cold, and the next press may take it over.
    // A run that died must not lock the pull request out of the model.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.store.set(prTakeoverKey(REPO, 7, 'cold-claim'), {
      id: 'the-press-that-died',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(press.allowed).toBe(true);
    expect(press.reason).toBe('bypassed');
  });

  it('lets only one of two presses take over a cold takeover', async () => {
    // The takeover of a cold takeover is arbitrated under a key of its own,
    // and it is one atomic step: two presses that read the same cold
    // takeover do not both take it over. The loser is told that the run is
    // held — the takeover is never a delete and a write.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.store.set(prTakeoverKey(REPO, 7, 'cold-claim'), {
      id: 'the-press-that-died',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });

    const [first, second] = await Promise.all([
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
        bypass: true,
      }),
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
        bypass: true,
      }),
    ]);

    const winners = [first, second].filter((claim) => claim.allowed);
    const losers = [first, second].filter((claim) => !claim.allowed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.reason).toBe('held');
    expect(losers[0]?.claimId).toBeNull();
    // The key of the takeover of the takeover is there, and the winner of
    // the race is the one that holds it.
    const takeover = fake.store.get(prTakeoverKey(REPO, 7, 'the-press-that-died')) as
      | { id: string }
      | undefined;
    expect(takeover?.id).toBe(winners[0]?.claimId);
  });

  it('takes over a cold claim whose chain of takeovers is too deep', async () => {
    // Every takeover that has gone cold is arbitrated under a key of its
    // own, and the chain is bounded: a chain that is too deep starts again
    // under a key of its own, so the takeovers that went cold are never a
    // lock-out for good — the press takes the claim over.
    const cold = 1_000 + DEFAULT_LLM_COOLDOWN_MS;
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'c0',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    for (let depth = 0; depth < 5; depth += 1) {
      fake.store.set(prTakeoverKey(REPO, 7, `c${depth}`), {
        id: `c${depth + 1}`,
        at: 1_000,
        diffHash: null,
        contextDigest: null,
      });
    }

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: cold,
      bypass: true,
    });

    expect(press.allowed).toBe(true);
    expect(press.reason).toBe('bypassed');
    expect(press.claimId).not.toBeNull();
  });

  it('lets only one of two runs take over a cold claim', async () => {
    // The trigger path takes a cold claim over as well, and the takeover is
    // arbitrated there too: two runs that read the same cold claim do not
    // both take it over, and the loser is told that the run is held.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });

    const [first, second] = await Promise.all([
      claimLlmRun(eventScope(EVENT), {
        repoUuid: REPO,
        prId: 7,
        now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      }),
      claimLlmRun(eventScope(EVENT), {
        repoUuid: REPO,
        prId: 7,
        now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      }),
    ]);

    const winners = [first, second].filter((claim) => claim.allowed);
    const losers = [first, second].filter((claim) => !claim.allowed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.reason).toBe('held');
    expect(losers[0]?.claimId).toBeNull();
  });

  it('does not let a run take the claim a press took in the same instant', async () => {
    // The read and the write are not one step: a run may read an absent
    // claim, and a press may take it before the run writes. The write of the
    // run fails when the key is there, and the run steps aside — the claim of
    // the press is never run over.
    fake.switches.onGet = (key) => {
      if (key !== prClaimKey(REPO, 7)) {
        return;
      }
      fake.switches.onGet = null;
      fake.store.set(prClaimKey(REPO, 7), {
        id: 'the-press',
        at: 2_000,
        diffHash: null,
        contextDigest: null,
      });
    };

    const run = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
    });

    expect(run.allowed).toBe(false);
    expect(run.reason).toBe('held');
    expect(run.claimId).toBeNull();
    // The claim of the press is the one that is still there.
    const claim = fake.store.get(prClaimKey(REPO, 7)) as { id: string };
    expect(claim.id).toBe('the-press');
  });

  it('does not let a run take over a cold claim when a press holds a warm one', async () => {
    // The run takes a cold claim over, and a press takes the claim of its
    // own in the meantime: the run reads the claim again, finds a claim of
    // another run that is warm, and steps aside. The takeover it took is
    // released, and the claim of the press is not run over.
    const now = 1_000 + DEFAULT_LLM_COOLDOWN_MS;
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.switches.onSet = (key) => {
      if (!key.startsWith(`pr:${BARE_REPO}:7:takeover:`)) {
        return;
      }
      fake.switches.onSet = null;
      fake.store.set(prClaimKey(REPO, 7), {
        id: 'the-press',
        at: now,
        diffHash: null,
        contextDigest: null,
      });
    };

    const run = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now,
    });

    expect(run.allowed).toBe(false);
    expect(run.reason).toBe('held');
    expect(run.claimId).toBeNull();
    // The claim of the press is the one that is still there.
    const claim = fake.store.get(prClaimKey(REPO, 7)) as { id: string };
    expect(claim.id).toBe('the-press');
    // And the takeover the run took is released: it is not taking the cold
    // claim over any more.
    expect(fake.store.has(prTakeoverKey(REPO, 7, 'cold-claim'))).toBe(false);
  });

  it('takes over a takeover of a value that is not a claim', async () => {
    // The value that is under the claim key is not a claim, and nobody holds
    // it. Its takeover has a key of its own, and that key goes cold when the
    // press that took it fell over: the next press may take it over rather
    // than be locked out of the model for good.
    fake.store.set(prClaimKey(REPO, 7), 'not a claim at all');
    fake.store.set(prTakeoverKey(REPO, 7, 'not-a-claim'), {
      id: 'the-press-that-died',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(press.allowed).toBe(true);
    expect(press.reason).toBe('bypassed');
  });

  it('releases the takeover when the claim could not be written', async () => {
    // The press won the takeover and the store refused the claim: the
    // takeover says that a press is taking the cold claim over right now,
    // and this press is not taking it over any more. The takeover is
    // released, so that the next press is not told that a run just ran.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.refusedWrites.add(prClaimKey(REPO, 7));

    const failed = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(failed.allowed).toBe(false);
    expect(failed.reason).toBe('unavailable');
    expect(fake.store.has(prTakeoverKey(REPO, 7, 'cold-claim'))).toBe(false);

    fake.refusedWrites.delete(prClaimKey(REPO, 7));

    const next = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS + 1_000,
      bypass: true,
    });

    expect(next.allowed).toBe(true);
    expect(next.reason).toBe('bypassed');
  });

  it('says that the store could not be read when the claim cannot be read back', async () => {
    // The claim was written and the read back did not answer: the run does
    // not know that it holds a claim, and it says that the store could not
    // be read rather than asking the model as if it did.
    fake.switches.vanishOnGet = true;

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      bypass: true,
    });

    expect(press.allowed).toBe(false);
    expect(press.reason).toBe('unavailable');
    expect(press.claimId).toBeNull();
  });

  it('keeps the takeover it could not release, and the takeover goes cold by itself', async () => {
    // The takeover could not be released: the store refuses the delete. The
    // takeover stays, and it goes cold by itself — the pull request is locked
    // out of the model for one hold and no longer.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.refusedWrites.add(prClaimKey(REPO, 7));
    fake.switches.failDelete = true;

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(press.allowed).toBe(false);
    expect(press.reason).toBe('unavailable');
    expect(fake.store.has(prTakeoverKey(REPO, 7, 'cold-claim'))).toBe(true);

    // And the takeover that is left behind goes cold: a press that comes
    // after the hold takes the claim over.
    fake.switches.failDelete = false;
    fake.refusedWrites.delete(prClaimKey(REPO, 7));

    const next = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(next.allowed).toBe(true);
    expect(next.reason).toBe('bypassed');
  });

  it('does not let a press take a takeover it could not read', async () => {
    // The takeover could not be read: this press does not know whether
    // another press is taking the cold claim over right now, and it may not
    // take it over when it cannot see that.
    fake.store.set(prClaimKey(REPO, 7), {
      id: 'cold-claim',
      at: 1_000,
      diffHash: null,
      contextDigest: null,
    });
    fake.unreadableKeys.add(prTakeoverKey(REPO, 7, 'cold-claim'));

    const press = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      bypass: true,
    });

    expect(press.allowed).toBe(false);
    expect(press.reason).toBe('unavailable');
    expect(press.claimId).toBeNull();
  });

  it('lets only one of two presses at the same instant win', async () => {
    // The read and the write are not one step, so two presses may both read
    // an absent key: the write that fails when the key is there is what makes
    // one of them the winner, and the other is told that the run is held.
    const [first, second] = await Promise.all([
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: 2_000,
        bypass: true,
      }),
      claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
        repoUuid: REPO,
        prId: 7,
        now: 2_000,
        bypass: true,
      }),
    ]);

    const claims = [first, second];
    const winners = claims.filter((claim) => claim.allowed);
    const losers = claims.filter((claim) => !claim.allowed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.reason).toBe('held');
    expect(losers[0]?.claimId).toBeNull();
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

  it('remembers when the model last ran', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    const last = await readLastLlmRun(REPO, 7);
    expect(last.kind).toBe('found');
    if (last.kind !== 'found') return;
    expect(last.run.at).toBe(1_000);
  });

  it('says so when the last-run record cannot be read', async () => {
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { id: 'x', at: 'yesterday' });

    const last = await readLastLlmRun(REPO, 7);
    expect(last.kind).toBe('unreadable');
  });

  it('says that the last run could not be read when it claims a run', async () => {
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { id: 'x', at: 'yesterday' });

    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(claim.lastRunState).toBe('unreadable');
    // The record cannot be read, so this app does not know when the model
    // last ran, and it does not spend a credit as if it knew.
    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('unavailable');
    expect(claim.retryAfterMs).toBe(DEFAULT_LLM_COOLDOWN_MS);
  });

  it('ignores a last-run record it could not read when a person asks', async () => {
    // The press ignores the whole clock of the last run — the cooldown and
    // the record alike — because the person asking is waiting for a fresh
    // answer. The credit is not spent blindly: the cache of the audit is
    // asked before the model, so a press of an unchanged diff is still free.
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { id: 'x', at: 'yesterday' });

    const claim = await claimLlmRun(pressScope({ payload: { panelAction: 'runCheck' } }), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      bypass: true,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('bypassed');
    // The record is reported as unreadable — the app did not read it — and
    // it is replaced by one that can be read, so that the next run is judged
    // by the clock and not by a record nobody can read.
    expect(claim.lastRunState).toBe('unreadable');
    const last = await readLastLlmRun(REPO, 7);
    expect(last.kind).toBe('found');
  });

  it('holds the run back after a last-run record it could not read', async () => {
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { id: 'x', at: 'yesterday' });

    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    // The record was replaced by one that can be read, so the next run is
    // judged by the clock and not by a record nobody can read.
    const last = await readLastLlmRun(REPO, 7);
    expect(last.kind).toBe('found');
    const again = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS / 2,
    });
    expect(again.allowed).toBe(false);
    expect(again.reason).toBe('held');
  });

  it('keeps the cooldown of a last-run record from before the claims carried an id', async () => {
    // A record written before the claims carried an id is still a record: it
    // says when the model last ran, and the run is held back until the
    // cooldown has run out.
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { at: 1_000, diffHash: null, contextDigest: null });

    const last = await readLastLlmRun(REPO, 7);
    expect(last.kind).toBe('found');
    if (last.kind !== 'found') return;
    expect(last.run.at).toBe(1_000);

    const held = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS / 2,
    });
    expect(held.allowed).toBe(false);
    expect(held.reason).toBe('held');
  });

  it('lets the model run after the cooldown of a last-run record without an id', async () => {
    fake.store.set(prLastLlmRunAtKey(REPO, 7), { at: 1_000, diffHash: null, contextDigest: null });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
    });

    expect(claim.allowed).toBe(true);
  });

  it('says so when the store cannot be reached', async () => {
    fake.switches.failGet = true;

    const claim = await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('unavailable');
  });

  it('refuses to answer the same diff and the same context twice', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeAuditCache(eventScope(EVENT), 'diff-1', 'ctx-1', { verdict: 'hold' }, 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('already-audited');
    expect(claim.retryAfterMs).toBe(0);
  });

  it('does not call a run already audited when the cached answer cannot be read', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeAuditCache(eventScope(EVENT), 'diff-1', 'ctx-1', { verdict: 'hold' }, 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
      // The answer the cache holds cannot be read as an answer.
      parseCachedAnswer: () => ({ ok: false, reason: 'not an answer' }),
    });

    // The envelope is there, but the answer is not: the model is asked again
    // rather than told that there is nothing to learn.
    expect(claim.allowed).toBe(true);
  });

  it('calls a run already audited when the cached answer can be read', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeAuditCache(eventScope(EVENT), 'diff-1', 'ctx-1', { verdict: 'hold' }, 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
      parseCachedAnswer: (value: unknown) =>
        typeof value === 'object' && value !== null
          ? { ok: true, value }
          : { ok: false, reason: 'not an answer' },
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('already-audited');
  });

  it('does not take a cut-off marker for an answer, and locks nobody out', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeCutOffMarker(eventScope(EVENT), 'diff-1', 'ctx-1', 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('answers again when the answer it had is not in the cache', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('does not read a lost answer as an answer', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    fake.store.set(auditCacheKey('diff-1', 'ctx-1'), { verdict: 'hold' });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
  });

  it('answers a changed context for the same diff', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeAuditCache(eventScope(EVENT), 'diff-1', 'ctx-1', { verdict: 'hold' }, 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-1',
      contextDigest: 'ctx-2',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('answers a new diff for the same context', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });
    await writeAuditCache(eventScope(EVENT), 'diff-1', 'ctx-1', { verdict: 'hold' }, 1_000);

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + DEFAULT_LLM_COOLDOWN_MS,
      diffHash: 'diff-2',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('holds a new diff back while the cooldown lasts, and says what it covered', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      diffHash: 'diff-1',
      contextDigest: 'ctx-1',
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 2_000,
      diffHash: 'diff-2',
      contextDigest: 'ctx-1',
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('held');
    expect(claim.lastRunDiffHash).toBe('diff-1');
    expect(claim.lastRunContextDigest).toBe('ctx-1');
  });

  it('lets only one of two claims at the same instant win', async () => {
    const first = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });
    const second = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe('held');
    expect(second.retryAfterMs).toBe(MIN_CLAIM_HOLD_MS);
  });

  it('takes the claim with the policy that fails when the key is there', async () => {
    await claimLlmRun(eventScope(EVENT), { repoUuid: REPO, prId: 7, now: 1_000 });

    expect(fake.setOptions.get(prClaimKey(REPO, 7))?.keyPolicy).toBe('FAIL_IF_EXISTS');
  });

  it('holds a claim that is still warm', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + MIN_CLAIM_HOLD_MS - 1,
      cooldownMs: 0,
    });

    expect(claim.allowed).toBe(false);
    expect(claim.reason).toBe('held');
  });

  it('takes over a claim that has gone cold', async () => {
    await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + MIN_CLAIM_HOLD_MS + 1,
      cooldownMs: 0,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('knows its own claim when the answer of the write was lost', async () => {
    fake.switches.loseNextSetResponse = true;

    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    expect(claim.allowed).toBe(true);
    expect(claim.reason).toBe('claimed');
  });

  it('holds a second claim even when the platform ignores the policy', async () => {
    // A platform that does not know the "fail if the key is there" policy
    // overwrites the claim. The claim is read before it is written, so a
    // second run that finds a warm claim is held rather than taking it away
    // from the run that is asking the model right now.
    fake.switches.ignoreFailIfExists = true;

    const first = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });
    const second = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe('held');
  });

  it('releases the claim when the run is over', async () => {
    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });

    expect(claim.claimId).not.toBeNull();
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, claim.claimId ?? '')).toBe(true);
    expect(fake.store.has(prClaimKey(REPO, 7))).toBe(false);
  });

  it('does not release a claim that belongs to another run', async () => {
    // The claim was taken over by another run while this one was asking the
    // model: releasing it would let a third run start while the run that
    // holds it is still going.
    const claim = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000,
      cooldownMs: 0,
    });
    const other = await claimLlmRun(eventScope(EVENT), {
      repoUuid: REPO,
      prId: 7,
      now: 1_000 + MIN_CLAIM_HOLD_MS,
      cooldownMs: 0,
      bypass: true,
    });

    expect(other.claimId).not.toBe(claim.claimId);
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, claim.claimId ?? '')).toBe(false);
    expect(fake.store.has(prClaimKey(REPO, 7))).toBe(true);
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, other.claimId ?? '')).toBe(true);
    expect(fake.store.has(prClaimKey(REPO, 7))).toBe(false);
  });

  it('says there was no claim to release', async () => {
    expect(await completeLlmRun(eventScope(EVENT), REPO, 7, 'claim-token')).toBe(false);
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

  it('says a cached value that lost its envelope is invalid, not missing', async () => {
    fake.store.set(auditCacheKey('diff', 'ctx'), { value: { verdict: 'hold' } });

    expect((await readAuditCache('diff', 'ctx', verdictParser)).kind).toBe('invalid');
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

describe('kvsStore — the cut-off marker', () => {
  it('is kept under a key of its own, not under the key of the answer', async () => {
    await writeCutOffMarker(eventScope(EVENT), 'diff', 'ctx');

    expect(fake.store.has(cutOffMarkerKey('diff', 'ctx'))).toBe(true);
    expect(fake.store.has(auditCacheKey('diff', 'ctx'))).toBe(false);
  });

  it('is fresh for an hour and stale after that', async () => {
    await writeCutOffMarker(eventScope(EVENT), 'diff', 'ctx', 1_000);

    expect(await readCutOffMarker('diff', 'ctx', 1_000)).toEqual({ kind: 'fresh' });
    expect(await readCutOffMarker('diff', 'ctx', 1_000 + CUT_OFF_MARKER_TTL_MS - 1)).toEqual({
      kind: 'fresh',
    });
    expect(await readCutOffMarker('diff', 'ctx', 1_000 + CUT_OFF_MARKER_TTL_MS)).toEqual({
      kind: 'stale',
    });
  });

  it('is absent when there is none, and unreadable when the store cannot be reached', async () => {
    expect(await readCutOffMarker('diff', 'ctx')).toEqual({ kind: 'absent' });

    fake.switches.failGet = true;
    expect(await readCutOffMarker('diff', 'ctx')).toEqual({ kind: 'unreadable' });
  });

  it('is unreadable when what the store holds is not a marker', async () => {
    fake.store.set(cutOffMarkerKey('diff', 'ctx'), { value: { cutOff: true } });

    expect(await readCutOffMarker('diff', 'ctx')).toEqual({ kind: 'unreadable' });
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
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.switches.failGet = true;

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('is still complete when an entry went away while the index was read', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.switches.vanishOnGet = true;

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(true);
    expect(index.entries).toEqual([]);
  });

  it('says the index is not complete when an entry is not the shape it writes', async () => {
    fake.store.set(openPrKey(REPO, 7), { repoUuid: BARE_REPO, prId: 'seven' });

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('says the index is not complete when an entry names another pull request', async () => {
    fake.store.set(openPrKey(REPO, 7), {
      repoUuid: BARE_REPO,
      prId: 8,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('says the index is not complete when an entry is for a pull request number of zero', async () => {
    fake.store.set('openpr:0', { repoUuid: BARE_REPO, prId: 0, updatedAt: 'x' });

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
  });
});

describe('kvsStore — the list of the keys of the index', () => {
  it('reads the index when the platform cannot list the keys', async () => {
    fake.switches.failQuery = true;
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(true);
    expect(index.entries).toHaveLength(1);
    expect(index.entries[0]).toMatchObject({ repoUuid: BARE_REPO, prId: 7 });
  });

  it('keeps the list of the keys of the index', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(fake.store.get(OPEN_PR_MANIFEST_KEY)).toEqual({ keys: [openPrKey(REPO, 7)] });
  });

  it('drops the key of a pull request that is no longer open', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await removeOpenPr(eventScope(EVENT), REPO, 7);

    expect(fake.store.get(OPEN_PR_MANIFEST_KEY)).toEqual({ keys: [] });
  });

  it('asks the platform to expire the list of the keys with the index', async () => {
    // The list lives as long as the entries it names: a list that outlives
    // them goes on naming pull requests that are no longer open.
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(fake.setOptions.get(OPEN_PR_MANIFEST_KEY)?.ttl).toEqual({
      value: OPEN_PR_TTL_DAYS,
      unit: 'DAYS',
    });
  });

  it('writes no list when the list cannot be read', async () => {
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    await expect(upsertOpenPr(eventScope(EVENT), REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);

    expect(fake.setOptions.has(OPEN_PR_MANIFEST_KEY)).toBe(false);
  });

  it('says the index is not complete when the list is not there', async () => {
    fake.switches.failQuery = true;

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('says the index is not complete when the list cannot be read', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.switches.failQuery = true;
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    const index = await readOpenPrIndex();

    expect(index.complete).toBe(false);
    expect(index.entries).toEqual([]);
  });

  it('writes the list again when another event took the key of this one', async () => {
    // Two events in the same instant: the second one writes the list it
    // read, and the key of the first one is not in it. The list is read back
    // after the write, and a key that is not there is written again.
    let taken = false;
    fake.switches.onSet = (key) => {
      if (key === OPEN_PR_MANIFEST_KEY && !taken) {
        taken = true;
        fake.store.set(OPEN_PR_MANIFEST_KEY, { keys: ['openpr:another:1'] });
      }
    };

    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(fake.store.get(OPEN_PR_MANIFEST_KEY)).toEqual({
      keys: ['openpr:another:1', openPrKey(REPO, 7)],
    });
  });

  it('refuses to write the list when the store refuses the write', async () => {
    fake.refusedWrites.add(OPEN_PR_MANIFEST_KEY);

    await expect(upsertOpenPr(eventScope(EVENT), REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
  });

  it('refuses to write the list when the list cannot be read', async () => {
    // The refusal says why: the list could not be read. A write that went
    // through on an unreadable list would leave a list that holds one key
    // where it held many.
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    await expect(upsertOpenPr(eventScope(EVENT), REPO, 7)).rejects.toThrowError(
      /the list of the open pull requests could not be read/,
    );
    await expect(upsertOpenPr(eventScope(EVENT), REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);
  });

  it('writes no entry when the list cannot be read', async () => {
    // The list is written first, and the entry goes with it: an entry that
    // is not in the list is an entry nobody can see on an install where the
    // platform cannot list the keys.
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    await expect(upsertOpenPr(eventScope(EVENT), REPO, 7)).rejects.toBeInstanceOf(KvsStoreError);

    expect(fake.store.get(openPrKey(REPO, 7))).toBeUndefined();
  });

  it('keeps the keys the list holds when the list cannot be read', async () => {
    // A list that cannot be read is a list that cannot be written. The new
    // key is not written, and the list keeps the keys it holds: building a
    // new list on an unreadable one would drop every other open pull
    // request from the index.
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    await upsertOpenPr(eventScope(EVENT), REPO, 8, 1_700_000_000_000);
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    await expect(upsertOpenPr(eventScope(EVENT), REPO, 9)).rejects.toBeInstanceOf(KvsStoreError);

    fake.unreadableKeys.clear();
    expect(fake.store.get(OPEN_PR_MANIFEST_KEY)).toEqual({
      keys: [openPrKey(REPO, 7), openPrKey(REPO, 8)],
    });
  });

  it('names the pull request as a survivor when the list cannot be read', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.unreadableKeys.add(OPEN_PR_MANIFEST_KEY);

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys).toContain(openPrKey(REPO, 7));
    expect(result.survivors).toContain(openPrKey(REPO, 7));
  });
});

describe('kvsStore — the state of the list of the open pull requests', () => {
  it('writes what the Watch module knows about the list', async () => {
    await writeOpenPrIndexState(
      scheduledScope(),
      false,
      'the list of the open pull requests could not be read whole',
      1_700_000_000_000,
    );

    expect(await readOpenPrIndexState()).toEqual({
      at: new Date(1_700_000_000_000).toISOString(),
      complete: false,
      reason: 'the list of the open pull requests could not be read whole',
    });
  });

  it('asks the platform to expire the state of the list with the index', async () => {
    // The state describes the list, so it lives as long as the list does.
    await writeOpenPrIndexState(scheduledScope(), true, null, 1_700_000_000_000);

    expect(fake.setOptions.get(OPEN_PR_STATE_KEY)?.ttl).toEqual({
      value: OPEN_PR_TTL_DAYS,
      unit: 'DAYS',
    });
  });

  it('says nothing when there is no state', async () => {
    expect(await readOpenPrIndexState()).toBeNull();
  });

  it('says nothing when the state cannot be read', async () => {
    fake.unreadableKeys.add(OPEN_PR_STATE_KEY);

    expect(await readOpenPrIndexState()).toBeNull();
  });

  it('refuses a state written by a person asking', async () => {
    await expect(
      writeOpenPrIndexState(
        pressScope({ payload: { panelAction: 'runCheck' } }) as never,
        true,
        null,
      ),
    ).rejects.toBeInstanceOf(KvsStoreError);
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
        `pr:${BARE_REPO}:7:claim`,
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
    expect(fake.store.get(OPEN_PR_MANIFEST_KEY)).toEqual({ keys: [] });
  });

  it('names the pull request as a survivor when the list of the index could not be written', async () => {
    await upsertOpenPr(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.refusedWrites.add(OPEN_PR_MANIFEST_KEY);

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.deletedKeys).toContain(openPrKey(REPO, 7));
    expect(result.survivors).toContain(openPrKey(REPO, 7));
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

  it('counts every listing pass it took', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.attempts).toBe(fake.counters.lists);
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

  it('deletes the reminder and the overlap keys when the install has no query API', async () => {
    // The fallback names the keys the module writes, so the keys the
    // Watch module writes are cleaned too: the reminder of a stale pull
    // request, the comment the radar posted and the claim the radar holds.
    // Without the query API they are cleaned by name, and a name that is
    // missing from the list is a key that survives the merge.
    await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_000_000);
    await writeOverlapComment(REPO, 7, { commentId: 11, body: 'the same files' });
    await takeOverlapClaim(eventScope(EVENT), REPO, 7, 1_700_000_000_000);
    fake.switches.failQuery = true;

    const result = await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(result.listingComplete).toBe(false);
    expect(result.deletedKeys.sort()).toEqual(
      [prStaleReminderKey(REPO, 7), prOverlapCommentKey(REPO, 7), prOverlapClaimKey(REPO, 7)].sort(),
    );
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
    await readLastLlmRun(REPO, 7);

    expect(fake.counters.writes).toBe(writesAfterSetup);
  });
});

describe('kvsStore — the reminder of a stale pull request', () => {
  it('keys the reminder under the pull request itself', () => {
    expect(prStaleReminderKey(REPO, 7)).toBe(`pr:${BARE_REPO}:7:staleReminder`);
  });

  it('reads nothing as nothing', async () => {
    expect(await readStaleReminder(REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('claims the reminder once and refuses the second claim', async () => {
    const first = await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_000_000);
    const second = await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_100_000);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(await readStaleReminder(REPO, 7)).toEqual({
      kind: 'found',
      remindedAt: '2023-11-14T22:13:20.000Z',
    });
  });

  it('does not claim a reminder twice when the install ignores the policy', async () => {
    fake.switches.ignoreFailIfExists = true;

    const first = await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_000_000);
    const second = await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_100_000);

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('refuses a scope that was not handed out for the sweep', async () => {
    await expect(
      writeStaleReminder({ kind: 'scheduled' } as never, REPO, 7),
    ).rejects.toThrow(KvsStoreError);
    await expect(
      writeStaleReminder(eventScope(EVENT) as never, REPO, 7),
    ).rejects.toThrow(KvsStoreError);
  });

  it('keeps the writes of a pull request away from the sweep', async () => {
    await expect(savePrState(scheduledScope() as never, REPO, 7, state())).rejects.toThrow(
      KvsStoreError,
    );
    await expect(savePrFiles(scheduledScope() as never, REPO, 7, ['src/a.ts'])).rejects.toThrow(
      KvsStoreError,
    );
  });

  it('says so when the store cannot be reached', async () => {
    fake.unreadableKeys.add(prStaleReminderKey(REPO, 7));

    expect((await readStaleReminder(REPO, 7)).kind).toBe('unavailable');
  });

  it('says so when the stored reminder is not the shape it writes', async () => {
    fake.store.set(prStaleReminderKey(REPO, 7), 42);

    expect((await readStaleReminder(REPO, 7)).kind).toBe('unreadable');
  });

  it('dies with the pull request it belongs to', async () => {
    await writeStaleReminder(scheduledScope(), REPO, 7, 1_700_000_000_000);

    await cleanupPullRequest(eventScope(EVENT), REPO, 7);

    expect(await readStaleReminder(REPO, 7)).toEqual({ kind: 'missing' });
  });
});

describe('kvsStore — moving a pull request behind main', () => {
  it('keeps what the state said and moves only the status', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state());

    const result = await markOutdatedWithMain(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(result).toEqual({ kind: 'written' });
    expect(await readPrState(REPO, 7)).toEqual({
      kind: 'found',
      state: state({
        status: 'OUTDATED_WITH_MAIN',
        decidedAt: '2023-11-14T22:13:20.000Z',
      }),
    });
  });

  it('writes nothing when the pull request is already behind main', async () => {
    await savePrState(eventScope(EVENT), REPO, 7, state({ status: 'OUTDATED_WITH_MAIN' }));

    const result = await markOutdatedWithMain(eventScope(EVENT), REPO, 7, 1_700_000_000_000);

    expect(result).toEqual({ kind: 'unchanged' });
  });

  it('says so when the pull request was never checked', async () => {
    expect(await markOutdatedWithMain(eventScope(EVENT), REPO, 7)).toEqual({ kind: 'missing' });
  });

  it('says so when the state cannot be read', async () => {
    fake.unreadableKeys.add(prStateKey(REPO, 7));

    expect((await markOutdatedWithMain(eventScope(EVENT), REPO, 7)).kind).toBe('unreadable');
  });

  it('refuses a scope that was not handed out', async () => {
    await expect(markOutdatedWithMain({ kind: 'event' } as never, REPO, 7)).rejects.toThrow(
      KvsStoreError,
    );
  });
});

describe('kvsStore — the audit of a forgetting', () => {
  /** The press of the confirmation of the forget surface: the one that removes. */
  const CONFIRM = { payload: { forgetAction: FORGET_ACTION_CONFIRM } };

  /** One line of the audit, as the resolver writes it for a repository. */
  const LINE = {
    scope: 'repository' as const,
    repositoryUuid: BARE_REPO,
    requestedBy: 'acct-1',
    askedAt: '2026-12-12T00:00:00.000Z',
  };

  it('hands out a press scope for the confirmation alone, and for no other request', () => {
    // A proposal writes nothing and a render asks for nothing, so neither is
    // given the permission to write: the line of the audit is written by the
    // person who confirmed, and by no other path.
    expect(forgetPressScope(CONFIRM).kind).toBe('press');
    expect(() => forgetPressScope(null)).toThrow(KvsStoreError);
    expect(() => forgetPressScope({})).toThrow(KvsStoreError);
    expect(() => forgetPressScope({ payload: 'the payload' })).toThrow(KvsStoreError);
    expect(() => forgetPressScope({ payload: [] })).toThrow(KvsStoreError);
    expect(() => forgetPressScope({ payload: {} })).toThrow(KvsStoreError);
    expect(() =>
      forgetPressScope({ payload: { forgetAction: FORGET_ACTION_PROPOSE } }),
    ).toThrow(KvsStoreError);
    expect(() =>
      forgetPressScope({ payload: { forgetAction: 'somethingElse' } }),
    ).toThrow(KvsStoreError);
  });

  it('refuses to write the line for a scope that was not handed out', async () => {
    // The gate the audit stands on: a render path holds no scope, and one it
    // makes up on its own — even one that says `press` — is refused by the
    // store, and nothing is written.
    await expect(writeForgetAudit({ kind: 'press' } as never, LINE)).rejects.toThrow(
      KvsStoreError,
    );
    await expect(writeForgetAudit(undefined as never, LINE)).rejects.toThrow(KvsStoreError);
    expect(fake.counters.writes).toBe(0);
  });

  it('writes the line under its own prefix, kept for a year', async () => {
    // The rows a forgetting removes are the trail, so the line lives in the
    // key store instead, and it outlives the trail by as long as it is kept.
    await writeForgetAudit(forgetPressScope(CONFIRM), LINE);

    expect(fake.counters.writes).toBe(1);
    const keys = [...fake.store.keys()];
    expect(keys).toHaveLength(1);
    const key = keys[0] ?? '';
    expect(key.startsWith(`${FORGET_AUDIT_KEY_PREFIX}repository:`)).toBe(true);
    // The colon and the dot of the moment are written as dashes, so the
    // moment is one piece of the key and not three.
    expect(key).toContain('2026-12-12T00-00-00-000Z');
    expect(fake.store.get(key)).toEqual(LINE);
    expect(fake.setOptions.get(key)?.ttl).toEqual({
      value: FORGET_AUDIT_TTL_DAYS,
      unit: 'DAYS',
    });
    expect(FORGET_AUDIT_TTL_DAYS).toBe(365);
    expect(forgetAuditKey('installation', LINE.askedAt, 'token-1')).toBe(
      'forget:audit:installation:2026-12-12T00-00-00-000Z:token-1',
    );
  });

  it('refuses to write the line when the platform will not keep it for its year', async () => {
    // A line that would never expire is not the line the app promises: it
    // would outlive the year the docs and the person both expect. The line
    // is not left behind, and the caller is told that the expiry was
    // refused — so the forgetting can be stopped before anything is removed.
    fake.switches.failTtl = true;

    await expect(writeForgetAudit(forgetPressScope(CONFIRM), LINE)).rejects.toThrow(KvsStoreError);

    const error = await writeForgetAudit(forgetPressScope(CONFIRM), LINE).catch(
      (thrown: unknown) => thrown,
    );
    expect(isExpiryRefused(error)).toBe(true);
    // Nothing is left behind: the line that was written without its expiry
    // is taken back out.
    expect([...fake.store.keys()]).toHaveLength(0);
  });
});

describe('kvsStore — the record of a proposal of a forgetting', () => {
  /** The press of the proposal of the forget surface: the first click. */
  const PROPOSE = { payload: { forgetAction: FORGET_ACTION_PROPOSE } };

  /** The id of the proposal, the way the surface computes it. */
  const PROPOSAL_ID = 'a1b2c3d4e5f6';

  /** One record of a proposal, as the resolver writes it. */
  const RECORD: ForgetProposalRecord = {
    scope: 'pull-request',
    repositoryUuid: BARE_REPO,
    prId: 7,
    requestedBy: 'acct-1',
    proposedAt: '2026-12-12T00:00:00.000Z',
    proposalId: PROPOSAL_ID,
  };

  it('hands out a proposal scope for the proposal alone, and for no other request', () => {
    // The scope of a proposal is kept apart from the scope of a
    // confirmation: a proposal may write the record of the proposal and
    // nothing else, and a confirmation may write the line of the audit and
    // not the record.
    expect(forgetProposalScope(PROPOSE).kind).toBe('proposal');
    expect(() => forgetProposalScope(null)).toThrow(KvsStoreError);
    expect(() => forgetProposalScope({})).toThrow(KvsStoreError);
    expect(() => forgetProposalScope({ payload: 'the payload' })).toThrow(KvsStoreError);
    expect(() => forgetProposalScope({ payload: {} })).toThrow(KvsStoreError);
    expect(() =>
      forgetProposalScope({ payload: { forgetAction: FORGET_ACTION_CONFIRM } }),
    ).toThrow(KvsStoreError);
  });

  it('refuses to write the record for a scope that was not handed out', async () => {
    // The gate the record stands on: a render path holds no scope, and one it
    // makes up on its own — even one that says `proposal` — is refused by
    // the store, and nothing is written.
    await expect(
      writeForgetProposal({ kind: 'proposal' } as never, PROPOSAL_ID, RECORD),
    ).rejects.toThrow(KvsStoreError);
    await expect(writeForgetProposal(undefined as never, PROPOSAL_ID, RECORD)).rejects.toThrow(
      KvsStoreError,
    );
    expect(fake.counters.writes).toBe(0);
  });

  it('refuses to write the record for the scope of a confirmation', async () => {
    // The scope of the confirmation is the scope of the line of the audit:
    // it cannot open the write of a proposal.
    await expect(
      writeForgetProposal(
        forgetPressScope({ payload: { forgetAction: FORGET_ACTION_CONFIRM } }) as never,
        PROPOSAL_ID,
        RECORD,
      ),
    ).rejects.toThrow(KvsStoreError);
    expect(fake.counters.writes).toBe(0);
  });

  it('writes the record under its own prefix, kept for a day', async () => {
    await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, RECORD);

    const key = forgetProposalKey(PROPOSAL_ID);
    expect(key).toBe(`${FORGET_PROPOSAL_KEY_PREFIX}${PROPOSAL_ID}`);
    expect([...fake.store.keys()]).toEqual([key]);
    expect(fake.store.get(key)).toEqual(RECORD);
    expect(fake.setOptions.get(key)?.ttl).toEqual({
      value: FORGET_PROPOSAL_TTL_DAYS,
      unit: 'DAYS',
    });
    expect(FORGET_PROPOSAL_TTL_DAYS).toBe(1);
    // The record is taken with the platform's "fail if the key is there"
    // policy, so a proposal is never silently overwritten.
    expect(fake.setOptions.get(key)?.keyPolicy).toBe('FAIL_IF_EXISTS');
  });

  it('refuses to write the record when the platform will not keep it for its day', async () => {
    // A proposal that never expires is a proposal that may be confirmed for
    // ever: the platform's refusal is taken as a refusal, and the record is
    // not left behind.
    fake.switches.failTtl = true;

    const error = await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, RECORD).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(KvsStoreError);
    expect(isExpiryRefused(error)).toBe(true);
    expect([...fake.store.keys()]).toHaveLength(0);
  });

  it('keeps the record that is already there instead of overwriting it', async () => {
    // A person who proposes twice — a page that was reloaded, say — must not
    // lose the proposal they already have: the record that is there is kept
    // as it is.
    await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, RECORD);
    const later: ForgetProposalRecord = { ...RECORD, proposedAt: '2026-12-13T00:00:00.000Z' };

    await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, later);

    expect(fake.store.get(forgetProposalKey(PROPOSAL_ID))).toEqual(RECORD);
  });

  it('reads the record back, and says that there is none', async () => {
    expect(await readForgetProposal(PROPOSAL_ID)).toBeNull();

    await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, RECORD);

    expect(await readForgetProposal(PROPOSAL_ID)).toEqual(RECORD);
  });

  it('reads a value that is not a record as no record at all', async () => {
    // A value that comes back is checked before it is believed: a value of
    // another shape is no proposal.
    fake.store.set(forgetProposalKey(PROPOSAL_ID), { scope: 'the moon' });

    expect(await readForgetProposal(PROPOSAL_ID)).toBeNull();
  });

  it('says that the store could not be read rather than that there is no record', async () => {
    // A read that failed is not a read that found nothing: the caller then
    // removes nothing.
    fake.unreadableKeys.add(forgetProposalKey(PROPOSAL_ID));

    await expect(readForgetProposal(PROPOSAL_ID)).rejects.toThrow(KvsStoreError);
  });

  it('spends the record once, and says that there was nothing to spend', async () => {
    await writeForgetProposal(forgetProposalScope(PROPOSE), PROPOSAL_ID, RECORD);

    expect(await spendForgetProposal(PROPOSAL_ID)).toBe(true);
    expect(await spendForgetProposal(PROPOSAL_ID)).toBe(false);
    expect(fake.store.get(forgetProposalKey(PROPOSAL_ID))).toBeUndefined();
  });

  it('says that the store could not be reached rather than that there is nothing to spend', async () => {
    fake.unreadableKeys.add(forgetProposalKey(PROPOSAL_ID));

    await expect(spendForgetProposal(PROPOSAL_ID)).rejects.toThrow(KvsStoreError);
  });
});
