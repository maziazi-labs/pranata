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
 */
const fake = vi.hoisted(() => {
  interface RecordedCall {
    query: string;
    params: unknown[];
  }

  const calls: RecordedCall[] = [];
  const answers = new Map<string, unknown[]>();
  const applied = new Set<string>();
  const enqueued = new Map<string, string>();
  const switches = { fail: false };

  /** The rows a statement is answered with, by a word of its text. */
  function answerFor(query: string): unknown[] {
    for (const [word, rows] of answers) {
      if (query.includes(word)) {
        return rows;
      }
    }
    return [];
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
        return { rows: answerFor(query) };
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

beforeEach(() => {
  // Every test gets a fresh module, so that the module's memory of having
  // applied the schema does not leak from one test into the next.
  vi.resetModules();
  fake.calls.length = 0;
  fake.answers.clear();
  fake.applied.clear();
  fake.enqueued.clear();
  fake.switches.fail = false;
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
      'tests/invoice.test.ts',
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

    await repo.deleteOwnership(PR_KEY);

    const deletes = calls().filter((call) => call.query.startsWith('DELETE FROM'));
    expect(deletes).toHaveLength(2);
    expect(deletes[0]?.query).toContain('pr_ownership_file');
    expect(deletes[1]?.query).toContain('pr_ownership');
    expect(deletes[0]?.params).toEqual([PR_KEY]);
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
      '2026-12-01 10:00:00',
      '{"reason":"two checks could not run"}',
    ]);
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

describe('readBugHistory', () => {
  it('reads the history of the files it is given', async () => {
    fake.answers.set('FROM file_bug_history', [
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

  it('is empty when nothing has been blamed', async () => {
    const repo = await import('./ownershipRepo');

    expect(await repo.readBugHistory(['src/core/invoice.ts'])).toEqual([]);
  });

  it('asks for nothing when it is given nothing', async () => {
    const repo = await import('./ownershipRepo');

    expect(await repo.readBugHistory([])).toEqual([]);
    expect(calls()).toHaveLength(0);
  });

  it('refuses a row that does not make sense', async () => {
    fake.answers.set('FROM file_bug_history', [{ file_path: 'src/a.ts', bug_count: 'three' }]);
    const repo = await import('./ownershipRepo');

    await expect(repo.readBugHistory(['src/a.ts'])).rejects.toMatchObject({ code: 'invalid' });
  });

  it('reads the paths in statements of a bounded size', async () => {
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
  it('stops at ten rows and reads the pull requests that touched the file', async () => {
    fake.answers.set('JOIN pr_ownership', [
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

    const candidates = await repo.topBugAttribution('src/core/invoice.ts');

    const statement = calls().find((call) => call.query.includes('JOIN pr_ownership'));
    expect(statement?.query).toContain('LIMIT 10');
    expect(statement?.params).toEqual(['src/core/invoice.ts']);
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

  it('is empty when the file has never been touched', async () => {
    const repo = await import('./ownershipRepo');

    expect(await repo.topBugAttribution('src/core/invoice.ts')).toEqual([]);
  });

  it('refuses a row whose date cannot be read, rather than repairing it', async () => {
    fake.answers.set('JOIN pr_ownership', [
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

    await expect(repo.topBugAttribution('src/core/invoice.ts')).rejects.toMatchObject({
      code: 'invalid',
    });
  });
});

describe('the dashboard reads', () => {
  it('reads one page of the delivery log', async () => {
    fake.answers.set('FROM delivery_event\n', [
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

    const rows = await repo.readDeliveryEvents({ limit: 20, offset: 40 });

    const statement = calls().find((call) => call.query.includes('ORDER BY occurred_at DESC'));
    expect(statement?.query).toContain('LIMIT ? OFFSET ?');
    expect(statement?.params).toEqual([20, 40]);
    expect(rows).toEqual([
      {
        id: 7,
        prKey: PR_KEY,
        eventType: 'CHECK_HOLD',
        actorId: 'author-1',
        occurredAt: '2026-12-01T10:00:00.000Z',
        detail: '{}',
      },
    ]);
  });

  it('keeps the page within its bounds', async () => {
    const repo = await import('./ownershipRepo');

    await repo.readDeliveryEvents({ limit: 5000, offset: -3 });

    const statement = calls().find((call) => call.query.includes('ORDER BY occurred_at DESC'));
    expect(statement?.params).toEqual([100, 0]);
  });

  it('refuses a row that holds a decision the app never records', async () => {
    fake.answers.set('FROM delivery_event\n', [
      {
        id: 7,
        pr_key: PR_KEY,
        event_type: 'SHIPPED',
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

  it('counts the decisions and the decisions of every kind at read time', async () => {
    // The more specific pattern comes first: the aggregate over the kinds
    // contains the plain count as a part of its own text.
    fake.answers.set('GROUP BY event_type', [{ event_type: 'CHECK_PASS', total: 9 }]);
    fake.answers.set('COUNT(*) AS total FROM delivery_event', [{ total: 12 }]);
    const repo = await import('./ownershipRepo');

    expect(await repo.countDeliveryEvents()).toBe(12);
    expect(await repo.countDeliveryEventsByType()).toEqual([
      { eventType: 'CHECK_PASS', count: 9 },
    ]);
  });

  it('counts nothing when nothing has been decided', async () => {
    const repo = await import('./ownershipRepo');

    expect(await repo.countDeliveryEvents()).toBe(0);
    expect(await repo.countDeliveryEventsByType()).toEqual([]);
  });

  it('refuses a page that is not a number', async () => {
    const repo = await import('./ownershipRepo');

    await expect(
      repo.readDeliveryEvents({ limit: Number.NaN, offset: 0 }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses a delivery row whose date cannot be read, rather than repairing it', async () => {
    fake.answers.set('FROM delivery_event\n', [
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
