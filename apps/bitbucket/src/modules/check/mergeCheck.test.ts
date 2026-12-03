import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeCheck, reasonOfUnknown, targetOf } from './mergeCheck';
import { REASON_CHECKED_WITH_GAPS, REASON_MERGE_BLOCKED, REASON_MERGE_CLEARED } from './reasons';
import { prStateKey } from '../../../../../src/data/kvsStore';
import { decideMergeGate } from '../../../../../src/core/mergeGate';
import type { MergeGateRead } from '../../../../../src/core/mergeGate';
import type { PrState } from '../../../../../src/data/kvsStore';
import type * as KvsStore from '../../../../../src/data/kvsStore';

/**
 * The merge gate.
 *
 * The gate is the one surface that may stop a merge, so the tests are about
 * **when it stops one**: on a deterministic failure and on nothing else.
 * The store is stood in for at the platform's boundary, and the real
 * `readPrState` is used on top of it, so the path from the payload to the
 * answer is the path the app takes.
 */

/**
 * A stand-in for `@forge/kvs`.
 *
 * The store is a map. The counters say how often the app read, wrote and
 * deleted, so a test can prove that the merge path writes nothing: the gate
 * reads the state and it does not touch it.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const counters = { reads: 0, writes: 0, deletes: 0, readKeys: [] as string[] };
  const switches = { failGet: false };

  const kvs = {
    async get<T>(key: string): Promise<T | undefined> {
      counters.reads += 1;
      counters.readKeys.push(key);
      if (switches.failGet) {
        throw new Error('the store cannot be reached');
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

  return { store, counters, switches, kvs };
});

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/**
 * The store module, with a switch for the failure no read of the store
 * plans for.
 *
 * The read of the state catches the failures of the store itself and turns
 * them into `unavailable`, so the handler's own `catch` — the net that keeps
 * a failure of this code from being a failed check — is reached only when
 * the module itself falls over. The switch is what lets a test reach it.
 */
const storeModule = vi.hoisted(() => ({
  falls: false,
  /** Whether the read of the state never answers at all. */
  hangs: false,
  /** What the fall over throws: an error, a string, or something else. */
  fallsWith: 'error' as 'error' | 'string' | 'other' | 'symbol' | 'object',
}));

vi.mock('../../../../../src/data/kvsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof KvsStore>();
  return {
    ...actual,
    readPrState: async (repoUuid: string, prId: number) => {
      if (storeModule.hangs) {
        // A read that never answers: nothing is thrown and nothing comes
        // back, which is what a store that hangs looks like.
        return new Promise<never>(() => undefined);
      }
      if (storeModule.falls) {
        if (storeModule.fallsWith === 'string') {
          throw 'the store fell over in a string';
        }
        if (storeModule.fallsWith === 'other') {
          throw 42;
        }
        if (storeModule.fallsWith === 'symbol') {
          throw Symbol('the store fell over in a symbol');
        }
        if (storeModule.fallsWith === 'object') {
          throw Object.create(null);
        }
        throw new Error('the store fell over in a way nobody planned for');
      }
      return actual.readPrState(repoUuid, prId);
    },
  };
});

/** The repository of the pull request, as the platform spells it. */
const REPO_UUID = '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}';

/** The repository, as the store spells it. */
const BARE_REPO_UUID = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';

/** The payload the platform delivers to a merge check. */
function payload(prId: unknown): unknown {
  return {
    workspace: { uuid: '{11111111-2222-4333-8444-555555555555}' },
    repository: { uuid: REPO_UUID },
    pullrequest: { id: prId },
    trigger: { type: 'on-code-pushed' },
  };
}

/** A state of a pull request. */
function state(overrides: Partial<PrState> = {}): PrState {
  return {
    status: 'READY_FOR_LEAD',
    commitSha: 'abc1234',
    decidedAt: '2026-12-01T00:00:00.000Z',
    failures: [],
    ...overrides,
  };
}

/** The state of a pull request, as the store holds it. */
function storeState(prId: number, value: PrState): void {
  fake.store.set(prStateKey(BARE_REPO_UUID, prId), value);
}

