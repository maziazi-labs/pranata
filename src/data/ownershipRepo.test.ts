import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BugHistoryEntry } from '../core/riskRank';
import type { OwnershipRecord } from './ownershipRepo';

/**
 * A stand-in for `@forge/sql`.
 *
 * The engine is not re-implemented here: the test records the statements
 * and the values bound to them, and answers with rows the test prepared.
 * That is enough to check the things that can actually go wrong — a
 * statement that carries two statements, a read that has no limit, a value
 * that does not fit, and a store that cannot answer.
 *
 * The stand-in is strict on purpose:
 *
 * - a `SELECT` it has no answer for is an error, not an empty list, so a
 *   statement that is not the one the test meant is caught;
 * - the number of `?` in a statement has to be the number of values bound
 *   to it, so an off-by-one is caught here and not on the first install.
 */
const fake = vi.hoisted(() => {
  interface RecordedCall {
    query: string;
    params: unknown[];
  }

  type Answer = unknown[] | ((query: string, params: unknown[]) => unknown[]);

  const calls: RecordedCall[] = [];
  const answers = new Map<string, Answer>();
  const applied = new Set<string>();
  const enqueued = new Map<string, string>();
  const switches = {
    fail: false,
    failSchema: false,
    affectedRows: null as number | Record<string, number> | null,
    failOn: null as string | null,
  };

  /**
   * The number of rows a write changed.
   *
   * A runtime that reports a number reports it for the write it ran, so
   * the stand-in can answer one statement differently from another.
   */
  function affectedRowsFor(
    query: string,
    setting: number | Record<string, number> | null,
  ): number | null {
    if (setting === null) return null;
    if (typeof setting === 'number') return setting;
    for (const [word, count] of Object.entries(setting)) {
      if (query.includes(word)) return count;
    }
    return null;
  }

  /** The rows a statement is answered with, by a word of its text. */
  function answerFor(query: string, params: unknown[]): unknown[] {
    for (const [word, rows] of answers) {
      if (query.includes(word)) {
        return typeof rows === 'function' ? rows(query, params) : rows;
      }
    }
    throw new Error(`the stand-in has no answer for: ${query}`);
  }

  function statement(query: string, params: unknown[]) {
    return {
      query,
      bindParams(...bound: unknown[]) {
        return statement(query, bound);
      },
      async execute() {
        calls.push({ query, params });
        if (switches.fail) {
          throw new Error('the store cannot be reached');
        }
        const placeholders = query.split('?').length - 1;
        if (placeholders !== params.length) {
          throw new Error(
            `the statement has ${placeholders} placeholders and ${params.length} values`,
          );
        }
        if (switches.failOn !== null && query.includes(switches.failOn)) {
          throw new Error('the store refused this statement');
        }
        if (query.trimStart().startsWith('SELECT')) {
          return { rows: answerFor(query, params) };
        }
        const changed = affectedRowsFor(query, switches.affectedRows);
        if (changed !== null) {
          // The answer of a write: the number of rows it changed. A
          // runtime that hands a write back a list of rows has said
          // nothing about the count, and that is what the switch leaves.
          return { rows: { affectedRows: changed } };
        }
        return { rows: [] };
      },
    };
  }

  const sql = {
    prepare(query: string) {
      return statement(query, []);
    },
    async executeDDL(query: string) {
      calls.push({ query, params: [] });
      return { rows: [] };
    },
  };

  const migrationRunner = {
    enqueue(name: string, statementText: string) {
      enqueued.set(name, statementText);
      return migrationRunner;
    },
    async run(): Promise<string[]> {
      if (switches.failSchema) {
        throw new Error('the schema cannot be applied');
      }
      const appliedNow: string[] = [];
      for (const [name, statementText] of enqueued) {
        if (applied.has(name)) {
          continue;
        }
        applied.add(name);
        calls.push({ query: statementText, params: [] });
        appliedNow.push(name);
      }
      return appliedNow;
    },
  };

  return { calls, answers, applied, enqueued, switches, sql, migrationRunner };
});

vi.mock('@forge/sql', () => ({
  sql: fake.sql,
  default: fake.sql,
  migrationRunner: fake.migrationRunner,
}));

const PR_KEY = 'repo-uuid:42';
const MERGED_AT = new Date('2026-12-01T10:00:00.000Z');

/** A merged pull request, as the Trace index holds it. */
function ownership(overrides: Partial<OwnershipRecord> = {}) {
  return {
    prKey: PR_KEY,
    authorId: 'author-1',
    reviewerId: 'reviewer-1',
    jiraKeys: ['PROJ-114'],
    mergedAt: MERGED_AT,
    summary: 'Adds the timezone handling to the invoice export.',
    files: ['src/core/invoice.ts', 'tests/invoice.test.ts'],
    ...overrides,
  };
}

/** The calls the module made, in order. */
function calls() {
  return fake.calls;
}

/**
 * The rows the stand-in answers a read with.
 *
 * A function is answered with the statement's own text and the values bound
 * to it, which is how a test says "the engine filters this one" without
 * restating the SQL in the stand-in.
 */
function answer(
  fragment: string,
  rows: unknown[] | ((query: string, params: unknown[]) => unknown[]),
) {
  fake.answers.set(fragment, rows);
}

/** The counts of the trail of one pull request. */
function answerTrailCounts() {
  answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
  answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 3 }]);
  answer('FROM delivery_event WHERE pr_key = ?', [{ total: 2 }]);
}

/** The counts of the trail of one repository. */
function answerRepositoryCounts() {
  answer('FROM pr_ownership WHERE pr_key LIKE ?', [{ total: 4 }]);
  answer('FROM pr_ownership_file WHERE pr_key LIKE ?', [{ total: 5 }]);
  answer('FROM delivery_event WHERE pr_key LIKE ?', [{ total: 6 }]);
}

/** The counts of the whole installation. */
function answerInstallationCounts() {
  answer('FROM pr_ownership WHERE pr_key IS NOT NULL', [{ total: 8 }]);
  answer('FROM pr_ownership_file WHERE pr_key IS NOT NULL', [{ total: 9 }]);
  answer('FROM delivery_event WHERE pr_key IS NOT NULL', [{ total: 10 }]);
  answer('FROM file_bug_history WHERE file_path IS NOT NULL', [{ total: 11 }]);
}

beforeEach(() => {
  // Every test gets a fresh module, so that the module's memory of having
  // applied the schema does not leak from one test into the next.
  vi.resetModules();
  fake.calls.length = 0;
  fake.answers.clear();
  fake.applied.clear();
  fake.enqueued.clear();
  fake.switches.fail = false;
  fake.switches.failSchema = false;
  fake.switches.affectedRows = null;
  fake.switches.failOn = null;
});

describe('the statements of the repository', () => {
  it('holds one statement per query', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());
    await repo.recordDeliveryEvent({
      prKey: PR_KEY,
      eventType: 'CHECK_PASS',
      actorId: 'author-1',
      occurredAt: MERGED_AT,
      detail: '{}',
    });

    for (const call of calls()) {
      const parts = call.query
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      expect(parts).toHaveLength(1);
    }
  });

  it('never declares a foreign key', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    for (const call of calls()) {
      expect(call.query.toUpperCase()).not.toContain('FOREIGN KEY');
      expect(call.query.toUpperCase()).not.toContain('REFERENCES');
    }
  });

  it('applies the schema before the first statement of the invocation', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    const firstWrite = calls().findIndex((call) => call.query.includes('INSERT INTO pr_ownership'));
    const schema = calls().findIndex((call) => call.query.includes('CREATE TABLE'));
    expect(schema).toBeGreaterThanOrEqual(0);
    expect(schema).toBeLessThan(firstWrite);
  });
});

