import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applySchema,
  DELIVERY_EVENT_TABLE,
  PR_OWNERSHIP_FILE_TABLE,
  PR_OWNERSHIP_TABLE,
  SCHEMA_STATEMENTS,
} from './sqlSchema';

/**
 * A stand-in for the platform's migration runner.
 *
 * It remembers the names it has applied, the way the real one does, so a
 * test can watch the schema being applied twice and see that the second
 * time applies nothing.
 */
const fake = vi.hoisted(() => {
  const applied = new Set<string>();
  const enqueued = new Map<string, string>();
  const executed: string[] = [];

  const migrationRunner = {
    enqueue(name: string, statement: string) {
      enqueued.set(name, statement);
      return migrationRunner;
    },
    async run(): Promise<string[]> {
      const appliedNow: string[] = [];
      for (const [name, statement] of enqueued) {
        if (applied.has(name)) {
          continue;
        }
        applied.add(name);
        executed.push(statement);
        appliedNow.push(name);
      }
      return appliedNow;
    },
  };

  return { applied, enqueued, executed, migrationRunner };
});

vi.mock('@forge/sql', () => ({
  migrationRunner: fake.migrationRunner,
}));

beforeEach(() => {
  fake.applied.clear();
  fake.enqueued.clear();
  fake.executed.length = 0;
});

describe('the schema statements', () => {
  it('holds one statement per migration', () => {
    for (const migration of SCHEMA_STATEMENTS) {
      const parts = migration.statement
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      expect(parts).toHaveLength(1);
    }
  });

  it('never declares a foreign key', () => {
    for (const migration of SCHEMA_STATEMENTS) {
      expect(migration.statement.toUpperCase()).not.toContain('FOREIGN KEY');
      expect(migration.statement.toUpperCase()).not.toContain('REFERENCES');
    }
  });

  it('gives every migration a name of its own', () => {
    const names = SCHEMA_STATEMENTS.map((migration) => migration.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^\d{3}_[a-z0-9_]+$/);
    }
  });

  it('creates the four tables the Trace and the Check modules read', () => {
    const creates = SCHEMA_STATEMENTS.filter((migration) =>
      migration.statement.startsWith('CREATE TABLE'),
    );
    expect(creates.map((migration) => migration.name)).toEqual([
      '001_pr_ownership',
      '002_pr_ownership_file',
      '003_delivery_event',
      '004_file_bug_history',
    ]);
  });

  it('creates every table with IF NOT EXISTS, so applying it again is a no-op', () => {
    for (const migration of SCHEMA_STATEMENTS) {
      expect(migration.statement).toContain('CREATE TABLE IF NOT EXISTS');
    }
  });

  it('declares the indexes inside the table, so a half-applied schema can be applied again', () => {
    // A separate `CREATE INDEX` is not idempotent: if the index is created
    // and the runner's own bookkeeping then fails, the next run tries to
    // create the index a second time and the schema can never be applied
    // again. The indexes therefore hang off the table statement.
    for (const migration of SCHEMA_STATEMENTS) {
      expect(migration.statement).not.toContain('CREATE INDEX');
    }
  });

  it('holds the columns the spec writes down', () => {
    const ownership = SCHEMA_STATEMENTS.find((migration) => migration.name === '001_pr_ownership');
    expect(ownership?.statement).toContain('pr_key VARCHAR(128) NOT NULL');
    expect(ownership?.statement).toContain('author_id VARCHAR(128) NOT NULL');
    expect(ownership?.statement).toContain('reviewer_id VARCHAR(128) NULL');
    expect(ownership?.statement).toContain('jira_keys VARCHAR(512) NOT NULL');
    expect(ownership?.statement).toContain('merged_at DATETIME NOT NULL');
    expect(ownership?.statement).toContain('summary VARCHAR(512) NOT NULL');

    const files = SCHEMA_STATEMENTS.find((migration) => migration.name === '002_pr_ownership_file');
    expect(files?.statement).toContain('pr_key VARCHAR(128) NOT NULL');
    expect(files?.statement).toContain('file_path VARCHAR(512) NOT NULL');
    expect(files?.statement).toContain('module_prefix VARCHAR(128) NOT NULL');

    const events = SCHEMA_STATEMENTS.find((migration) => migration.name === '003_delivery_event');
    expect(events?.statement).toContain('pr_key VARCHAR(128) NOT NULL');
    expect(events?.statement).toContain('event_type VARCHAR(64) NOT NULL');
    expect(events?.statement).toContain('actor_id VARCHAR(128) NOT NULL');
    expect(events?.statement).toContain('occurred_at DATETIME(3) NOT NULL');
    expect(events?.statement).toContain('detail VARCHAR(1024) NOT NULL');

    const bugs = SCHEMA_STATEMENTS.find((migration) => migration.name === '004_file_bug_history');
    expect(bugs?.statement).toContain('file_path VARCHAR(512) NOT NULL');
    expect(bugs?.statement).toContain('bug_count INT NOT NULL');
    expect(bugs?.statement).toContain('last_bug_at DATETIME NULL');
    expect(bugs?.statement).toContain('last_pr_key VARCHAR(128) NULL');
  });

  it('indexes the columns the lookups search', () => {
    const statements = SCHEMA_STATEMENTS.map((migration) => migration.statement);
    expect(
      statements.some((statement) => statement.includes(`INDEX idx_${PR_OWNERSHIP_TABLE}_merged_at (merged_at)`)),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        statement.includes(`INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_file_path (file_path)`),
      ),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        statement.includes(`INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_module_prefix (module_prefix)`),
      ),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        statement.includes(`INDEX idx_${DELIVERY_EVENT_TABLE}_occurred_at (occurred_at)`),
      ),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        statement.includes(`INDEX idx_${DELIVERY_EVENT_TABLE}_event_type (event_type)`),
      ),
    ).toBe(true);
  });

  it('gives the delivery log a key of its own, so a retried trigger is one decision', () => {
    const events = SCHEMA_STATEMENTS.find((migration) => migration.name === '003_delivery_event');
    expect(events?.statement).toContain(
      'UNIQUE KEY uniq_delivery_event (pr_key, event_type, occurred_at, actor_id)',
    );
  });

  it('holds the instant of a decision with the thousandth of a second', () => {
    // The key of a row is the decision itself. A key with the second in
    // it would fold two decisions taken in the same second into one row,
    // and the reason of the first would be lost.
    const events = SCHEMA_STATEMENTS.find((migration) => migration.name === '003_delivery_event');
    expect(events?.statement).toContain('occurred_at DATETIME(3) NOT NULL');
  });

  it('gives the file table a primary key of the pull request and the file', () => {
    const files = SCHEMA_STATEMENTS.find((migration) => migration.name === '002_pr_ownership_file');
    expect(files?.statement).toContain('PRIMARY KEY (pr_key, file_path)');
  });
});

describe('applySchema', () => {
  it('applies every statement and says which ones it applied', async () => {
    const applied = await applySchema();

    expect(applied).toEqual(SCHEMA_STATEMENTS.map((migration) => migration.name));
    expect(fake.executed).toHaveLength(SCHEMA_STATEMENTS.length);
  });

  it('applies nothing the second time', async () => {
    await applySchema();
    const appliedAgain = await applySchema();

    expect(appliedAgain).toEqual([]);
    expect(fake.executed).toHaveLength(SCHEMA_STATEMENTS.length);
  });
});
