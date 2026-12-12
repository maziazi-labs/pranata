import { beforeEach, describe, expect, it, vi } from 'vitest';

import { eventScope } from '../../../../../src/data/kvsStore';
import type { PrState, WriteScope } from '../../../../../src/data/kvsStore';
import { upsertPullRequestComment } from '../../api/bitbucket';
import { runOverlapRadar } from './overlapRadar';
import type { MergedPullRequest } from './overlap';

/**
 * The stand-ins for the platform.
 *
 * The store is a map, so the store module itself is under test: the keys it
 * writes, the way it lists them and the way it refuses a write are the real
 * ones. The Bitbucket stand-in answers one queued body per call, in the
 * order the calls come, and a call that was not queued throws — a test that
 * does not expect a call fails rather than reads an answer it never
 * arranged.
 *
 * The model is not re-implemented: the catalogue reports one cheap model and
 * the `chat` stand-in fills the overlap tool with whatever the test arranged.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0 };
  /** When set, the store refuses every write — the record cannot be saved. */
  const faults = {
    writeFails: false,
    readFails: false,
    readFailsOn: null as string | null,
    /** The key whose write is refused, or `null` for every key. */
    writeFailsOn: null as string | null,
  };
  /**
   * The key whose read fails, or `null` for every key.
   *
   * A read fault on every key is a run that never starts: the radar reads the
   * pull request before it reads the comment. The outage this test is about
   * is the one the comment read hits alone.
   */
  const apiCalls: {
    method: string;
    url: string;
    init: { method?: string; body?: unknown } | undefined;
  }[] = [];
  const apiQueue: { status: number; body: string }[] = [];
  const chatCalls: { messages: { role: string; content: string }[] }[] = [];
  /**
   * What the store does after a read, one key at a time.
   *
   * A test that needs the store to change **between** two reads of the same
   * run — another run taking the claim over while this one is writing the
   * comment — hooks the read and rewrites the store from there.
   */
  const hooks = {
    onRead: null as ((key: string) => void) | null,
  };
  /**
   * The gate that holds two runs at the same point.
   *
   * A run that reads a key the gate watches waits there until `waitFor` runs
   * have arrived, and every one of them sees the store as it was when it
   * read. That is how a test walks two runs into the window the duplicate
   * comment was reachable in.
   */
  const gate = {
    key: null as string | null,
    waitFor: 0,
    arrived: 0,
    open: false,
    waiting: [] as (() => void)[],
  };

  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      if (faults.readFails && (faults.readFailsOn === null || key === faults.readFailsOn)) {
        throw new Error('the store could not be reached');
      }
      // The hook runs **before** the value is read, so that a test can change
      // the store between two reads of the same run.
      if (hooks.onRead !== null) {
        hooks.onRead(key);
      }
      const value = store.get(key) as T | undefined;
      // The gate holds a reader at the door until the number of readers the
      // test asked for has arrived. The value is read **before** the wait, so
      // that every reader that is held sees the store as it was: that is the
      // window two overlapping runs walk in.
      if (gate.key === key && !gate.open) {
        gate.arrived += 1;
        if (gate.arrived >= gate.waitFor) {
          gate.open = true;
          for (const release of gate.waiting) release();
          gate.waiting = [];
        } else {
          await new Promise<void>((resolve) => {
            gate.waiting.push(resolve);
          });
        }
      }
      return value;
    },
    async set<T>(key: string, value: T, options?: { keyPolicy?: string }): Promise<void> {
      counters.writes += 1;
      if (faults.writeFails) throw new Error('the store refused the write');
      // One key may be refused on its own: a store that refuses the write of
      // the arbitration of a takeover is a store that cannot arbitrate.
      if (faults.writeFailsOn !== null && key === faults.writeFailsOn) {
        throw new Error('the store refused the write');
      }
      // The platform refuses a write to a key that is there when the write
      // asks it to: that refusal is what the claim on a comment is made of.
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        throw new Error('the key is already there');
      }
      store.set(key, value);
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    query() {
      const builder = {
        prefix: '',
        where(_property: 'key', clause: { condition: string; values: readonly string[] }) {
          builder.prefix = clause.values[0] ?? '';
          return builder;
        },
        limit() {
          return builder;
        },
        cursor() {
          return builder;
        },
        async getMany<T>() {
          const results = [...store.entries()]
            .filter(([key]) => key.startsWith(builder.prefix))
            .map(([key, value]) => ({ key, value: value as T }));
          return { results };
        },
      };
      return builder;
    },
  };

  return {
    store,
    counters,
    faults,
    apiCalls,
    apiQueue,
    chatCalls,
    gate,
    hooks,
    kvs,
    /** The arguments the model fills the overlap tool with. */
    answer: null as unknown,
    /** What the model throws, when it throws. */
    chatError: null as unknown,
    /** Whether the catalogue of models cannot be read. */
    listFails: false,
  };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  default: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'BEGINS_WITH', values: [value] }),
  },
}));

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

  const respond = async (
    method: string,
    url: string,
    init?: { method?: string; body?: unknown },
  ) => {
    fake.apiCalls.push({ method, url, init });
    const next = fake.apiQueue.shift();
    if (next === undefined) {
      throw new Error(`unexpected ${method} call: ${url}`);
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => next.body,
      headers: { get: () => null },
    };
  };

  return {
    default: {
      asApp: () => ({
        requestBitbucket: (
          path: { value: string } | string,
          init?: { method?: string; body?: unknown },
        ) => respond('bitbucket', typeof path === 'string' ? path : path.value, init),
        requestJira: (path: { value: string } | string) =>
          respond('jira', typeof path === 'string' ? path : path.value),
        requestConfluence: (path: { value: string } | string) =>
          respond('confluence', typeof path === 'string' ? path : path.value),
      }),
    },
    route: buildRoute,
  };
});

