/**
 * The `@forge/sql` schema of Pranata.
 *
 * Four tables, and every one of them exists for a reason the dashboard or
 * the Trace card can be checked against:
 *
 * - **`pr_ownership`** — one row per merged pull request: who wrote it, who
 *   reviewed it, which tickets it carried, when it landed and what it was
 *   about. This is the index the Trace card reads.
 * - **`pr_ownership_file`** — one row per changed file per pull request. The
 *   files live in their own table rather than in a JSON column, because
 *   that is what turns "which pull request touched this file?" into one
 *   indexed lookup instead of a scan of every merged pull request.
 * - **`delivery_event`** — one row per decision the app records. Every
 *   number on the dashboard is an aggregate over this table **read at read
 *   time**: no metric is stored pre-computed, because a stored metric is a
 *   metric nobody can audit. The instant of a decision is held with the
 *   thousandth of a second, because the key of a row is the decision
 *   itself, and two decisions taken in the same second are two decisions.
 * - **`file_bug_history`** — one row per file that has been blamed: how many
 *   bugs it carried and when the last one happened. This is the closed loop
 *   with the Check module: the risk ranking reads it, so a file that has been
 *   blamed before is ranked above a file that has not.
 *
 * The platform's rules shape the schema, and they are not negotiable:
 *
 * - **No foreign keys.** The engine does not support them, so a delete has
 *   to clean `pr_ownership` and `pr_ownership_file` itself.
 * - **One statement per query.** Every string in this file is a single
 *   statement, and the repository never puts two of them in one string.
 * - **`SELECT` inside five seconds.** Every read that can grow is limited
 *   and paginated, and the dashboard counts its rows rather than fetching
 *   them all.
 * - **The tables are created once.** Each statement has a name, and the
 *   platform's migration runner remembers the names it has applied, so
 *   applying the schema again is a no-op rather than an error.
 *
 * **The indexes are part of the `CREATE TABLE`.** A separate `CREATE INDEX`
 * is not idempotent: if the index is created and the runner's own
 * bookkeeping then fails, the next run tries to create the index a second
 * time and the schema can never be applied again. Declaring the indexes
 * inside the table statement makes the whole table one idempotent statement.
 *
 * The schema is applied when the repository is used, not by a separate
 * deploy step: `ensureSchema()` in `src/data/ownershipRepo.ts` applies it
 * once per module instance and remembers that it did.
 *
 * This module and `src/data/ownershipRepo.ts` are the only two places in
 * `src/` that talk to `@forge/sql`. This one owns the shape of the tables —
 * the DDL and the widths of the columns; the repository owns the queries.
 */

import { migrationRunner } from '@forge/sql';

/** The table that holds one row per merged pull request. */
export const PR_OWNERSHIP_TABLE = 'pr_ownership';

/** The table that holds one row per changed file per merged pull request. */
export const PR_OWNERSHIP_FILE_TABLE = 'pr_ownership_file';

/** The table that holds one row per decision the app records. */
export const DELIVERY_EVENT_TABLE = 'delivery_event';

/** The table that holds one row per file that has been blamed. */
export const FILE_BUG_HISTORY_TABLE = 'file_bug_history';

/**
 * How many characters each column holds.
 *
 * The DDL is written from these numbers, so the width of a column and the
 * bound the repository checks against it cannot drift apart: a value that
 * the column would refuse is refused here first, with a reason, instead of
 * failing in the engine.
 */
export const COLUMN_LIMITS = {
  /** The pull request key, as `{repoUuid}:{prId}`. */
  prKey: 128,
  /** The account that wrote the pull request. */
  authorId: 128,
  /** The account that reviewed the pull request. */
  reviewerId: 128,
  /** The tickets the pull request carried, comma separated. */
  jiraKeys: 512,
  /** The line about what the pull request was for. */
  summary: 512,
  /** The path of a changed file. */
  filePath: 512,
  /** The first two directories of a changed file's path. */
  modulePrefix: 128,
  /** The decision that was recorded. */
  eventType: 64,
  /** The account that took the decision. */
  actorId: 128,
  /** The detail of the decision. */
  detail: 1024,
} as const;

/** One statement of the schema, with the name it is remembered under. */
export interface SchemaStatement {
  /**
   * The name of the migration.
   *
   * It is stable: the runner remembers the names it has applied, so the
   * name is how a statement is recognised the second time the schema is
   * applied. It is never reused for a different statement.
   */
  name: string;
  /** The statement itself. One statement, never two. */
  statement: string;
}