describe('saveOwnership', () => {
  it('writes the pull request and one row per changed file', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    const ownershipRow = calls().find((call) => call.query.includes('INSERT INTO pr_ownership'));
    expect(ownershipRow?.params).toEqual([
      PR_KEY,
      'author-1',
      'reviewer-1',
      'PROJ-114',
      '2026-12-01 10:00:00',
      'Adds the timezone handling to the invoice export.',
    ]);

    const fileRows = calls().find((call) => call.query.includes('INSERT INTO pr_ownership_file'));
    expect(fileRows?.params).toEqual([
      PR_KEY,
      'src/core/invoice.ts',
      'src/core',
      PR_KEY,
      'tests/invoice.test.ts',
      'tests',
    ]);
  });

  it('writes a reviewer that was never there as nothing', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership({ reviewerId: null }));

    const ownershipRow = calls().find((call) => call.query.includes('INSERT INTO pr_ownership'));
    expect(ownershipRow?.params[2]).toBeNull();
  });

  it('updates a pull request that is already there instead of failing', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    const ownershipRow = calls().find((call) => call.query.includes('INSERT INTO pr_ownership'));
    expect(ownershipRow?.query).toContain('ON DUPLICATE KEY UPDATE');
  });

  it('updates a file that is already there instead of failing', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    // The file table has a primary key of the pull request and the file,
    // so a plain insert would fail the second time the same pull request
    // is recorded.
    const fileRow = calls().find((call) => call.query.includes('INSERT INTO pr_ownership_file'));
    expect(fileRow?.query).toContain('ON DUPLICATE KEY UPDATE');
  });

  it('removes the files of the pull request before it writes the new ones', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership());

    // A pull request that changed fewer files the second time must not
    // keep the files it no longer has.
    const deleteCall = calls().findIndex(
      (call) => call.query.includes('DELETE FROM pr_ownership_file'),
    );
    const insertCall = calls().findIndex((call) =>
      call.query.includes('INSERT INTO pr_ownership_file'),
    );
    expect(deleteCall).toBeGreaterThanOrEqual(0);
    expect(deleteCall).toBeLessThan(insertCall);
  });

  it('writes the path of a file the way every module spells it', async () => {
    const repo = await import('./ownershipRepo');

    await repo.saveOwnership(ownership({ files: ['./src/core/invoice.ts'] }));

    const fileRows = calls().find((call) => call.query.includes('INSERT INTO pr_ownership_file'));
    expect(fileRows?.params[1]).toBe('src/core/invoice.ts');
  });

  it('refuses a row that would be larger than a kilobyte', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.saveOwnership(ownership({ summary: 'x'.repeat(1200) })),
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(calls().some((call) => call.query.includes('INSERT INTO pr_ownership'))).toBe(false);
  });

  it('refuses a summary that does not fit its column, even when the row is small enough', async () => {
    const repo = await import('./ownershipRepo');

    // The column holds 512 characters. The row as a whole is still under a
    // kilobyte, so only the width of the column can catch this one.
    await expect(
      repo.saveOwnership(ownership({ summary: 'x'.repeat(600) })),
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(calls().some((call) => call.query.includes('INSERT INTO pr_ownership'))).toBe(false);
  });

  it('refuses a changed file whose path does not fit its column', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.saveOwnership(ownership({ files: [`src/${'x'.repeat(600)}.ts`] })),
    ).rejects.toMatchObject({ code: 'too-large' });
  });

  it('refuses a pull request that changed more files than the row can carry', async () => {
    const repo = await import('./ownershipRepo');

    const files = Array.from({ length: 501 }, (_unused, index) => `src/file-${index}.ts`);
    await expect(repo.saveOwnership(ownership({ files }))).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('splits a long list of files into statements of a bounded size', async () => {
    const repo = await import('./ownershipRepo');

    const files = Array.from({ length: 250 }, (_unused, index) => `src/file-${index}.ts`);
    await repo.saveOwnership(ownership({ files }));

    const fileStatements = calls().filter((call) =>
      call.query.includes('INSERT INTO pr_ownership_file'),
    );
    expect(fileStatements).toHaveLength(3);
    expect(fileStatements[0]?.params).toHaveLength(300);
    expect(fileStatements[2]?.params).toHaveLength(150);
  });
});

describe('deleteOwnership', () => {
  it('removes the files before the pull request', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);

    await repo.deleteOwnership(PR_KEY);

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    expect(deletes).toHaveLength(2);
    expect(deletes[0]?.query).toContain('pr_ownership_file');
    expect(deletes[1]?.query).toContain('pr_ownership');
    expect(deletes[0]?.params).toEqual([PR_KEY]);
  });

  it('says how many rows it removed', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);

    const removed = await repo.deleteOwnership(PR_KEY);

    expect(removed).toEqual({
      removed: { prOwnership: 1, prOwnershipFile: 2, deliveryEvent: 0, fileBugHistory: 0 },
      failed: [],
    });
  });

  it('prefers the number of the engine when the engine reports one', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);
    fake.switches.affectedRows = 7;

    const removed = await repo.deleteOwnership(PR_KEY);

    expect(removed.removed).toEqual({
      prOwnership: 7,
      prOwnershipFile: 7,
      deliveryEvent: 0,
      fileBugHistory: 0,
    });
  });

  it('takes the count of the rows it is about to remove, with the name of the pull request', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);

    await repo.deleteOwnership(PR_KEY);

    // The count is a statement of its own, and it names the pull request
    // exactly as the delete does.
    const counts = calls().filter((call) => call.query.startsWith('SELECT COUNT(*)'));
    expect(counts.map((call) => call.query)).toEqual([
      'SELECT COUNT(*) AS total FROM pr_ownership_file WHERE pr_key = ?',
      'SELECT COUNT(*) AS total FROM pr_ownership WHERE pr_key = ?',
    ]);
    for (const call of counts) {
      expect(call.params).toEqual([PR_KEY]);
    }
  });

  it('says what could not be removed, instead of hiding it behind a failure', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);
    fake.switches.failOn = 'DELETE FROM pr_ownership WHERE';

    const removed = await repo.deleteOwnership(PR_KEY);

    // The files went, the pull request did not, and the answer says so.
    expect(removed.removed.prOwnershipFile).toBe(2);
    expect(removed.removed.prOwnership).toBe(0);
    expect(removed.failed).toHaveLength(1);
    expect(removed.failed[0]).toContain('the pull request repo-uuid:42');
  });

  it('removes nothing when the count could not be read, and says so', async () => {
    const repo = await import('./ownershipRepo');
    answer('FROM pr_ownership WHERE pr_key = ?', [{ total: 1 }]);
    answer('FROM pr_ownership_file WHERE pr_key = ?', [{ total: 2 }]);
    fake.switches.failOn = 'SELECT COUNT(*)';

    const removed = await repo.deleteOwnership(PR_KEY);

    // The count is what the answer is built on. Without it the delete
    // does not run at all, so no row is removed — and the answer says
    // that it could not be removed rather than reporting a count of zero.
    expect(calls().some((call) => call.query.startsWith('DELETE FROM'))).toBe(false);
    expect(removed.removed).toEqual({
      prOwnership: 0,
      prOwnershipFile: 0,
      deliveryEvent: 0,
      fileBugHistory: 0,
    });
    expect(removed.failed).toHaveLength(2);
    expect(removed.failed[0]).toContain('the files of repo-uuid:42');
  });
});

