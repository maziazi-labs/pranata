import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OPEN_PR_STATE_KEY } from '../../../../../src/data/kvsStore';
import { sweepStale, staleReminderBody, STALE_AFTER_MS } from './sweepStale';

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store is a map, and the counters say how often the module wrote, read
 * or deleted, so a test can prove that the sweep writes nothing but the one
 * key it is allowed to write. The stand-in keeps the contract of the real
 * SDK: a missing key reads as `undefined`, and a write with the "fail if the
 * key is there" policy fails when it is.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0, lists: 0 };
  /** The keys the store refuses to write, one at a time. */
  const refusedWrites = new Set<string>();
  /** The keys the store cannot be reached for, one at a time. */
  const unreadableKeys = new Set<string>();

  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      if (unreadableKeys.has(key)) {
        throw new Error('the store cannot be reached for this key');
      }
      return store.get(key) as T | undefined;
    },
    async set<T>(
      key: string,
      value: T,
      options?: { ttl?: { value: number; unit: string }; keyPolicy?: string },
    ): Promise<void> {
      if (refusedWrites.has(key)) {
        throw new Error('the store refuses the write');
      }
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        throw new Error('the key is already there');
      }
      counters.writes += 1;
      store.set(key, value);
    },
    async delete(key: string): Promise<void> {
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

  return { store, counters, refusedWrites, unreadableKeys, kvs };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  default: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'BEGINS_WITH', values: [value] }),
  },
}));

/**
 * A stand-in for `@forge/api`.
 *
 * The client is asked for one path at a time, so the stand-in answers with
 * one queued body per call. A call that was not queued throws: a test that
 * does not expect a call should fail rather than read an answer it never
 * arranged.
 */
const bitbucket = vi.hoisted(() => {
  const calls: { url: string; body: string | null }[] = [];
  const queue: { status: number; body: string }[] = [];
  return { calls, queue };
});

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
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      result += template[index] ?? '';
      if (index >= parameters.length) break;
      const parameter = parameters[index];
      const route = asRoute(parameter);
      result += route === null ? String(parameter) : route.value;
    }
    return { value: result };
  };

  const urlOf = (path: { value: string } | string): string =>
    typeof path === 'string' ? path : path.value;

  return {
    default: {
      asApp: () => ({
        requestBitbucket: async (
          path: { value: string } | string,
          init?: { method?: string; body?: unknown },
        ) => {
          const next = bitbucket.queue.shift();
          if (next === undefined) {
            throw new Error(`unexpected bitbucket call: ${urlOf(path)}`);
          }
          bitbucket.calls.push({
            url: urlOf(path),
            body: typeof init?.body === 'string' ? init.body : null,
          });
          return {
            ok: next.status >= 200 && next.status < 300,
            status: next.status,
            text: async () => next.body,
            headers: { get: () => null },
          };
        },
      }),
    },
    route: buildRoute,
  };
});

const REPO = 'repo-uuid-1';
const NOW = Date.parse('2026-12-03T12:00:00.000Z');

/**
 * Puts one open pull request into the index.
 *
 * @param prId the pull request's number
 * @param idleMs how long the pull request has been quiet
 */
function openPullRequest(prId: number, idleMs: number): void {
  fake.store.set(`openpr:${REPO}:${prId}`, {
    repoUuid: REPO,
    prId,
    updatedAt: new Date(NOW - idleMs).toISOString(),
  });
}

/**
 * Puts one broken entry into the index.
 *
 * @param prId the pull request's number
 * @param value the value the entry is stored under
 */
function brokenEntry(prId: number, value: unknown): void {
  fake.store.set(`openpr:${REPO}:${prId}`, value);
}

/**
 * The body of the comment that was posted.
 *
 * @returns the raw text of the comment, or `null` when none was posted
 */
function postedBody(): string | null {
  const call = bitbucket.calls[0];
  if (call === undefined || call.body === null) return null;
  const parsed = JSON.parse(call.body) as { content?: { raw?: unknown } };
  return typeof parsed.content?.raw === 'string' ? parsed.content.raw : null;
}

/** The key of the reminder of one pull request. */
function reminderKey(prId: number): string {
  return `pr:${REPO}:${prId}:staleReminder`;
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  fake.counters.lists = 0;
  fake.refusedWrites.clear();
  fake.unreadableKeys.clear();
  bitbucket.calls.length = 0;
  bitbucket.queue.length = 0;
  bitbucket.queue.push({ status: 201, body: '{}' });
});

