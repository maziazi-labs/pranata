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
 *   metric nobody can audit.
 * - **`file_bug_history`** — one row per file that has been blamed: how many
 *   bugs it carried and when the last one happened. This is the closed loop
 *   with the Check module: the risk ranking reads it, so a file that has
 *   been blamed before is ranked above a file that has not.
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
 * The schema is applied when the repository is used, not by a separate
 * deploy step: `ensureSchema()` in the repository applies it once per
 * invocation and remembers that it did.
 *
 * This module is one of the two places in `src/` that talk to `@forge/sql`;
 * the other is `src/data/ownershipRepo.ts`.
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
 */
export const SCHEMA_STATEMENTS: readonly SchemaStatement[] = [
  {
    name: '001_pr_ownership',
    statement: `CREATE TABLE IF NOT EXISTS ${PR_OWNERSHIP_TABLE} (
  pr_key VARCHAR(128) NOT NULL,
  author_id VARCHAR(128) NOT NULL,
  reviewer_id VARCHAR(128) NULL,
  jira_keys VARCHAR(512) NOT NULL DEFAULT '',
  merged_at DATETIME NOT NULL,
  summary VARCHAR(512) NOT NULL DEFAULT '',
  PRIMARY KEY (pr_key)
)`,
  },
  {
    name: '002_pr_ownership_merged_at',
    statement: `CREATE INDEX idx_${PR_OWNERSHIP_TABLE}_merged_at ON ${PR_OWNERSHIP_TABLE} (merged_at)`,
  },
  {
    name: '003_pr_ownership_file',
    statement: `CREATE TABLE IF NOT EXISTS ${PR_OWNERSHIP_FILE_TABLE} (
  pr_key VARCHAR(128) NOT NULL,
  file_path VARCHAR(512) NOT NULL,
  module_prefix VARCHAR(128) NOT NULL DEFAULT '',
  PRIMARY KEY (pr_key, file_path)
)`,
  },
  {
    name: '004_pr_ownership_file_path',
    statement: `CREATE INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_file_path ON ${PR_OWNERSHIP_FILE_TABLE} (file_path)`,
  },
  {
    name: '005_pr_ownership_file_module_prefix',
    statement: `CREATE INDEX idx_${PR_OWNERSHIP_FILE_TABLE}_module_prefix ON ${PR_OWNERSHIP_FILE_TABLE} (module_prefix)`,
  },
  {
    name: '006_delivery_event',
    statement: `CREATE TABLE IF NOT EXISTS ${DELIVERY_EVENT_TABLE} (
  id BIGINT NOT NULL AUTO_INCREMENT,
  pr_key VARCHAR(128) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  actor_id VARCHAR(128) NOT NULL DEFAULT '',
  occurred_at DATETIME NOT NULL,
  detail VARCHAR(1024) NOT NULL DEFAULT '',
  PRIMARY KEY (id)
)`,
  },
  {
    name: '007_delivery_event_pr_key',
    statement: `CREATE INDEX idx_${DELIVERY_EVENT_TABLE}_pr_key ON ${DELIVERY_EVENT_TABLE} (pr_key)`,
  },
  {
    name: '008_delivery_event_occurred_at',
    statement: `CREATE INDEX idx_${DELIVERY_EVENT_TABLE}_occurred_at ON ${DELIVERY_EVENT_TABLE} (occurred_at)`,
  },
  {
    name: '009_delivery_event_event_type',
    statement: `CREATE INDEX idx_${DELIVERY_EVENT_TABLE}_event_type ON ${DELIVERY_EVENT_TABLE} (event_type)`,
  },
  {
    name: '010_file_bug_history',
    statement: `CREATE TABLE IF NOT EXISTS ${FILE_BUG_HISTORY_TABLE} (
  file_path VARCHAR(512) NOT NULL,
  bug_count INT NOT NULL DEFAULT 0,
  last_bug_at DATETIME NULL,
  last_pr_key VARCHAR(128) NULL,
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