describe('deleteTrailOfPullRequest', () => {
  it('removes the row, the files and the decisions of the pull request', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();

    await repo.deleteTrailOfPullRequest(PR_KEY);

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    expect(deletes.map((call) => call.query)).toEqual([
      'DELETE FROM pr_ownership_file WHERE pr_key = ?',
      'DELETE FROM pr_ownership WHERE pr_key = ?',
      'DELETE FROM delivery_event WHERE pr_key = ?',
    ]);
    // Every delete names the pull request and nothing else: the predicate
    // is an exact match on the key of the pull request that was named.
    for (const call of deletes) {
      expect(call.params).toEqual([PR_KEY]);
    }
  });

  it('leaves the counter of the files alone, because it belongs to the file', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();

    await repo.deleteTrailOfPullRequest(PR_KEY);

    // The rows of the bug history are keyed by the path of a file and
    // their count is a total over every pull request that ever touched
    // that file, so they cannot be split between the pull requests that
    // filled them. The table itself is still created — the schema is
    // applied by every write — but nothing of it is read or removed.
    const touches = calls().filter((call) => !call.query.includes('CREATE TABLE'));
    expect(touches.some((call) => call.query.includes('file_bug_history'))).toBe(false);
  });

  it('says how many rows it removed', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();

    const removed = await repo.deleteTrailOfPullRequest(PR_KEY);

    expect(removed).toEqual({
      removed: {
        prOwnership: 1,
        prOwnershipFile: 3,
        deliveryEvent: 2,
        fileBugHistory: 0,
      },
      failed: [],
    });
  });

  it('takes the count of the rows it is about to remove, with the name of the pull request', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();

    await repo.deleteTrailOfPullRequest(PR_KEY);

    const counts = calls().filter((call) => call.query.startsWith('SELECT COUNT(*)'));
    expect(counts.map((call) => call.query)).toEqual([
      'SELECT COUNT(*) AS total FROM pr_ownership_file WHERE pr_key = ?',
      'SELECT COUNT(*) AS total FROM pr_ownership WHERE pr_key = ?',
      'SELECT COUNT(*) AS total FROM delivery_event WHERE pr_key = ?',
    ]);
    for (const call of counts) {
      expect(call.params).toEqual([PR_KEY]);
    }
  });

  it('says what could not be removed, and what was removed all the same', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();
    fake.switches.failOn = 'DELETE FROM delivery_event';

    const removed = await repo.deleteTrailOfPullRequest(PR_KEY);

    // The engine has no transaction that spans the tables, so the rows
    // that went are gone and the ones that stayed are named.
    expect(removed.removed.prOwnership).toBe(1);
    expect(removed.removed.prOwnershipFile).toBe(3);
    expect(removed.removed.deliveryEvent).toBe(0);
    expect(removed.failed).toHaveLength(1);
    expect(removed.failed[0]).toContain('the decisions of repo-uuid:42');
  });
});

describe('deleteTrailOfRepository', () => {
  it('removes the rows of one repository and no other', async () => {
    const repo = await import('./ownershipRepo');
    answerRepositoryCounts();

    await repo.deleteTrailOfRepository('repo-uuid');

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    expect(deletes.map((call) => call.query)).toEqual([
      'DELETE FROM pr_ownership_file WHERE pr_key LIKE ?',
      'DELETE FROM pr_ownership WHERE pr_key LIKE ?',
      'DELETE FROM delivery_event WHERE pr_key LIKE ?',
    ]);
    // The pattern names the rows of one repository: the uuid of that
    // repository and a colon. The rows of another repository begin with
    // another uuid, so they are not named.
    for (const call of deletes) {
      expect(call.params).toEqual(['repo-uuid:%']);
    }
  });

  it('leaves the counter of the files alone, because it belongs to the file', async () => {
    const repo = await import('./ownershipRepo');
    answerRepositoryCounts();

    await repo.deleteTrailOfRepository('repo-uuid');

    const touches = calls().filter((call) => !call.query.includes('CREATE TABLE'));
    expect(touches.some((call) => call.query.includes('file_bug_history'))).toBe(false);
  });

  it('says how many rows it removed', async () => {
    const repo = await import('./ownershipRepo');
    answerRepositoryCounts();

    const removed = await repo.deleteTrailOfRepository('repo-uuid');

    expect(removed).toEqual({
      removed: {
        prOwnership: 4,
        prOwnershipFile: 5,
        deliveryEvent: 6,
        fileBugHistory: 0,
      },
      failed: [],
    });
  });

  it('takes the count of the rows it is about to remove, with the name of the repository', async () => {
    const repo = await import('./ownershipRepo');
    answerRepositoryCounts();

    await repo.deleteTrailOfRepository('repo-uuid');

    const counts = calls().filter((call) => call.query.startsWith('SELECT COUNT(*)'));
    expect(counts.map((call) => call.query)).toEqual([
      'SELECT COUNT(*) AS total FROM pr_ownership_file WHERE pr_key LIKE ?',
      'SELECT COUNT(*) AS total FROM pr_ownership WHERE pr_key LIKE ?',
      'SELECT COUNT(*) AS total FROM delivery_event WHERE pr_key LIKE ?',
    ]);
    for (const call of counts) {
      expect(call.params).toEqual(['repo-uuid:%']);
    }
  });

  it('takes the braces off the uuid the platform spells', async () => {
    const repo = await import('./ownershipRepo');
    answerRepositoryCounts();

    await repo.deleteTrailOfRepository('{repo-uuid}');

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    for (const call of deletes) {
      expect(call.params).toEqual(['repo-uuid:%']);
    }
  });

  it('refuses a uuid that carries a wildcard', async () => {
    const repo = await import('./ownershipRepo');

    await expect(repo.deleteTrailOfRepository('repo_uuid')).rejects.toThrow(/wildcard/);
    expect(calls().filter((call) => call.query.startsWith('DELETE FROM'))).toHaveLength(0);
  });

  it('refuses a uuid that carries a colon, which would reach past the repository', async () => {
    const repo = await import('./ownershipRepo');

    await expect(repo.deleteTrailOfRepository('repo:uuid')).rejects.toThrow(/wildcard|colon/);
    expect(calls().filter((call) => call.query.startsWith('DELETE FROM'))).toHaveLength(0);
  });

  it('refuses a uuid that still carries braces after the braces are taken off', async () => {
    const repo = await import('./ownershipRepo');

    // The braces are taken off once. A uuid that carries them twice is
    // not a uuid the platform spells, and unwrapping it again would name
    // rows that are not there.
    await expect(repo.deleteTrailOfRepository('{{repo-uuid}}')).rejects.toThrow(
      /cannot carry braces/,
    );
    expect(calls().filter((call) => call.query.startsWith('DELETE FROM'))).toHaveLength(0);
  });
});