beforeEach(() => {
  fake.store.clear();
  fake.counters.reads = 0;
  fake.counters.writes = 0;
  fake.counters.deletes = 0;
  fake.counters.readKeys = [];
  fake.switches.failGet = false;
  storeModule.falls = false;
  storeModule.hangs = false;
  storeModule.fallsWith = 'error';
});

describe('the merge check', () => {
  it('blocks a merge when the check is holding the pull request', async () => {
    storeState(7, {
      ...state({ status: 'NEEDS_FIX' }),
      failures: ['No test file changed alongside `src/billing/invoice.ts`.'],
    });

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(false);
    expect(result.message).toContain('Blocked by Pranata: Check is holding');
    expect(result.message).toContain('1 thing to fix first');
    expect(result.message).toContain('No test file changed alongside `src/billing/invoice.ts`.');
  });

  it('names every thing to fix when it holds a merge', async () => {
    storeState(7, {
      ...state({ status: 'NEEDS_FIX' }),
      failures: ['First thing to fix.', 'Second thing to fix.'],
    });

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(false);
    expect(result.message).toContain('2 things to fix first');
    expect(result.message).toContain('First thing to fix.');
    expect(result.message).toContain('Second thing to fix.');
  });

  it('lets a merge through when the check found nothing to fix', async () => {
    storeState(7, state());

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(true);
    expect(result.message).toContain('Cleared for review');
  });

  it('holds a merge on the status and not on the findings', async () => {
    // The gate reads the status and not the list of findings: a state that
    // cleared the pull request lets the merge through whatever it carries.
    //
    // That an advisory finding never reaches the status in the first place
    // is the pipeline's rule, and `pipeline.test.ts` holds it: the pipeline
    // writes only the findings that hold the pull request. This test holds
    // the half that belongs here — the gate decides on the status.
    storeState(7, state({ status: 'READY_FOR_LEAD', failures: ['A note for the reviewer.'] }));

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(true);
    expect(result.message).not.toContain('Blocked by Pranata');
  });

  it('says what there is to fix, and counts only what it shows', async () => {
    // A state that holds a finding nobody can read holds nothing a person
    // could act on. The gate says so rather than counting a thing it does
    // not show.
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['   '] }));

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(false);
    expect(result.message).toContain('it did not say what to fix');
    expect(result.message).not.toContain('0 things to fix first');
    expect(result.message).not.toContain('1 thing to fix first');
  });

  it('counts only the findings it shows, when some of them are blank', async () => {
    // One finding a person can act on, and one that says nothing. The count
    // is the count of the things that are shown.
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['   ', 'A thing to fix.'] }));

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(false);
    expect(result.message).toContain('1 thing to fix first');
    expect(result.message).not.toContain('2 things to fix first');
    expect(result.message).toContain('A thing to fix.');
  });

  it('shows a finding without the spaces around it', async () => {
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['  A thing to fix.  '] }));

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(false);
    expect(result.message).toContain('A thing to fix.');
    expect(result.message).not.toContain('  A thing to fix.');
    expect(result.message).not.toContain('A thing to fix.  ');
  });

  it('lets a merge through when nothing is stored for the pull request', async () => {
    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(true);
    expect(result.message).toContain('has not checked this pull request yet');
    expect(result.message).toContain('Not blocking.');
  });

  it('lets a merge through when the stored state cannot be read', async () => {
    fake.store.set(prStateKey(BARE_REPO_UUID, 7), { nonsense: true });

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(true);
    expect(result.message).toContain('could not read what it remembers');
    expect(result.message).toContain('Not blocking.');
  });

  it('lets a merge through when the store cannot be reached', async () => {
    fake.switches.failGet = true;

    const result = await mergeCheck(payload(7));

    expect(result.success).toBe(true);
    expect(result.message).toContain('could not read what it remembers');
    expect(result.message).toContain('Not blocking.');
  });

  it('lets a merge through when the store does not answer in time', async () => {
    // The platform measures a failed check at 24.7 seconds, and a check that
    // runs out of time is a failed check — a merge that stops for the wrong
    // reason. A read that hangs is therefore given up on, and a read that
    // gave up is `unavailable`: the gate holds nothing and says that it
    // could not read what it remembers.
    storeModule.hangs = true;
    vi.useFakeTimers();

    try {
      const pending = mergeCheck(payload(7));
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await pending;

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not read what it remembers');
      expect(result.message).toContain('Not blocking.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the commit the state was reached at', async () => {
    // The payload of a merge check carries no commit, so the gate cannot say
    // that the pull request was checked at its head. It says which commit it
    // read, and the reader judges the difference.
    storeState(7, state({ commitSha: '3f2a1b9c4d5e6f708192a3b4c5d6e7f8091a2b3c' }));

    const cleared = await mergeCheck(payload(7));

    expect(cleared.message).toContain('Checked at commit 3f2a1b9.');

    storeState(7, {
      ...state({ status: 'NEEDS_FIX', commitSha: '3f2a1b9c4d5e6f708192a3b4c5d6e7f8091a2b3c' }),
      failures: ['A thing to fix.'],
    });

    const blocked = await mergeCheck(payload(7));

    expect(blocked.message).toContain('Checked at commit 3f2a1b9.');
  });

  it('names no commit when the state names none that can be read', async () => {
    // A commit that is not a commit says less than no sentence at all.
    storeState(7, state({ commitSha: 'not-a-commit' }));

    const result = await mergeCheck(payload(7));

    expect(result.message).toContain('Cleared for review');
    expect(result.message).not.toContain('Checked at commit');
  });

  it('lets a merge through when the payload names no pull request', async () => {
    for (const payload of [
      null,
      undefined,
      {},
      { repository: {} },
      { pullrequest: { id: 7 } },
      { repository: null, pullrequest: { id: 7 } },
      { repository: { uuid: REPO_UUID }, pullrequest: null },
      { repository: REPO_UUID, pullrequest: { id: 7 } },
    ]) {
      const result = await mergeCheck(payload);

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not tell which pull request');
      expect(result.message).toContain('Not blocking.');
    }
  });

  it('reads nothing at all when the payload names no pull request', async () => {
    // A payload the gate cannot read is a payload that names no key: the
    // merge path must not touch the store on the way to saying that.
    for (const payload of [null, {}, { repository: null, pullrequest: { id: 7 } }]) {
      await mergeCheck(payload);

      expect(fake.counters.reads).toBe(0);
      expect(fake.counters.writes).toBe(0);
    }
  });

  it('lets a merge through when the payload carries no number of a pull request', async () => {
    for (const prId of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      'abc',
      '',
      ' 7',
      '7.0',
      '0',
      '9007199254740992',
      true,
      null,
      undefined,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const result = await mergeCheck(payload(prId));

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not tell which pull request');
      // A payload that names no pull request names no key either.
      expect(fake.counters.reads).toBe(0);
    }
  });

  it('lets a merge through when the payload names no repository', async () => {
    // A repository that carries nothing but braces and spaces is not a
    // repository: the braces are taken off once, and what is left names no
    // pull request — so the gate reads no key and says that it could not
    // tell which pull request it was about.
    for (const uuid of ['{}', '{   }', '{', '}', '   ', '', '{{}}']) {
      const result = await mergeCheck({
        repository: { uuid },
        pullrequest: { id: 7 },
      });

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not tell which pull request');
      expect(fake.counters.reads).toBe(0);
    }
  });

  it('lets a merge through when the repository is not named by a string', async () => {
    for (const uuid of [42, null, undefined, {}, []]) {
      const result = await mergeCheck({
        repository: { uuid },
        pullrequest: { id: 7 },
      });

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not tell which pull request');
    }
  });

  it('reads the state of the pull request and writes nothing', async () => {
    storeState(7, state());

    await mergeCheck(payload(7));

    // One read: the key of the state of this pull request, and nothing else.
    expect(fake.counters.reads).toBe(1);
    expect(fake.counters.writes).toBe(0);
    expect(fake.counters.deletes).toBe(0);
  });

  it('reads the key of the unwrapped repository', async () => {
    storeState(7, state());

    await mergeCheck(payload(7));

    expect(fake.counters.readKeys).toContain(`pr:${BARE_REPO_UUID}:7:state`);
    expect(fake.counters.readKeys.every((key) => !key.includes('{'))).toBe(true);
  });

  it('never throws, whatever the store does', async () => {
    fake.switches.failGet = true;

    await expect(mergeCheck(payload(7))).resolves.toBeTruthy();
  });

  it('lets a merge through when the payload itself falls over', async () => {
    // The payload is read defensively, and a payload that throws while it is
    // read is a payload the gate cannot tell about: the merge goes through
    // and the gate says that it could not tell.
    const hostile = {
      get repository(): unknown {
        throw new Error('the payload is broken');
      },
    };
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const result = await mergeCheck(hostile);

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not read what it remembers');
      expect(result.message).toContain('Not blocking.');
    } finally {
      warnings.mockRestore();
    }
  });

  it('reads the state of a repository that arrived wrapped twice', async () => {
    // The braces are taken off once at the boundary, and the store takes off
    // what is left, so the key of the pull request is the key it should be.
    storeState(7, state({ status: 'NEEDS_FIX', failures: ['A thing to fix.'] }));

    const result = await mergeCheck({
      repository: { uuid: `{{${BARE_REPO_UUID}}}` },
      pullrequest: { id: 7 },
    });

    expect(result.success).toBe(false);
    expect(fake.counters.readKeys).toContain(`pr:${BARE_REPO_UUID}:7:state`);
  });

  it('reads no state of a repository that arrived wrapped three times', async () => {
    // The braces are taken off once at the boundary and once by the store,
    // so a repository that arrived wrapped three times keeps one pair in
    // its key: the key names no pull request, and the answer is that the
    // check could not tell — never a hold.
    const result = await mergeCheck({
      repository: { uuid: `{{{${BARE_REPO_UUID}}}}` },
      pullrequest: { id: 7 },
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain('has not checked this pull request yet');
    expect(fake.counters.readKeys).toEqual([`pr:{${BARE_REPO_UUID}}:7:state`]);
  });

  it('lets a merge through when the handler falls over in a way it did not plan for', async () => {
    // The read of the state catches the failures of the store itself, so the
    // handler's own catch is reached only when the module falls over. An
    // exception inside a merge check is a *failed* check, and a failed check
    // is a merge that stops for the wrong reason: the gate holds nothing and
    // says that it could not tell.
    storeModule.falls = true;
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const result = await mergeCheck(payload(7));

      expect(result.success).toBe(true);
      expect(result.message).toContain('could not read what it remembers');
      expect(result.message).toContain('Not blocking.');
      expect(warnings).toHaveBeenCalled();
    } finally {
      warnings.mockRestore();
    }
  });

  it('lets a merge through when what was thrown is not an error', async () => {
    // The log says what was thrown, and it must say something even when
    // what was thrown is a string, a number, a symbol or an object that is
    // not one.
    const said: [typeof storeModule.fallsWith, string][] = [
      ['string', 'the store fell over in a string'],
      ['other', 'the failure was not a message'],
      ['symbol', 'the failure was not a message'],
      ['object', 'the failure was not a message'],
    ];

    for (const [fallsWith, expected] of said) {
      storeModule.falls = true;
      storeModule.fallsWith = fallsWith;
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      try {
        const result = await mergeCheck(payload(7));

        expect(result.success).toBe(true);
        expect(result.message).toContain('could not read what it remembers');
        expect(warnings).toHaveBeenCalled();
        expect(String(warnings.mock.calls[0]?.[0])).toContain(expected);
      } finally {
        warnings.mockRestore();
      }
    }
  });

  it('answers for a pull request whose number arrived as digits', async () => {
    storeState(7, state({ status: 'NEEDS_FIX' }));

    const result = await mergeCheck(payload('7'));

    expect(result.success).toBe(false);
    // A hold that names nothing to fix says so, and never counts nothing.
    expect(result.message).toContain('it did not say what to fix');
  });

  it('says what a state that does not hold the pull request is', async () => {
    // The check does not write these statuses — the lead and the watcher
    // do — but the gate reads whatever the store holds, and a person about
    // to merge wants to know what the state is.
    const sentences: [PrState['status'], string][] = [
      ['RETURNED_FOR_FIX', 'Your lead sent this back with a fix plan.'],
      ['OUTDATED_WITH_MAIN', 'This pull request is behind `main`'],
      ['MERGED', 'Merged. Ownership recorded.'],
    ];

    for (const [status, sentence] of sentences) {
      storeState(7, state({ status }));

      const result = await mergeCheck(payload(7));

      expect(result.success, `${status} must not block`).toBe(true);
      expect(result.message).toContain(sentence);
      expect(result.message).toContain('Not blocking.');
    }
  });
});

describe('the payload of the merge check', () => {
  it('reads the repository and the pull request', () => {
    const target = targetOf(payload(42));

    expect(target).toEqual({ repoUuid: BARE_REPO_UUID, prId: 42 });
  });

  it('unwraps the repository once', () => {
    const target = targetOf({
      repository: { uuid: '{{a1b2c3d4-e5f6-4789-abcd-ef0123456789}}' },
      pullrequest: { id: 3 },
    });

    expect(target?.repoUuid).toBe('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}');
  });

  it('reads a repository that arrives without braces', () => {
    const target = targetOf({
      repository: { uuid: BARE_REPO_UUID },
      pullrequest: { id: 42 },
    });

    expect(target).toEqual({ repoUuid: BARE_REPO_UUID, prId: 42 });
  });

  it('reads a number written as digits, and nothing else', () => {
    // A number with a space around it is not a number, and a number written
    // with a leading zero is the number it stands for.
    expect(targetOf(payload('7 '))).toBeNull();
    expect(targetOf(payload(' 7'))).toBeNull();
    expect(targetOf(payload('7\n'))).toBeNull();
    expect(targetOf(payload('07'))?.prId).toBe(7);
  });

  it('reads a number as large as a number can be', () => {
    expect(targetOf(payload(Number.MAX_SAFE_INTEGER))?.prId).toBe(Number.MAX_SAFE_INTEGER);
    expect(targetOf(payload('9007199254740991'))?.prId).toBe(9007199254740991);
  });

  it('reads no number that is not one', () => {
    // A number written with a sign, in an exponent or with nothing at all
    // in front of the digits is not a number this app can read.
    for (const prId of ['0000', '+7', '1e2', [], [7]]) {
      expect(targetOf(payload(prId)), `${JSON.stringify(prId)} is not a number`).toBeNull();
    }
  });
});

describe('the sentences of the gate', () => {
  it('says what a hold says, when it is asked about a hold', () => {
    // The gate decides before it comes to these sentences, so a hold and a
    // clearance never reach them on their own. They are asked here, so that
    // the arms of the switch are held rather than read.
    expect(reasonOfUnknown({ kind: 'state', status: 'NEEDS_FIX', failures: [] })).toBe(REASON_MERGE_BLOCKED);
  });

  it('says what a clearance says, when it is asked about a clearance', () => {
    expect(reasonOfUnknown({ kind: 'state', status: 'READY_FOR_LEAD', failures: [] })).toBe(REASON_MERGE_CLEARED);
  });

  it('says what a check with gaps says, and holds nothing', () => {
    // The deterministic checks passed and an advisory one could not tell: the
    // gate holds nothing, and it is not a clearance either.
    const decision = decideMergeGate({
      kind: 'state',
      status: 'CHECKED_WITH_GAPS',
      failures: [],
    });

    expect(decision.outcome).toBe('unknown');
    expect(decision.blocks).toBe(false);
    expect(reasonOfUnknown({ kind: 'state', status: 'CHECKED_WITH_GAPS', failures: [] })).toBe(
      REASON_CHECKED_WITH_GAPS,
    );
  });

  it('refuses a status it does not know', () => {
    const read = {
      kind: 'state',
      status: 'A_STATUS_THAT_DOES_NOT_EXIST',
      failures: [],
    } as unknown as MergeGateRead;

    expect(() => reasonOfUnknown(read)).toThrow('does not know the status');
  });
});