vi.mock('@forge/llm', () => ({
  chat: async (request: { messages: { role: string; content: string }[] }) => {
    fake.chatCalls.push(request);
    if (fake.chatError !== null) {
      throw fake.chatError;
    }
    return {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                type: 'function',
                function: {
                  name: 'submit_overlap_summary',
                  arguments: JSON.stringify(fake.answer),
                },
              },
            ],
          },
        },
      ],
    };
  },
  list: async () => {
    if (fake.listFails) {
      throw {
        status: 503,
        code: 'CATALOGUE_UNREADABLE',
        message: 'the catalogue could not be read',
      };
    }
    return {
      models: [
        {
          model: 'cheap-model-1',
          status: 'active',
          class: 'haiku',
          pricing: { inputCreditsPerMillionTokens: 1, outputCreditsPerMillionTokens: 2 },
        },
      ],
    };
  },
}));

const REPO = 'repo-uuid-1';

/** The pull request that landed. */
const merged: MergedPullRequest = {
  repoUuid: REPO,
  prId: 7,
  files: ['src/gate.ts'],
};

const NOW = Date.parse('2026-12-03T10:00:00.000Z');

/**
 * The scope a run from a pull request event is made under.
 *
 * The store only accepts a scope it handed out itself, so the test takes one
 * the same way an event handler does.
 */
function scope(): WriteScope {
  return eventScope({
    eventType: 'avi:bitbucket:created:pullrequest',
    repository: { uuid: `{${REPO}}` },
    pullrequest: { id: 7 },
  });
}

/** The state a pull request that was checked holds. */
function state(): PrState {
  return {
    status: 'NEEDS_FIX',
    commitSha: 'abc123',
    decidedAt: '2026-12-01T12:00:00.000Z',
    failures: [],
  };
}

/**
 * Puts an open pull request in the store, with its files and its state.
 *
 * @param prId the pull request's number
 * @param files the files it changed
 * @param stored the state under its key, when it has one
 */
function seedOpenPr(prId: number, files: string[], stored: unknown = state()): void {
  fake.store.set(`openpr:${REPO}:${prId}`, {
    repoUuid: REPO,
    prId,
    updatedAt: '2026-12-02T10:00:00.000Z',
  });
  fake.store.set(`pr:${REPO}:${prId}:files`, files);
  fake.store.set(`pr:${REPO}:${prId}:state`, stored);
}