describe('deleteTrailOfInstallation', () => {
  it('removes every row of every table', async () => {
    const repo = await import('./ownershipRepo');
    answerInstallationCounts();

    await repo.deleteTrailOfInstallation();

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    expect(deletes.map((call) => call.query)).toEqual([
      'DELETE FROM pr_ownership_file',
      'DELETE FROM pr_ownership',
      'DELETE FROM delivery_event',
      'DELETE FROM file_bug_history',
    ]);
  });

  it('says how many rows it removed', async () => {
    const repo = await import('./ownershipRepo');
    answerInstallationCounts();

    const removed = await repo.deleteTrailOfInstallation();

    expect(removed).toEqual({
      removed: {
        prOwnership: 8,
        prOwnershipFile: 9,
        deliveryEvent: 10,
        fileBugHistory: 11,
      },
      failed: [],
    });
  });

  it('takes the count of every table before it removes it', async () => {
    const repo = await import('./ownershipRepo');
    answerInstallationCounts();

    await repo.deleteTrailOfInstallation();

    const counts = calls().filter((call) => call.query.startsWith('SELECT COUNT(*)'));
    expect(counts.map((call) => call.query)).toEqual([
      'SELECT COUNT(*) AS total FROM pr_ownership_file WHERE pr_key IS NOT NULL',
      'SELECT COUNT(*) AS total FROM pr_ownership WHERE pr_key IS NOT NULL',
      'SELECT COUNT(*) AS total FROM delivery_event WHERE pr_key IS NOT NULL',
      'SELECT COUNT(*) AS total FROM file_bug_history WHERE file_path IS NOT NULL',
    ]);

    // The count of a table is what the answer of that table is built on,
    // so it is taken before the delete of it: a count taken afterwards
    // would report the rows that were already gone.
    const order = calls()
      .filter(
        (call) =>
          call.query.startsWith('SELECT COUNT(*)') || call.query.startsWith('DELETE FROM'),
      )
      .map((call) => (call.query.startsWith('SELECT') ? 'count' : 'delete'));
    expect(order).toEqual([
      'count',
      'delete',
      'count',
      'delete',
      'count',
      'delete',
      'count',
      'delete',
    ]);
  });

  it('says what could not be removed, and what was removed all the same', async () => {
    const repo = await import('./ownershipRepo');
    answerInstallationCounts();
    fake.switches.failOn = 'DELETE FROM file_bug_history';

    const removed = await repo.deleteTrailOfInstallation();

    expect(removed.removed.fileBugHistory).toBe(0);
    expect(removed.removed.prOwnership).toBe(8);
    expect(removed.failed).toHaveLength(1);
    expect(removed.failed[0]).toContain('the bug history of the installation');
  });
});

describe('the number of the engine', () => {
  it('is used per statement, when the engine reports one for each of them', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();
    fake.switches.affectedRows = {
      'FROM pr_ownership_file': 5,
      'FROM pr_ownership WHERE': 3,
      'FROM delivery_event': 2,
    };

    const removed = await repo.deleteTrailOfPullRequest(PR_KEY);

    // The number of the engine is preferred over the count that was taken
    // before the delete, table by table.
    expect(removed.removed).toEqual({
      prOwnership: 3,
      prOwnershipFile: 5,
      deliveryEvent: 2,
      fileBugHistory: 0,
    });
  });

  it('is not invented when the engine reports nothing', async () => {
    const repo = await import('./ownershipRepo');
    answerTrailCounts();

    const removed = await repo.deleteTrailOfPullRequest(PR_KEY);

    // The count taken before the delete is the number that is reported.
    expect(removed.removed.prOwnership).toBe(1);
    expect(removed.removed.prOwnershipFile).toBe(3);
    expect(removed.removed.deliveryEvent).toBe(2);
  });
});