/**
 * The schema, in the order it has to be applied.
 *
 * The order is the order of dependency: the tables come before the indexes
 * that hang off them, so a statement never refers to a table that is not
 * there yet.
 *
 * **How the schema grows.** Every change is a new statement under a new
 * name, and the name is never reused. A statement that changes a table
 * has to be one the engine can run twice: the runner applies a statement
 * whose own bookkeeping failed by running it again, and a statement that
 * cannot be run twice would leave the schema stuck. `CREATE TABLE IF NOT
 * EXISTS` can; an `ALTER TABLE` that adds a column cannot, before MySQL
 * 8.0.29, so a change of that shape has to rebuild the table instead.
 */
export const SCHEMA_STATEMENTS: readonly SchemaStatement[] = [
  {
    name: '001_pr_ownership',
    statement: `CREATE TABLE IF NOT EXISTS ${PR_OWNERSHIP_TABLE} (
  pr_key VARCHAR(${COLUMN_LIMITS.prKey}) NOT NULL,
  author_id VARCHAR(${COLUMN_LIMITS.authorId}) NOT NULL,
  reviewer_id VARCHAR(${COLUMN_LIMITS.reviewerId}) NULL,
  jira_keys VARCHAR(${COLUMN_LIMITS.jiraKeys}) NOT NULL DEFAULT '',
  merged_at DATETIME NOT NULL,
  summary VARCHAR(${COLUMN_LIMITS.summary}) NOT NULL DEFAULT '',
  PRIMARY KEY (pr_key),
  INDEX idx_${PR_OWNERSHIP_TABLE}_merged_at (merged_at)
)`,
  },
  {
    name: '002_pr_ownership_file',
    statement: `CREATE TABLE IF NOT EXISTS ${PR_OWNERSHIP_FILE_TABLE} (
  pr_key VARCHAR(${COLUMN_LIMITS.prKey}) NOT NULL,
  file_path VARCHAR(${COLUMN_LIMITS.filePath}) NOT NULL,
  module_prefix VARCHAR(${COLUMN_LIMITS.modulePrefix}) NOT NULL DEFAULT '',
  PRIMARY KEY (pr_key, file_path),
  INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_file_path (file_path),
  INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_module_prefix (module_prefix)
)`,
  },
  {
    name: '003_delivery_event',
    statement: `CREATE TABLE IF NOT EXISTS ${DELIVERY_EVENT_TABLE} (
  id BIGINT NOT NULL AUTO_INCREMENT,
  pr_key VARCHAR(${COLUMN_LIMITS.prKey}) NOT NULL,
  event_type VARCHAR(${COLUMN_LIMITS.eventType}) NOT NULL,
  actor_id VARCHAR(${COLUMN_LIMITS.actorId}) NOT NULL DEFAULT '',
  occurred_at DATETIME(3) NOT NULL,
  detail VARCHAR(${COLUMN_LIMITS.detail}) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  UNIQUE KEY uniq_${DELIVERY_EVENT_TABLE} (pr_key, event_type, occurred_at, actor_id),
  INDEX idx_${DELIVERY_EVENT_TABLE}_pr_key (pr_key),
  INDEX idx_${DELIVERY_EVENT_TABLE}_occurred_at (occurred_at),
  INDEX idx_${DELIVERY_EVENT_TABLE}_event_type (event_type)
)`,
  },
  {
    name: '004_file_bug_history',
    statement: `CREATE TABLE IF NOT EXISTS ${FILE_BUG_HISTORY_TABLE} (
  file_path VARCHAR(${COLUMN_LIMITS.filePath}) NOT NULL,
  bug_count INT NOT NULL DEFAULT 0,
  last_bug_at DATETIME NULL,
  last_pr_key VARCHAR(${COLUMN_LIMITS.prKey}) NULL,
  PRIMARY KEY (file_path)
)`,
  },
];

/**
 * Applies the schema.
 *
 * The statements are enqueued under their names and the platform's runner
 * applies the ones it has not applied yet, so calling this again is a
 * no-op: the runner reads its own table of applied names and skips what is
 * already there.
 *
 * @returns the names of the statements this call applied
 */
export async function applySchema(): Promise<string[]> {
  for (const migration of SCHEMA_STATEMENTS) {
    migrationRunner.enqueue(migration.name, migration.statement);
  }
  return await migrationRunner.run();
}