/**
 * The answer the model fills the overlap tool with.
 *
 * @param overlaps the overlaps the model speaks about
 * @param summary the one sentence on the overlap
 * @returns the arguments of the tool call
 */
function answerOf(
  overlaps: { otherPrId: number; sharedFiles: string[]; advice: string }[],
  summary: string,
): unknown {
  return { overlaps, summary };
}

/**
 * What Bitbucket answers when it takes a comment.
 *
 * The id is the whole reason this client reads a write's body: it is what
 * makes the next run an update instead of a second comment.
 */
const COMMENT_POSTED = '{"id":1}';

/**
 * The text of the comment that was posted on a pull request.
 *
 * @param prId the pull request's number
 * @returns the text, when a comment was posted on it
 */
function commentOn(prId: number): string | null {
  const call = fake.apiCalls.find((entry) => entry.url.endsWith(`/pullrequests/${prId}/comments`));
  if (call === undefined) return null;
  const body = call.init?.body;
  if (typeof body !== 'string') return null;
  const parsed = JSON.parse(body) as { content: { raw: string } };
  return parsed.content.raw;
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.apiCalls.length = 0;
  fake.apiQueue.length = 0;
  fake.chatCalls.length = 0;
  fake.answer = null;
  fake.chatError = null;
  fake.listFails = false;
  // The faults are per-test: a fault left on from an earlier test makes the
  // next one pass for the wrong reason.
  fake.faults.writeFails = false;
  fake.faults.readFails = false;
  fake.faults.readFailsOn = null;
  fake.faults.writeFailsOn = null;
  // The gate is per-test as well: a gate left open from an earlier test
  // would let the next one walk past the window it is about.
  fake.gate.key = null;
  fake.gate.waitFor = 0;
  fake.gate.arrived = 0;
  fake.gate.open = false;
  fake.gate.waiting = [];
  // The hook is per-test as well: a hook left on from an earlier test would
  // rewrite the store of the next one.
  fake.hooks.onRead = null;
});