describe('recordDeliveryEvent', () => {
  it('writes one row', async () => {
    const repo = await import('./ownershipRepo');

    await repo.recordDeliveryEvent({
      prKey: PR_KEY,
      eventType: 'SENT_TO_LEAD',
      actorId: 'author-1',
      occurredAt: MERGED_AT,
      detail: '{"reason":"two checks could not run"}',
    });

    const row = calls().find((call) => call.query.includes('INSERT INTO delivery_event'));
    expect(row?.params).toEqual([
      PR_KEY,
      'SENT_TO_LEAD',
      'author-1',
      '2026-12-01 10:00:00.000',
      '{"reason":"two checks could not run"}',
    ]);
  });

  it('writes the instant with the thousandth of a second', async () => {
    const repo = await import('./ownershipRepo');

    await repo.recordDeliveryEvent({
      prKey: PR_KEY,
      eventType: 'SENT_TO_LEAD',
      actorId: 'author-1',
      occurredAt: new Date('2026-12-01T10:00:00.123Z'),
      detail: '{}',
    });

    // Two decisions taken in the same second are two decisions, so the
    // instant that is written has to tell them apart.
    const row = calls().find((call) => call.query.includes('INSERT INTO delivery_event'));
    expect(row?.params).toContain('2026-12-01 10:00:00.123');
  });

  it('writes the same decision twice as one decision', async () => {
    const repo = await import('./ownershipRepo');

    await repo.recordDeliveryEvent({
      prKey: PR_KEY,
      eventType: 'SENT_TO_LEAD',
      actorId: 'author-1',
      occurredAt: MERGED_AT,
      detail: '{}',
    });

    // A trigger that is retried must not count the same decision twice.
    const row = calls().find((call) => call.query.includes('INSERT INTO delivery_event'));
    expect(row?.query).toContain('ON DUPLICATE KEY UPDATE');
  });

  it('refuses a decision the app never records', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.recordDeliveryEvent({
        prKey: PR_KEY,
        eventType: 'SHIPPED' as never,
        actorId: 'author-1',
        occurredAt: MERGED_AT,
        detail: '{}',
      }),
    ).rejects.toMatchObject({ code: 'refused' });
  });

  it('refuses a detail that does not fit', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.recordDeliveryEvent({
        prKey: PR_KEY,
        eventType: 'CHECK_PASS',
        actorId: 'author-1',
        occurredAt: MERGED_AT,
        detail: 'x'.repeat(2000),
      }),
    ).rejects.toMatchObject({ code: 'too-large' });
  });

  it('refuses a detail that is not a JSON object', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.recordDeliveryEvent({
        prKey: PR_KEY,
        eventType: 'CHECK_PASS',
        actorId: 'author-1',
        occurredAt: MERGED_AT,
        detail: 'two checks could not run',
      }),
    ).rejects.toMatchObject({ code: 'refused' });
    expect(calls().some((call) => call.query.includes('INSERT INTO delivery_event'))).toBe(false);
  });

  it('refuses an instant that is not an instant', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.recordDeliveryEvent({
        prKey: PR_KEY,
        eventType: 'CHECK_PASS',
        actorId: 'author-1',
        occurredAt: new Date('not a day'),
        detail: '{}',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('upsertFileBugHistory', () => {
  it('adds to the count of the file and keeps the newest bug', async () => {
    const repo = await import('./ownershipRepo');

    await repo.upsertFileBugHistory([
      {
        filePath: 'src/core/invoice.ts',
        bugCountDelta: 1,
        lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
        lastPrKey: PR_KEY,
      },
    ]);

    const row = calls().find((call) => call.query.includes('INSERT INTO file_bug_history'));
    expect(row?.query).toContain('ON DUPLICATE KEY UPDATE');
    expect(row?.query).toContain('bug_count = bug_count + VALUES(bug_count)');
    expect(row?.query).toContain('GREATEST(');
    expect(row?.params).toEqual([
      'src/core/invoice.ts',
      1,
      '2026-11-30 08:00:00',
      PR_KEY,
    ]);
  });

  it('keeps the pull request of the newest bug with the date of the newest bug', async () => {
    const repo = await import('./ownershipRepo');

    await repo.upsertFileBugHistory([
      {
        filePath: 'src/core/invoice.ts',
        bugCountDelta: 1,
        lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
        lastPrKey: PR_KEY,
      },
    ]);

    // A row that carries yesterday's date and last week's pull request
    // says the wrong thing about both, so the key follows the date.
    const row = calls().find((call) => call.query.includes('INSERT INTO file_bug_history'));
    expect(row?.query).toContain(
      'last_pr_key = IF(VALUES(last_bug_at) >= COALESCE(last_bug_at, VALUES(last_bug_at)), VALUES(last_pr_key), last_pr_key)',
    );
  });

  it('writes the path of the file the way every module spells it', async () => {
    const repo = await import('./ownershipRepo');

    await repo.upsertFileBugHistory([
      {
        filePath: './src/core/invoice.ts',
        bugCountDelta: 1,
        lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
        lastPrKey: PR_KEY,
      },
    ]);

    // One file is one row: the same file under two spellings would be two
    // rows, and the ranking would add their counts.
    const row = calls().find((call) => call.query.includes('INSERT INTO file_bug_history'));
    expect(row?.params[0]).toBe('src/core/invoice.ts');
  });

  it('writes one statement for many files', async () => {
    const repo = await import('./ownershipRepo');

    const entries = Array.from({ length: 150 }, (_unused, index) => ({
      filePath: `src/file-${index}.ts`,
      bugCountDelta: 1,
      lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
      lastPrKey: PR_KEY,
    }));
    await repo.upsertFileBugHistory(entries);

    const statements = calls().filter((call) => call.query.includes('INSERT INTO file_bug_history'));
    expect(statements).toHaveLength(2);
    expect(statements[0]?.params).toHaveLength(400);
    expect(statements[1]?.params).toHaveLength(200);
  });

  it('refuses a number of bugs that is not a whole number', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.upsertFileBugHistory([
        {
          filePath: 'src/core/invoice.ts',
          bugCountDelta: 1.5,
          lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
          lastPrKey: PR_KEY,
        },
      ]),
    ).rejects.toMatchObject({ code: 'refused' });
  });

  it('writes nothing when there is nothing to write', async () => {
    const repo = await import('./ownershipRepo');

    await repo.upsertFileBugHistory([]);

    expect(calls().some((call) => call.query.includes('file_bug_history'))).toBe(false);
  });
});

describe('readOwnershipFilesByPrKey', () => {
  it('reads the files of the pull request by its key', async () => {
    answer('SELECT file_path', [
      { file_path: 'src/core/invoice.ts' },
      { file_path: 'src/core/ledger.ts' },
    ]);
    const repo = await import('./ownershipRepo');

    const files = await repo.readOwnershipFilesByPrKey('repo-uuid:41', 10);

    expect(files).toEqual(['src/core/invoice.ts', 'src/core/ledger.ts']);
    const statement = calls().find((call) => call.query.includes('SELECT file_path'));
    expect(statement?.query).toContain('FROM pr_ownership_file');
    expect(statement?.query).toContain('WHERE pr_key = ?');
    expect(statement?.params).toEqual(['repo-uuid:41', 10]);
  });

  it('is empty for a pull request that was never recorded', async () => {
    answer('SELECT file_path', []);
    const repo = await import('./ownershipRepo');

    expect(await repo.readOwnershipFilesByPrKey('repo-uuid:41', 10)).toEqual([]);
  });
});

describe('readBugHistory', () => {
  it('reads the history of the files it is given', async () => {
    answer('FROM file_bug_history', [
      {
        file_path: 'src/core/invoice.ts',
        bug_count: 3,
        last_bug_at: '2026-11-30 08:00:00',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const history = await repo.readBugHistory(['src/core/invoice.ts']);

    expect(history).toEqual<BugHistoryEntry[]>([
      {
        path: 'src/core/invoice.ts',
        bugCount: 3,
        lastBugAt: '2026-11-30T08:00:00.000Z',
      },
    ]);
    const statement = calls().find((call) => call.query.includes('FROM file_bug_history'));
    expect(statement?.query).toContain('WHERE file_path IN (?)');
    expect(statement?.params).toEqual(['src/core/invoice.ts']);
  });

  it('reads the path the way every module spells it', async () => {
    answer('FROM file_bug_history', []);
    const repo = await import('./ownershipRepo');

    await repo.readBugHistory(['./src/core/invoice.ts']);

    const statement = calls().find((call) => call.query.includes('FROM file_bug_history'));
    expect(statement?.params).toEqual(['src/core/invoice.ts']);
  });

  it('reads a count that came as a string', async () => {
    // A `BIGINT` may come back as a number or as a string, depending on
    // the driver. The count is a count either way.
    answer('FROM file_bug_history', [
      {
        file_path: 'src/core/invoice.ts',
        bug_count: '3',
        last_bug_at: null,
      },
    ]);
    const repo = await import('./ownershipRepo');

    const history = await repo.readBugHistory(['src/core/invoice.ts']);

    expect(history[0]?.bugCount).toBe(3);
    expect(history[0]?.lastBugAt).toBeNull();
  });

  it('is empty when nothing has been blamed', async () => {
    answer('FROM file_bug_history', []);
    const repo = await import('./ownershipRepo');

    expect(await repo.readBugHistory(['src/core/invoice.ts'])).toEqual([]);
  });

  it('asks for nothing when it is given nothing', async () => {
    const repo = await import('./ownershipRepo');

    expect(await repo.readBugHistory([])).toEqual([]);
    expect(calls()).toHaveLength(0);
  });

  it('refuses a row that does not make sense', async () => {
    answer('FROM file_bug_history', [{ file_path: 'src/a.ts', bug_count: 'three' }]);
    const repo = await import('./ownershipRepo');

    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({ code: 'invalid' });
  });

  it('answers one pull request once, however many files it touched', async () => {
    // A pull request that touched twelve files came back twelve times, and
    // the ten rows the limit allows were one pull request: the ranking saw
    // a fraction of the candidates that existed. The statement groups the
    // rows by the pull request, and the answer is read again so that a row
    // that names a pull request already in the list is not a second one.
    const row = {
      pr_key: PR_KEY,
      author_id: 'author-1',
      reviewer_id: null,
      jira_keys: 'PROJ-114',
      merged_at: '2026-11-30 08:00:00',
      summary: 'Adds the timezone handling.',
    };
    const other = {
      pr_key: 'repo-uuid-1:7',
      author_id: 'author-2',
      reviewer_id: null,
      jira_keys: 'PROJ-120',
      merged_at: '2026-11-29 08:00:00',
      summary: 'Fixes the billing total.',
    };
    answer('JOIN pr_ownership', [row, ...Array.from({ length: 11 }, () => row), other]);
    const repo = await import('./ownershipRepo');

    const candidates = await repo.topBugAttribution({
      paths: ['src/core/invoice.ts'],
      modulePrefixes: [],
    });

    expect(candidates.map((candidate) => candidate.prKey)).toEqual([PR_KEY, 'repo-uuid-1:7']);

    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('GROUP BY o.pr_key');
  });

  it('refuses a row whose date cannot be read, rather than repairing it', async () => {
    answer('FROM file_bug_history', [
      {
        file_path: 'src/a.ts',
        bug_count: 3,
        last_bug_at: 'the day before yesterday',
      },
    ]);
    const repo = await import('./ownershipRepo');

    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({ code: 'invalid' });
  });

  it('reads the paths in statements of a bounded size', async () => {
    answer('FROM file_bug_history', []);
    const repo = await import('./ownershipRepo');

    const paths = Array.from({ length: 250 }, (_unused, index) => `src/file-${index}.ts`);
    await repo.readBugHistory(paths);

    const statements = calls().filter((call) => call.query.includes('FROM file_bug_history'));
    expect(statements).toHaveLength(3);
    expect(statements[0]?.params).toHaveLength(100);
    expect(statements[2]?.params).toHaveLength(50);
  });
});

describe('topBugAttribution', () => {
  it('stops at ten rows and reads the pull requests that touched the files', async () => {
    answer('JOIN pr_ownership', [
      {
        pr_key: PR_KEY,
        author_id: 'author-1',
        reviewer_id: null,
        jira_keys: 'PROJ-114,PROJ-120',
        merged_at: '2026-11-30 08:00:00',
        summary: 'Adds the timezone handling.',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const candidates = await repo.topBugAttribution({
      paths: ['src/core/invoice.ts'],
      modulePrefixes: ['src/core'],
    });

    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('LIMIT 10');
    expect(statement?.query).toContain('f.file_path IN (?) OR f.module_prefix IN (?)');
    expect(statement?.params).toEqual(['src/core/invoice.ts', 'src/core']);
    expect(candidates).toEqual([
      {
        prKey: PR_KEY,
        authorId: 'author-1',
        reviewerId: null,
        jiraKeys: ['PROJ-114', 'PROJ-120'],
        mergedAt: '2026-11-30T08:00:00.000Z',
        summary: 'Adds the timezone handling.',
      },
    ]);
  });

  it('answers a pull request lookup with its own repository only', async () => {
    // Two repositories have touched the same module, `src/api`. The stand-in
    // answers as the engine would: when the statement binds a `pr_key LIKE`
    // pattern, only the rows whose key matches it come back; a statement
    // without one is answered across the whole table.
    const rows = [
      {
        pr_key: 'repo-a-uuid:42',
        author_id: 'author-a',
        reviewer_id: 'reviewer-a',
        jira_keys: 'PROJ-114',
        merged_at: '2026-12-01 10:00:00',
        summary: 'Changes the handler in repository A.',
      },
      {
        pr_key: 'repo-b-uuid:7',
        author_id: 'author-b',
        reviewer_id: null,
        jira_keys: 'PROJ-900',
        merged_at: '2026-11-30 09:00:00',
        summary: 'Changes the handler in repository B.',
      },
    ];
    answer('JOIN pr_ownership', (query: string, params: unknown[]) => {
      const pattern = params.find(
        (param): param is string => typeof param === 'string' && param.endsWith(':%'),
      );
      return pattern === undefined
        ? rows
        : rows.filter((row) => row.pr_key.startsWith(pattern.slice(0, -1)));
    });
    const repo = await import('./ownershipRepo');

    const candidates = await repo.topBugAttribution({
      paths: ['src/api/handler.ts'],
      modulePrefixes: ['src/api'],
      repoUuid: 'repo-a-uuid',
    });

    // Measured before the predicate: the same answer carried both rows —
    // two candidates, one of them the pull request of repository B, which
    // is the leak. The lookup is scoped to repository A, so only its row
    // may come back, and the row of A is still found.
    expect(candidates.map((candidate) => candidate.prKey)).toEqual(['repo-a-uuid:42']);
    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('f.pr_key LIKE ?');
    expect(statement?.params).toEqual(['src/api/handler.ts', 'src/api', 'repo-a-uuid:%']);
  });

  it('is empty when the file has never been touched', async () => {
    answer('JOIN pr_ownership', []);
    const repo = await import('./ownershipRepo');

    expect(
      await repo.topBugAttribution({ paths: ['src/core/invoice.ts'], modulePrefixes: [] }),
    ).toEqual([]);
  });

  it('leaves the list that is empty out of the statement', async () => {
    answer('JOIN pr_ownership', []);
    const repo = await import('./ownershipRepo');

    // A bug report that names only files is an ordinary report. An
    // `IN ()` with nothing in it is not a statement the engine can run,
    // and the lookup would read as "the store is down".
    await repo.topBugAttribution({ paths: ['src/core/invoice.ts'], modulePrefixes: [] });

    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('f.file_path IN (?)');
    expect(statement?.query).not.toContain('IN ()');
    expect(statement?.query).not.toContain('module_prefix');
    expect(statement?.params).toEqual(['src/core/invoice.ts']);
  });

  it('looks for the modules alone when the report names no file', async () => {
    answer('JOIN pr_ownership', []);
    const repo = await import('./ownershipRepo');

    await repo.topBugAttribution({ paths: [], modulePrefixes: ['src/core'] });

    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('f.module_prefix IN (?)');
    expect(statement?.query).not.toContain('IN ()');
    expect(statement?.params).toEqual(['src/core']);
  });

  it('refuses a lookup that names more files than it may', async () => {
    const repo = await import('./ownershipRepo');

    const paths = Array.from({ length: 101 }, (_unused, index) => `src/file-${index}.ts`);
    await expect(
      repo.topBugAttribution({ paths, modulePrefixes: [] }),
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(calls()).toHaveLength(0);
  });

  it('refuses a lookup that names more modules than it may', async () => {
    const repo = await import('./ownershipRepo');

    const modulePrefixes = Array.from(
      { length: 101 },
      (_unused, index) => `src/module-${index}`,
    );
    await expect(
      repo.topBugAttribution({ paths: [], modulePrefixes }),
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(calls()).toHaveLength(0);
  });

  it('asks for nothing when it is given nothing', async () => {
    const repo = await import('./ownershipRepo');

    expect(
      await repo.topBugAttribution({ paths: [], modulePrefixes: [] }),
    ).toEqual([]);
    expect(calls()).toHaveLength(0);
  });

  it('refuses a row whose date cannot be read, rather than repairing it', async () => {
    answer('JOIN pr_ownership', [
      {
        pr_key: PR_KEY,
        author_id: 'author-1',
        reviewer_id: null,
        jira_keys: 'PROJ-114',
        merged_at: 'the day before yesterday',
        summary: 'Adds the timezone handling.',
      },
    ]);
    const repo = await import('./ownershipRepo');

    await expect(
      repo.topBugAttribution({ paths: ['src/core/invoice.ts'], modulePrefixes: [] }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('the dashboard reads', () => {
  it('reads one page of the delivery log', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: 7,
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const page = await repo.readDeliveryEvents({ limit: 20, offset: 40 });

    const statement = calls().find((call) => call.query.includes('ORDER BY occurred_at DESC'));
    expect(statement?.query).toContain('LIMIT ? OFFSET ?');
    // One row more than the page holds, so that the page can say whether
    // the log holds rows past it.
    expect(statement?.params).toEqual([21, 40]);
    expect(page.rows).toEqual([
      {
        id: 7,
        prKey: PR_KEY,
        eventType: 'CHECK_HOLD',
        actorId: 'author-1',
        occurredAt: '2026-12-01T10:00:00.000Z',
        detail: '{}',
      },
    ]);
    expect(page.unknownTypeCount).toBe(0);
    expect(page.hasMore).toBe(false);
  });

  it('says whether the log holds rows past the page', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: 7,
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00.000',
        detail: '{}',
      },
      {
        id: 8,
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 09:00:00.000',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    // The page holds one row, and the row after it is the sign that the
    // log holds more.
    const page = await repo.readDeliveryEvents({ limit: 1, offset: 0 });

    expect(page.rows).toHaveLength(1);
    expect(page.hasMore).toBe(true);
  });

  it('reads a row number that came as a string', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: '7',
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const page = await repo.readDeliveryEvents({ limit: 20, offset: 0 });

    expect(page.rows[0]?.id).toBe(7);
  });

  it('reads a row number that came as a number with a zero fraction', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: '7.0',
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const page = await repo.readDeliveryEvents({ limit: 20, offset: 0 });

    expect(page.rows[0]?.id).toBe(7);
  });

  it('refuses a row number that a JavaScript number cannot hold exactly', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: '9007199254740993',
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    await expect(repo.readDeliveryEvents({ limit: 20, offset: 0 })).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('skips a decision this version does not know, and counts it', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: 7,
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
      {
        id: 8,
        pr_key: PR_KEY,
        event_type: 'SHIPPED',
        actor_id: 'author-1',
        occurred_at: '2026-12-01 10:00:00',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const page = await repo.readDeliveryEvents({ limit: 20, offset: 0 });

    // The log outlives the deployments that wrote it. One decision of a
    // kind this version cannot name must not cost the dashboard the page.
    expect(page.rows).toHaveLength(1);
    expect(page.unknownTypeCount).toBe(1);
  });

  it('keeps the page within its bounds', async () => {
    answer('ORDER BY occurred_at DESC', []);
    const repo = await import('./ownershipRepo');

    await repo.readDeliveryEvents({ limit: 5000, offset: -3 });

    const statement = calls().find((call) => call.query.includes('ORDER BY occurred_at DESC'));
    // The page is capped at a hundred rows, and one row more is asked for
    // so that the page can say whether the log holds rows past it.
    expect(statement?.params).toEqual([101, 0]);
  });

  it('refuses a page that is not a number', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.readDeliveryEvents({ limit: Number.NaN, offset: 0 }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses a delivery row whose date cannot be read, rather than repairing it', async () => {
    answer('ORDER BY occurred_at DESC', [
      {
        id: 7,
        pr_key: PR_KEY,
        event_type: 'CHECK_HOLD',
        actor_id: 'author-1',
        occurred_at: 'whenever it was',
        detail: '{}',
      },
    ]);
    const repo = await import('./ownershipRepo');

    await expect(repo.readDeliveryEvents({ limit: 20, offset: 0 })).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('counts the decisions and the decisions of every kind at read time', async () => {
    // The two fragments tell the two statements apart, whatever order they
    // are registered in: the aggregate over the kinds is not the plain
    // count.
    answer('GROUP BY event_type', [{ event_type: 'CHECK_PASS', total: 9 }]);
    answer('SELECT COUNT(*) AS total', [{ total: 12 }]);
    const repo = await import('./ownershipRepo');

    expect(await repo.countDeliveryEvents()).toBe(12);
    expect(await repo.countDeliveryEventsByType()).toEqual({
      counts: [{ eventType: 'CHECK_PASS', count: 9 }],
      unknownTypeCount: 0,
    });
  });

  it('counts nothing when nothing has been decided', async () => {
    answer('GROUP BY event_type', []);
    answer('SELECT COUNT(*) AS total', [{ total: 0 }]);
    const repo = await import('./ownershipRepo');

    expect(await repo.countDeliveryEvents()).toBe(0);
    expect(await repo.countDeliveryEventsByType()).toEqual({
      counts: [],
      unknownTypeCount: 0,
    });
  });

  it('counts a decision this version does not know apart', async () => {
    answer('GROUP BY event_type', [
      { event_type: 'CHECK_PASS', total: 9 },
      { event_type: 'SHIPPED', total: 2 },
    ]);
    answer('SELECT COUNT(*) AS total', [{ total: 11 }]);
    const repo = await import('./ownershipRepo');

    const counts = await repo.countDeliveryEventsByType();

    expect(counts.counts).toEqual([{ eventType: 'CHECK_PASS', count: 9 }]);
    expect(counts.unknownTypeCount).toBe(2);
  });

  it('refuses a count it could not read, rather than counting zero', async () => {
    // A `COUNT(*)` answers with exactly one row. An answer without a row
    // is a malformed answer, not a log that holds nothing.
    answer('SELECT COUNT(*) AS total', []);
    const repo = await import('./ownershipRepo');

    await expect(repo.countDeliveryEvents()).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('when the store cannot answer', () => {
  it('says so instead of coming back with nothing', async () => {
    fake.switches.fail = true;
    const repo = await import('./ownershipRepo');

    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(repo.countDeliveryEvents()).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('says so when a write fails, instead of coming back as a write that happened', async () => {
    fake.switches.fail = true;
    const repo = await import('./ownershipRepo');

    await expect(repo.saveOwnership(ownership())).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(
      repo.recordDeliveryEvent({
        prKey: PR_KEY,
        eventType: 'CHECK_PASS',
        actorId: 'author-1',
        occurredAt: MERGED_AT,
        detail: '{}',
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('says so when the schema cannot be applied', async () => {
    fake.switches.failSchema = true;
    const repo = await import('./ownershipRepo');

    // The DDL path answers with the same error as every other path, so a
    // caller that branches on the code recognises it.
    await expect(repo.saveOwnership(ownership())).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('tries the schema again after it failed', async () => {
    fake.switches.failSchema = true;
    const repo = await import('./ownershipRepo');

    await expect(repo.saveOwnership(ownership())).rejects.toMatchObject({
      code: 'unavailable',
    });

    fake.switches.failSchema = false;
    await expect(repo.saveOwnership(ownership())).resolves.toBeUndefined();
  });

  it('names what it could not answer for, without repeating what the engine said', async () => {
    fake.switches.fail = true;
    const repo = await import('./ownershipRepo');

    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({
      message: expect.stringContaining('bug history'),
    });
    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({
      message: expect.not.stringContaining('the store cannot be reached'),
    });
  });
});

describe('the instants', () => {
  it('writes an instant in UTC and reads it back in UTC', async () => {
    const repo = await import('./ownershipRepo');

    const written = repo.toSqlDateTime(new Date('2026-12-01T10:00:00.000Z'));

    expect(written).toBe('2026-12-01 10:00:00');
    expect(repo.fromSqlDateTime(written)).toBe('2026-12-01T10:00:00.000Z');
  });

  it('reads nothing as nothing', async () => {
    const repo = await import('./ownershipRepo');

    expect(repo.fromSqlDateTime(null)).toBeNull();
    expect(repo.fromSqlDateTime('')).toBeNull();
    expect(repo.fromSqlDateTime('the day before yesterday')).toBeNull();
  });

  it('refuses an instant that is not an instant', async () => {
    const repo = await import('./ownershipRepo');

    expect(() => repo.toSqlDateTime(new Date('not a day'))).toThrowError(
      expect.objectContaining({ code: 'invalid' }),
    );
    expect(() => repo.toSqlDateTimeMillis(new Date('not a day'))).toThrowError(
      expect.objectContaining({ code: 'invalid' }),
    );
  });

  it('writes an instant with the thousandth of a second', async () => {
    const repo = await import('./ownershipRepo');

    expect(repo.toSqlDateTimeMillis(new Date('2026-12-01T10:00:00.123Z'))).toBe(
      '2026-12-01 10:00:00.123',
    );
    expect(repo.fromSqlDateTime('2026-12-01 10:00:00.123')).toBe('2026-12-01T10:00:00.123Z');
  });
});

describe('the statements the repository builds', () => {
  it('normalises the path of a changed file, so one file is one row', async () => {
    const repo = await import('./ownershipRepo');

    const statement = repo.ownershipFilesStatement(PR_KEY, ['./src/core/invoice.ts']);

    expect(statement.params).toEqual([PR_KEY, 'src/core/invoice.ts', 'src/core']);
  });

  it('refuses a list with nothing in it, because the engine cannot run it', async () => {
    const repo = await import('./ownershipRepo');

    expect(() => repo.ownershipFilesStatement(PR_KEY, [])).toThrowError(
      expect.objectContaining({ code: 'refused' }),
    );
    expect(() => repo.bugHistoryStatement([])).toThrowError(
      expect.objectContaining({ code: 'refused' }),
    );
    expect(() => repo.bugHistoryReadStatement([])).toThrowError(
      expect.objectContaining({ code: 'refused' }),
    );
    expect(() => repo.attributionStatement([], [])).toThrowError(
      expect.objectContaining({ code: 'refused' }),
    );
  });

  it('decides the pull request of a bug before it overwrites the date', async () => {
    const repo = await import('./ownershipRepo');

    const statement = repo.bugHistoryStatement([
      {
        filePath: 'src/a.ts',
        bugCountDelta: 1,
        lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
        lastPrKey: PR_KEY,
      },
    ]);

    // The assignments of an upsert are made in order, and each one sees
    // what the ones before it have written. The pull request is compared
    // against the date that is stored, so it has to be decided first.
    const pullRequestAt = statement.query.indexOf('last_pr_key =');
    const dateAt = statement.query.indexOf('last_bug_at =');
    expect(pullRequestAt).toBeGreaterThanOrEqual(0);
    expect(dateAt).toBeGreaterThan(pullRequestAt);
  });
});

describe('the module of a file', () => {
  it('is the first two directories of the path', async () => {
    const repo = await import('./ownershipRepo');

    expect(repo.modulePrefixOf('src/core/invoice.ts')).toBe('src/core');
    expect(repo.modulePrefixOf('src/core/deep/invoice.ts')).toBe('src/core');
  });

  it('is the directory when the path has two segments', async () => {
    const repo = await import('./ownershipRepo');

    expect(repo.modulePrefixOf('tests/invoice.test.ts')).toBe('tests');
  });

  it('is nothing when the file is at the root', async () => {
    const repo = await import('./ownershipRepo');

    expect(repo.modulePrefixOf('README.md')).toBe('');
  });
});

describe('the reads of the bug panel', () => {
  it('reads the attribution of a bug out of the delivery log', async () => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: ['src/a.ts'], source: 'model' }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution).toEqual({
      prKey: PR_KEY,
      occurredAt: '2026-12-01T10:00:00.000Z',
      source: 'model',
      priorBugs: null,
    });

    // The engine is asked for the decisions about this bug and not for a
    // page of the log: the pattern is bound as a value.
    const statement = calls().find((call) => call.query.includes('BUG_ATTRIBUTED'));
    expect(statement?.params).toEqual(['%"issue":"PROJ-114"%', 100]);
  });

  it('reads the newest attribution of a bug when the log holds more than one', async () => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-02 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: [], source: 'fallback' }),
      },
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: [], source: 'model' }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution?.occurredAt).toBe('2026-12-02T10:00:00.000Z');
    expect(attribution?.source).toBe('fallback');
  });

  it.each([
    ['a count of zero', 0, 0],
    ['a count', 2, 2],
    ['a count that is null', null, null],
    ['a count that is negative', -1, null],
    ['a count that is not an integer', 1.5, null],
    ['a count that is a text', '2', null],
  ])('reads %s of the bugs the files carried before', async (_name, written, expected) => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: 1, source: 'model', priorBugs: written }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution?.priorBugs).toBe(expected);
    expect(attribution?.source).toBe('model');
  });

  it('reads no count of the bugs the files carried before when the decision holds none', async () => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: 1, source: 'model' }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution?.priorBugs).toBeNull();
  });

  it('says that nothing was traced to a bug the log does not name', async () => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: JSON.stringify({ issue: 'PROJ-9', files: [], source: 'model' }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution).toBeNull();
  });

  it('passes over a decision whose detail cannot be read', async () => {
    answer('BUG_ATTRIBUTED', [
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 10:00:00',
        detail: 'not a JSON object',
      },
      {
        pr_key: PR_KEY,
        occurred_at: '2026-12-01 09:00:00',
        detail: JSON.stringify({ issue: 'PROJ-114', files: [], source: 'model' }),
      },
    ]);
    const repo = await import('./ownershipRepo');

    const attribution = await repo.readBugAttribution('PROJ-114');

    expect(attribution?.occurredAt).toBe('2026-12-01T09:00:00.000Z');
  });

  it('escapes the wildcards of the key of the bug in the pattern', async () => {
    answer('BUG_ATTRIBUTED', []);
    const repo = await import('./ownershipRepo');

    await repo.readBugAttribution('PROJ%114_any');

    // A `%` or a `_` of the key is a wildcard of `LIKE` unless it is
    // escaped, and a wildcard that was not escaped matches a text that is
    // not the bug that was asked about.
    const statement = calls().find((call) => call.query.includes('BUG_ATTRIBUTED'));
    expect(statement?.params[0]).toBe('%"issue":"PROJ\\%114\\_any"%');
    expect(statement?.query).toContain("ESCAPE '\\\\'");
  });

  it('reads the ownership row of one pull request', async () => {
    answer('WHERE pr_key = ?', [
      {
        pr_key: PR_KEY,
        author_id: 'author-1',
        reviewer_id: 'reviewer-1',
        jira_keys: 'PROJ-114,PROJ-9',
        merged_at: '2026-11-30 09:00:00',
        summary: 'Fix the billing total',
      },
    ]);
    const repo = await import('./ownershipRepo');

    const ownership = await repo.readOwnershipByPrKey(PR_KEY);

    expect(ownership).toEqual({
      prKey: PR_KEY,
      authorId: 'author-1',
      reviewerId: 'reviewer-1',
      jiraKeys: ['PROJ-114', 'PROJ-9'],
      mergedAt: '2026-11-30T09:00:00.000Z',
      summary: 'Fix the billing total',
    });
  });

  it('says that there is no ownership row for a pull request that has none', async () => {
    answer('WHERE pr_key = ?', []);
    const repo = await import('./ownershipRepo');

    const ownership = await repo.readOwnershipByPrKey(PR_KEY);

    expect(ownership).toBeNull();
  });
});