describe('the stale-pull-request watchdog', () => {
  it('leaves out a pull request that is still active', async () => {
    openPullRequest(7, STALE_AFTER_MS - 60_000);

    const result = await sweepStale(NOW);

    expect(result.candidates).toEqual([]);
    expect(result.reminded).toBe(0);
    expect(result.scanned).toBe(1);
    expect(result.state).toBe('compared');
    expect(result.reason).toBeNull();
    expect(bitbucket.calls).toHaveLength(0);
  });

  it('reminds a pull request that has been quiet for six hours', async () => {
    openPullRequest(7, STALE_AFTER_MS);

    const result = await sweepStale(NOW);

    expect(result.candidates).toEqual([
      {
        repoUuid: REPO,
        prId: 7,
        tier: 'stale',
        idleMs: STALE_AFTER_MS,
        remindedAt: new Date(NOW).toISOString(),
      },
    ]);
    expect(result.reminded).toBe(1);
    expect(result.reason).toBeNull();
    expect(bitbucket.calls).toHaveLength(1);
    expect(postedBody()).toContain('**This pull request has been quiet for 6 hours.**');
  });

  it('does not remind the same pull request twice', async () => {
    openPullRequest(7, STALE_AFTER_MS);

    const first = await sweepStale(NOW);
    const second = await sweepStale(NOW + 60_000);

    expect(first.reminded).toBe(1);
    expect(second.reminded).toBe(0);
    expect(bitbucket.calls).toHaveLength(1);
    expect(second.candidates[0]?.remindedAt).toBe(new Date(NOW).toISOString());
    expect(second.reason).toBeNull();
  });

  it('reports a pull request that has been quiet for a day without commenting on it', async () => {
    openPullRequest(7, 24 * 60 * 60 * 1000);
    fake.store.set(reminderKey(7), new Date(NOW - 60 * 60 * 1000).toISOString());

    const result = await sweepStale(NOW);

    expect(result.candidates).toEqual([
      {
        repoUuid: REPO,
        prId: 7,
        tier: 'long-stale',
        idleMs: 24 * 60 * 60 * 1000,
        remindedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
      },
    ]);
    expect(result.reminded).toBe(0);
    expect(bitbucket.calls).toHaveLength(0);
    expect(result.reason).toBeNull();
  });

  it('reminds a pull request that has been quiet for a day when it was never reminded about', async () => {
    openPullRequest(7, 25 * 60 * 60 * 1000);

    const result = await sweepStale(NOW);

    expect(result.candidates[0]?.tier).toBe('long-stale');
    expect(result.reminded).toBe(1);
    expect(bitbucket.calls).toHaveLength(1);
    expect(postedBody()).toContain('**This pull request has been quiet for 25 hours.**');
  });

  it('does not give a reminder whose guard cannot be read', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    fake.store.set(reminderKey(7), 'not a moment');

    const result = await sweepStale(NOW);

    expect(result.reminded).toBe(0);
    expect(result.candidates[0]?.remindedAt).toBeNull();
    expect(result.reason).toContain('the reminder of pull request 7 could not be read');
    expect(bitbucket.calls).toHaveLength(0);
  });

  it('does not give a reminder whose guard cannot be reached', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    fake.unreadableKeys.add(reminderKey(7));

    const result = await sweepStale(NOW);

    expect(result.reminded).toBe(0);
    expect(result.candidates[0]?.remindedAt).toBeNull();
    expect(result.reason).toContain('the reminder of pull request 7 could not be read');
    expect(bitbucket.calls).toHaveLength(0);
  });

  it('sweeps what it read when the list of the open pull requests is a part', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    // An entry in a shape the store does not write makes the index a part of
    // the truth, and the entries that could be read are still read.
    brokenEntry(8, { prId: 8 });

    const result = await sweepStale(NOW);

    expect(result.state).toBe('not-compared');
    expect(result.reason).toContain('the list of the open pull requests could not be read whole');
    expect(result.candidates.map((candidate) => candidate.prId)).toEqual([7]);
    expect(result.reminded).toBe(1);
  });

  it('leaves out an entry whose moment cannot be read', async () => {
    fake.store.set(`openpr:${REPO}:7`, {
      repoUuid: REPO,
      prId: 7,
      updatedAt: 'not a moment',
    });

    const result = await sweepStale(NOW);

    expect(result.candidates).toEqual([]);
    expect(result.reminded).toBe(0);
    expect(result.reason).toContain('the last moment of pull request 7 could not be read');
    expect(bitbucket.calls).toHaveLength(0);
  });

  it('survives a comment that could not be posted', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    bitbucket.queue.length = 0;
    bitbucket.queue.push({ status: 500, body: '{}' });

    const result = await sweepStale(NOW);

    expect(result.reminded).toBe(0);
    expect(result.candidates[0]?.remindedAt).toBeNull();
    expect(result.reason).toContain('the comment on pull request 7 could not be posted');
    // The claim stands: the reminder is never given twice.
    expect(fake.store.get(reminderKey(7))).toBe(new Date(NOW).toISOString());
  });

  it('survives a reminder that could not be written', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    fake.refusedWrites.add(reminderKey(7));

    const result = await sweepStale(NOW);

    expect(result.reminded).toBe(0);
    expect(result.reason).toContain('the reminder of pull request 7 could not be written');
    expect(bitbucket.calls).toHaveLength(0);
  });

  it('writes what it knows about the list of the open pull requests', async () => {
    openPullRequest(7, 60_000);

    await sweepStale(NOW);

    expect(fake.store.get(OPEN_PR_STATE_KEY)).toMatchObject({ complete: true, reason: null });
  });

  it('writes that the list could not be read whole when it could not', async () => {
    brokenEntry(8, { prId: 8 });

    await sweepStale(NOW);

    expect(fake.store.get(OPEN_PR_STATE_KEY)).toMatchObject({
      complete: false,
      reason: 'the list of the open pull requests could not be read whole',
    });
  });

  it('writes no key other than the reminder and the state of the list', async () => {
    openPullRequest(7, STALE_AFTER_MS);
    openPullRequest(9, 60_000);

    const result = await sweepStale(NOW);

    expect(result.reminded).toBe(1);
    expect(fake.counters.writes).toBe(2);
    expect([...fake.store.keys()].filter((key) => !key.startsWith('openpr:'))).toEqual([
      OPEN_PR_STATE_KEY,
      reminderKey(7),
    ]);
  });

  it('says how long the pull request has been quiet', () => {
    const body = staleReminderBody(6 * 60 * 60 * 1000);

    expect(body.split('\n')).toHaveLength(2);
    expect(body).toBe(
      '**This pull request has been quiet for 6 hours.**\n' +
        'Is this still a work in progress, or is it ready to close? — Pranata',
    );
  });
});