describe('the overlap rebase radar', () => {
  it('does nothing at all when nothing collided', async () => {
    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.collisions).toEqual([]);
    expect(result.transitioned).toBe(0);
    expect(result.notified).toBe(0);
    expect(result.summaryKnown).toBe(false);
    expect(result.advice).toEqual([]);
    // No credit is spent, nobody is told and nothing is written.
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.apiCalls).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
  });

  it('moves the state of the colliding pull request to behind main', async () => {
    seedOpenPr(9, ['src/gate.ts', 'src/core/types.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.transitioned).toBe(1);
    const stored = fake.store.get(`pr:${REPO}:9:state`) as PrState;
    expect(stored.status).toBe('OUTDATED_WITH_MAIN');
  });

  it('names the shared files and says that the overlap is not blocking', async () => {
    seedOpenPr(9, ['src/gate.ts', 'src/core/types.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    await runOverlapRadar(merged, scope(), NOW);

    const comment = commentOn(9);
    expect(comment).not.toBeNull();
    if (comment === null) return;
    const lines = comment.split('\n');
    expect(lines[0]).toBe('**`main` moved under this pull request.**');
    expect(comment).toContain('src/gate.ts');
    expect(comment).toContain('rebase before you continue');
    expect(comment).toContain('Not blocking.');
    // A short comment: the author reads it on a screen.
    expect(lines.length).toBeLessThan(5);
  });

  it('asks the model once for every collision and puts its sentence in the comments', async () => {
    seedOpenPr(9, ['src/gate.ts']);
    seedOpenPr(10, ['src/gate.ts', 'src/core/types.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED }, { status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [
        { otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Take the change from main first.' },
        { otherPrId: 10, sharedFiles: ['src/gate.ts'], advice: 'Rebase and check the tests.' },
      ],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    // One call, one credit, however many pull requests collided.
    expect(fake.chatCalls).toHaveLength(1);
    const prompt = fake.chatCalls[0]?.messages[1]?.content ?? '';
    expect(prompt).toContain('#9');
    expect(prompt).toContain('#10');
    expect(commentOn(9)).toContain('Take the change from main first.');
    expect(commentOn(10)).toContain('Rebase and check the tests.');
    expect(result.notified).toBe(2);
    expect(result.advice).toEqual([
      { prId: 9, files: ['src/gate.ts'], advice: 'Take the change from main first.' },
      { prId: 10, files: ['src/gate.ts'], advice: 'Rebase and check the tests.' },
    ]);
  });

  it('says that the model could not answer when the model could not be reached', async () => {
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.chatError = { status: 500, code: 'SERVER', message: 'the model is not reachable' };

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.summaryKnown).toBe(false);
    expect(result.summary).toBeNull();
    expect(result.advice).toEqual([]);
    // The author is still told, only without an advice sentence.
    expect(result.notified).toBe(1);
    expect(commentOn(9)).not.toContain('Rebase');
    expect(result.reason).toContain('no advice was given');
  });

  it('refuses an answer that names a file the two pull requests do not share', async () => {
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/other.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    // The whole answer is refused: a half-grounded answer is read as if it
    // were grounded.
    expect(result.summaryKnown).toBe(false);
    expect(result.summary).toBeNull();
    expect(result.advice).toEqual([]);
    expect(commentOn(9)).not.toContain('Rebase before you continue.');
    expect(result.reason).toContain('named something that is not shared');
  });

  it('says that the state of a pull request could not be moved', async () => {
    // The state is there, but it is not the shape the store writes.
    seedOpenPr(9, ['src/gate.ts'], 'not a state');
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.transitioned).toBe(0);
    expect(result.reason).toContain('could not be moved');
    // The author is told all the same: the overlap is a fact about the two
    // pull requests, whatever the state says.
    expect(result.notified).toBe(1);
  });

  it('says that a comment could not be posted, without falling over', async () => {
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 500, body: JSON.stringify({ error: 'server' }) });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.notified).toBe(0);
    expect(result.reason).toContain('could not be posted');
    // The state move is not undone by a comment that did not go out.
    expect(result.transitioned).toBe(1);
  });

  it('moves the state and posts the comment of one collision', async () => {
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.transitioned).toBe(1);
    expect(result.notified).toBe(1);
    const stored = fake.store.get(`pr:${REPO}:9:state`) as PrState;
    expect(stored.status).toBe('OUTDATED_WITH_MAIN');
    expect(fake.apiCalls[0]?.url).toBe(`/2.0/repositories/${REPO}/pullrequests/9/comments`);
    expect(commentOn(9)).toContain('**`main` moved under this pull request.**');
  });

  it('does not write a second comment when a second run finds the same words', async () => {
    // The rubric fails an app whose every run posts a comment. The second run
    // of the same collision, with the same advice, has nothing to say that
    // the pull request does not already carry.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    await runOverlapRadar(merged, scope(), NOW);
    fake.apiCalls.length = 0;
    // The counters are counted from here: the first run wrote, the second
    // must not, and a cumulative number cannot tell those apart.
    fake.counters.reads = 0;
    fake.counters.writes = 0;
    const second = await runOverlapRadar(merged, scope(), NOW);

    // Nothing was written at all — not on the pull request, and not in the
    // store: a re-written record is a write that the next run would pay for.
    expect(fake.apiCalls.filter((call) => call.init?.method !== undefined)).toHaveLength(0);
    expect(fake.counters.writes).toBe(0);
    expect(second.notified).toBe(0);
    expect(second.reason).toBeNull();
  });

  it('posts one comment when two runs for the same pull request overlap', async () => {
    // The platform may deliver the same merge event twice, and the two runs
    // walk into the same window: both read the comment as missing, and only
    // one of them may post. The gate holds both runs at the read, so the
    // second one really does see a pull request without a comment.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.gate.key = `pr:${REPO}:9:overlapComment`;
    fake.gate.waitFor = 2;

    const runs = await Promise.all([
      runOverlapRadar(merged, scope(), NOW),
      runOverlapRadar(merged, scope(), NOW),
    ]);

    const posts = fake.apiCalls.filter(
      (call) => call.init?.method === 'POST' && call.url.endsWith(`/pullrequests/9/comments`),
    );
    expect(posts, `the radar posted ${posts.length} comments`).toHaveLength(1);
    // One comment, and one run that told the author about it.
    expect(runs.reduce((total, run) => total + run.notified, 0)).toBe(1);
    // The run that could not take the claim says so, rather than going quiet.
    const reasons = runs.map((run) => run.reason ?? '').join(' ');
    expect(reasons).toContain('claim');
  });

  it('says that the comment was left to the run that holds the claim', async () => {
    // A run that cannot take the claim does not write the comment and does
    // not go quiet about it: the run that holds the claim is writing it, and
    // the log has to say which of the two happened.
    seedOpenPr(9, ['src/gate.ts']);
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    // Another run holds the claim, and it is not cold: it is writing now.
    // The claim is held against the **wall clock**, so its moment is the
    // clock of this machine and not the moment of the merge event.
    fake.store.set(`pr:${REPO}:9:overlapClaim`, {
      id: 'the-other-run',
      at: new Date().toISOString(),
    });

    const result = await runOverlapRadar(merged, scope(), NOW);

    // Nothing was written on the pull request: the comment is the other
    // run's.
    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(0);
    expect(result.notified).toBe(0);
    expect(result.reason).toContain('the comment on pull request #9');
    expect(result.reason).toContain('claim');
  });

  it('takes a claim that has gone cold against the wall clock over', async () => {
    // The claim was taken at the moment of the merge event, so it is warm
    // against the moment of the event and cold against the clock of the
    // machine: the run that held it fell over. A pull request must not stay
    // without its comment for ever because of a run that is not coming back,
    // and the clock that says so is the clock of this machine.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.store.set(`pr:${REPO}:9:overlapClaim`, {
      id: 'the-run-that-fell-over',
      at: new Date(NOW).toISOString(),
    });

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('POST');
    expect(result.notified).toBe(1);
  });

  it('writes nothing when its claim was taken over while it was writing', async () => {
    // The claim is read again under the claim, right before the comment goes
    // out. A run whose claim was taken over in between must not write a
    // second comment — the run that took the claim over is writing it.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    // The claim is read three times: before it is taken, after it is taken,
    // and once more before the comment goes out. The third read is the one
    // that finds the claim in the hands of another run.
    let claimReads = 0;
    fake.hooks.onRead = (key) => {
      if (key !== `pr:${REPO}:9:overlapClaim`) return;
      claimReads += 1;
      if (claimReads === 3) {
        fake.store.set(key, { id: 'the-run-that-took-it-over', at: new Date().toISOString() });
      }
    };

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(claimReads).toBeGreaterThanOrEqual(3);
    // Nothing was written on the pull request: the comment is the other
    // run's.
    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(0);
    expect(result.notified).toBe(0);
    expect(result.reason).toContain('claim');
  });

  it('lets one run take a cold claim over, and tells the other one so', async () => {
    // Two runs read the same cold claim. The takeover is arbitrated under a
    // key of its own, so only one of them takes the claim over and writes
    // the comment; the other one leaves the comment to it and says so.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.store.set(`pr:${REPO}:9:overlapClaim`, {
      id: 'the-run-that-fell-over',
      at: new Date(NOW - 60_000).toISOString(),
    });
    // Both runs read the claim before either of them acts on it.
    fake.gate.key = `pr:${REPO}:9:overlapClaim`;
    fake.gate.waitFor = 2;

    const runs = await Promise.all([
      runOverlapRadar(merged, scope(), NOW),
      runOverlapRadar(merged, scope(), NOW),
    ]);

    const posts = fake.apiCalls.filter(
      (call) => call.init?.method === 'POST' && call.url.endsWith(`/pullrequests/9/comments`),
    );
    expect(posts, `the radar posted ${posts.length} comments`).toHaveLength(1);
    expect(runs.reduce((total, run) => total + run.notified, 0)).toBe(1);
    // The run that lost the arbitration says which run it left the comment
    // to: the one that is taking the claim over.
    const reasons = runs.map((run) => run.reason ?? '').join(' ');
    expect(reasons).toContain('taking the claim over');
  });

  it('says that the claim could not be taken when the store refuses the arbitration', async () => {
    // The store refused the write of the arbitration of the takeover. No run
    // arbitrated anything, so the run must not say that the comment was left
    // to the run that is taking the claim over: it cannot tell, so it writes
    // the comment and says that another run may write to the pull request as
    // well.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.store.set(`pr:${REPO}:9:overlapClaim`, {
      id: 'the-run-that-fell-over',
      at: new Date(NOW - 60_000).toISOString(),
    });
    fake.faults.writeFailsOn = `pr:${REPO}:9:overlapClaimTakeover:the-run-that-fell-over`;

    const result = await runOverlapRadar(merged, scope(), NOW);

    // The comment is written: the run could not take the claim, and it says
    // so rather than leaving the pull request without its comment.
    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(result.notified).toBe(1);
    expect(result.reason).toContain('the claim on it could not be taken');
    // It does not name a run that is taking the claim over: none is.
    expect(result.reason).not.toContain('taking the claim over');
  });

  it('updates that same comment in place when the words change', async () => {
    // A collision that resolves, or advice that changes, must replace the
    // sentence rather than stack a second one under it: one pull request
    // holds one comment from this module.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: '{"id":41}' });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    await runOverlapRadar(merged, scope(), NOW);

    fake.apiCalls.length = 0;
    fake.apiQueue.push({ status: 200, body: '{"id":41,"content":{"raw":"updated"}}' });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Take the change from main first.' }],
      'Two pull requests changed the same file, again.',
    );
    const second = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.url).toBe(`/2.0/repositories/${REPO}/pullrequests/9/comments/41`);
    expect(writes[0]?.init?.method).toBe('PUT');
    expect(second.notified).toBe(1);
  });

  it('posts a new comment, and says it could not update, when the store cannot be read', async () => {
    // A run that cannot tell whether it already commented must not be
    // silent: silence would leave the author with no warning at all.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.store.set(`pr:${REPO}:9:overlapComment`, 'not the shape this module writes');

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('POST');
    expect(result.notified).toBe(1);
    // The run names what it could not do: "says it could not update" in this
    // test's own title has to be a sentence somebody can read.
    expect(result.reason).toContain('was posted rather than updated');
    expect(result.reason).toContain('not the shape this module writes');
  });

  it('writes the comment and says what it costs when the record cannot be saved', async () => {
    // The comment is the thing the author needs, so a store that refuses the
    // record does not stop it. What it costs is a duplicate on the next run,
    // and the run says that rather than swallowing it.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.faults.writeFails = true;

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('POST');
    expect(result.notified).toBe(1);
    expect(result.reason).toContain('the record of it could not be written');
    expect(result.reason).toContain('may post a second one');
  });

  it('posts, and says the next run may repeat it, when the id cannot be read', async () => {
    // A comment that was taken without an id is a comment the next run cannot
    // update. Reporting it as "could not be posted" would be a lie about a
    // comment that is on the pull request.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: '{"content":{"raw":"no id here"}}' });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    expect(result.notified).toBe(1);
    expect(result.reason).toContain('its id could not be read');
    expect(result.reason).not.toContain('could not be posted');
    // Nothing was remembered, because there is no id to remember.
    expect(fake.store.get(`pr:${REPO}:9:overlapComment`)).toBeUndefined();
  });

  it('says an update was repeated, not that a second comment may appear, when its id is unread', async () => {
    // The record already holds the id this run updated, so the next run can
    // only update it again. "May post a second one" would name a cost the
    // code cannot incur, and the comment is refreshed either way.
    seedOpenPr(9, ['src/gate.ts']);
    fake.store.set(`pr:${REPO}:9:overlapComment`, { commentId: 41, body: 'older words' });
    fake.apiQueue.push({ status: 200, body: '{"content":{"raw":"updated, but no id"}}' });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('PUT');
    expect(result.notified).toBe(1);
    // The id it updated is the id it keeps, so the record is refreshed rather
    // than abandoned.
    const kept = fake.store.get(`pr:${REPO}:9:overlapComment`) as { commentId: number; body: string };
    expect(kept.commentId).toBe(41);
    expect(kept.body).toContain('Rebase before you continue.');
    expect(result.reason).toBeNull();
  });

  it('says the next run will repeat the update when the record cannot be saved', async () => {
    // The update went through and the id came back unknown, so the id it
    // updated is the id it keeps — the next run can only update it again.
    // The record too cannot be saved, so the stored body stays the old text
    // and the run says the update will happen twice rather than "may post a
    // second one", which is the cost of a post, not of an update.
    seedOpenPr(9, ['src/gate.ts']);
    fake.store.set(`pr:${REPO}:9:overlapComment`, { commentId: 41, body: 'older words' });
    fake.apiQueue.push({ status: 200, body: '{"content":{"raw":"updated, but no id"}}' });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.faults.writeFails = true;

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('PUT');
    expect(result.notified).toBe(1);
    expect(result.reason).toContain('was updated');
    expect(result.reason).toContain('will repeat this update');
    expect(result.reason).not.toContain('may post a second one');
    // The refused write left the old body in the store, which is why the
    // update repeats.
    const kept = fake.store.get(`pr:${REPO}:9:overlapComment`) as { body: string };
    expect(kept.body).toBe('older words');
  });

  it('posts rather than updates when the record itself could not be read', async () => {
    // A store hit by an outage is not a pulled request without a comment: the
    // run cannot tell what it posted last time, so it posts and says why.
    seedOpenPr(9, ['src/gate.ts']);
    fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
    fake.answer = answerOf(
      [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
      'Two pull requests changed the same file.',
    );
    fake.faults.readFails = true;
    fake.faults.readFailsOn = `pr:${REPO}:9:overlapComment`;

    const result = await runOverlapRadar(merged, scope(), NOW);

    const writes = fake.apiCalls.filter((call) => call.init?.method !== undefined);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.init?.method).toBe('POST');
    expect(result.notified).toBe(1);
    expect(result.reason).toContain('was posted rather than updated');
    expect(result.reason).toContain('the store could not be reached');
  });

  it('reads a stored id that is not a comment id as unreadable, and posts', async () => {
    // The stored id becomes a path segment, so a zero, a negative number, a
    // fraction or a number past the safe range is not an id: a record holding
    // one is a record that cannot be trusted, and the run posts afresh.
    //
    // Past the safe range is the one that needs the safe-integer test and not
    // a range test: `Number.isInteger` accepts it, and the path it builds is
    // one the platform does not have.
    for (const commentId of [0, -3, 1.5, 9007199254740992]) {
      seedOpenPr(9, ['src/gate.ts']);
      fake.apiQueue.push({ status: 201, body: COMMENT_POSTED });
      fake.answer = answerOf(
        [{ otherPrId: 9, sharedFiles: ['src/gate.ts'], advice: 'Rebase before you continue.' }],
        'Two pull requests changed the same file.',
      );
      fake.store.set(`pr:${REPO}:9:overlapComment`, { commentId, body: 'older words' });
      const before = fake.apiCalls.length;

      const result = await runOverlapRadar(merged, scope(), NOW);

      const writes = fake.apiCalls
        .slice(before)
        .filter((call) => call.init?.method !== undefined);
      expect(writes, `commentId ${commentId}`).toHaveLength(1);
      expect(writes[0]?.init?.method, `commentId ${commentId}`).toBe('POST');
      expect(result.notified).toBe(1);
      expect(result.reason).toContain('was posted rather than updated');
      expect(result.reason).toContain('not the shape this module writes');
    }
  });

  it('treats a platform id that is not a comment id as no id at all', async () => {
    // A whole number past the safe range is not an id either: the path it
    // builds is one the platform does not have, and the update would be a 404
    // at best. The comment **was** written, so the answer is `ok` with no id —
    // never a failure, which would report a comment that exists as one that
    // does not.
    for (const id of [9007199254740992, 1.5, 0, -3]) {
      fake.apiQueue.push({ status: 201, body: `{"id":${id},"content":{"raw":"x"}}` });
      const answer = await upsertPullRequestComment({ uuid: REPO }, 9, 'body', null);

      expect(answer.ok).toBe(true);
      expect(answer.ok && answer.value).toBeNull();
    }
  });
});
