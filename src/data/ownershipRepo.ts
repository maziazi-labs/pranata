/**
 * The `@forge/sql` repository of Pranata.
 *
 * The Trace module reads and writes the durable index of what has been
 * merged, and the Check module reads the bug history out of it. This module
 * and `src/data/sqlSchema.ts` are the only two places in `src/` that talk
 * to `@forge/sql`: the schema module owns the shape of the tables — the DDL
 * and the widths of the columns — and this one owns the queries.
 *
 * The rules that shape it:
 *
 * - **One statement per query.** Every string that reaches the engine is a
 *   single statement. The platform does not accept two statements in one
 *   query, and a query that grows a second statement is a query that fails.
 * - **No foreign keys, so deletes clean up themselves.** The engine cannot
 *   cascade, so a row in `pr_ownership` and its rows in
 *   `pr_ownership_file` are removed by hand, in that order.
 * - **A read that can grow is limited.** The bug attribution lookup stops at
 *   ten rows and the dashboard pages; a `SELECT` that has to finish inside
 *   five seconds is one that never asks for the whole table. The count a
 *   delete takes is the exception: it asks for the whole table of the
 *   scope it is about — one pull request, one repository, or the whole
 *   installation — because that is the number the answer has to carry,
 *   and a delete is asked for once rather than on every request.
 * - **A failure is not an empty table.** A query that fails raises
 *   `SqlDataError`. It never comes back as an empty list, because an empty
 *   list is what the dashboard would draw as "nothing has happened yet" —
 *   and a store that cannot answer must not look like a store that found
 *   nothing.
 * - **What comes back is checked.** A row is read into the domain only
 *   after it has been checked, because a row is data and data is checked
 *   before it is believed. A value that cannot be read is refused, never
 *   repaired into an empty string.
 * - **A decision this version does not know is counted apart.** The
 *   delivery log outlives the deployments that wrote it, so a decision a
 *   later release added is skipped and counted instead of costing the
 *   dashboard the whole page.
 * - **A decision is written with the instant of the decision.** The
 *   delivery log holds a key of its own, so a trigger that is retried
 *   writes one decision and not two — but only if the retry writes the
 *   same instant. A row written with the time of the write is a second
 *   decision, and the dashboard would count the same decision twice.
 * - **The row is bounded.** A value is checked against the width of the
 *   column it goes into before it is written, so what the engine would
 *   refuse is refused here first, with a reason, instead of failing in the
 *   engine as something that looks like an outage.
 * - **One file is one row.** The path of a file is stored the way every
 *   module spells it, so the same file is not counted twice and is not
 *   looked up under two spellings.
 * - **The dashboard reads, it does not store.** Every number on the
 *   dashboard is an aggregate over `delivery_event` computed here, at read
 *   time. No metric is written as a number.
 *
 * The schema this repository reads is in `src/data/sqlSchema.ts`, and it is
 * applied by `ensureSchema()` before the first statement of an invocation.
 */

import { sql, type UpdateQueryResponse } from '@forge/sql';

import { DELIVERY_EVENT_TYPES, type DeliveryEventType } from '../core/types';
import type { BugHistoryEntry } from '../core/riskRank';
import { normalizePath } from '../core/pathOrder';
import { unwrapUuid } from '../core/uuid';
import {
  applySchema,
  COLUMN_LIMITS,
  DELIVERY_EVENT_TABLE,
  FILE_BUG_HISTORY_TABLE,
  PR_OWNERSHIP_FILE_TABLE,
  PR_OWNERSHIP_TABLE,
} from './sqlSchema';

/**
 * How many bytes an ownership row may take.
 *
 * The Trace index is meant to be small enough to read whole, and the
 * platform's row limit is far above this. A pull request that cannot be
 * described in a kilobyte is a pull request whose description has to be
 * shortened by whoever writes it — not by this module.
 */
export const MAX_OWNERSHIP_BYTES = 1024;

/** How many changed files one pull request may contribute. */
export const MAX_OWNERSHIP_FILES = 500;

/** How many file rows one statement may insert. */
export const FILES_PER_STATEMENT = 100;

/** How many rows the bug attribution lookup may return. */
export const BUG_ATTRIBUTION_LIMIT = 10;

/**
 * How many files, and how many modules, one attribution lookup may name.
 *
 * The lookup is one statement, so its lists are bound into one statement:
 * a bug report that named thousands of files would make a statement that
 * has to be parsed, sent and answered inside five seconds. The list is
 * refused rather than truncated, because a lookup that quietly drops half
 * of the files would answer a different question than the one that was
 * asked.
 */
export const MAX_ATTRIBUTION_ITEMS = 100;

/** How many rows one page of the dashboard may hold. */
export const MAX_PAGE_SIZE = 100;

/** How far the dashboard may page. */
export const MAX_PAGE_OFFSET = 10_000;

/**
 * What can go wrong with the durable store.
 *
 * The code says what happened, because a caller has to say something to a
 * person: `unavailable` is the store that could not be reached, `invalid`
 * is a row that does not make sense, `too-large` is a value that does not
 * fit, and `refused` is a value the module will not accept.
 */
export type SqlDataErrorCode = 'unavailable' | 'invalid' | 'too-large' | 'refused';

/** What went wrong with the durable store. */
export class SqlDataError extends Error {
  /** What went wrong, in the words a caller branches on. */
  readonly code: SqlDataErrorCode;

  /**
   * @param code what went wrong
   * @param message the sentence a person reads
   * @param cause what the engine said, kept for the log and not for the reader
   */
  constructor(code: SqlDataErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SqlDataError';
    this.code = code;
  }
}

/** One merged pull request, as the Trace index holds it. */
export interface OwnershipRecord {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The account that wrote it. */
  authorId: string;
  /** The account that reviewed it, when there was one. */
  reviewerId: string | null;
  /** The tickets it carried, for example `PROJ-114`. */
  jiraKeys: string[];
  /** When it landed. */
  mergedAt: Date;
  /** One line about what it was for. */
  summary: string;
  /** The paths it changed. */
  files: string[];
}

/** One decision the app records. */
export interface DeliveryEventRecord {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** What was decided. */
  eventType: DeliveryEventType;
  /** Who decided it. */
  actorId: string;
  /**
   * When it was decided.
   *
   * **This has to be the instant of the decision, not the moment the row
   * was written.** The delivery log holds a key of its own, so a trigger
   * that is retried writes one decision and not two — but only if the retry
   * writes the same instant. A row written with the time of the write
   * would be a second decision, and the dashboard would count the same
   * decision twice.
   */
  occurredAt: Date;
  /** A small JSON object with the detail of the decision. */
  detail: string;
}

/** One file that has been blamed. */
export interface BugHistoryEntryToSave {
  /** The path of the file, as the repository spells it. */
  filePath: string;
  /**
   * How many bugs to add to the count the file already carries.
   *
   * The column holds a total, so this is a delta and not the total: a file
   * that has carried three bugs and is blamed again is written with `1`.
   */
  bugCountDelta: number;
  /** When the last of them happened. */
  lastBugAt: Date;
  /** The pull request that carried the last of them. */
  lastPrKey: string;
}

/** A pull request that touched the same file. */
export interface AttributionCandidate {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The account that wrote it. */
  authorId: string;
  /** The account that reviewed it, when there was one. */
  reviewerId: string | null;
  /** The tickets it carried. */
  jiraKeys: string[];
  /** When it landed, as an ISO 8601 instant. */
  mergedAt: string;
  /** One line about what it was for. */
  summary: string;
}

/** One row of the delivery log, as the dashboard reads it. */
export interface DeliveryEventRow {
  /** The row's own number. */
  id: number;
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** What was decided. */
  eventType: DeliveryEventType;
  /** Who decided it. */
  actorId: string;
  /** When it was decided, as an ISO 8601 instant. */
  occurredAt: string;
  /** The detail of the decision. */
  detail: string;
}

/**
 * One page of the delivery log.
 *
 * A row that holds a decision this version of the app does not know — a
 * decision a later release added — is not a reason to lose the whole page.
 * Such a row is skipped and counted, so the dashboard can say that some
 * decisions are of a kind it cannot name.
 */
export interface DeliveryEventPage {
  /** The rows this version of the app can read. */
  rows: DeliveryEventRow[];
  /** How many rows were skipped because their decision is not one this version knows. */
  unknownTypeCount: number;
  /**
   * Whether the log holds rows past this page.
   *
   * A page that comes back short is not the end of the log: the rows of a
   * decision this version cannot name are skipped, so a page of twenty can
   * come back with fifteen rows while the log holds a hundred more. The
   * page says whether there is more, so the dashboard does not have to
   * guess.
   */
  hasMore: boolean;
}

/** How many times each decision has been recorded. */
export interface DeliveryEventCount {
  /** What was decided. */
  eventType: DeliveryEventType;
  /** How many times. */
  count: number;
}

/**
 * The counts of every decision.
 *
 * The same rule as the page: a decision this version does not know is
 * counted apart, not folded into a decision it is not.
 */
export interface DeliveryEventCounts {
  /** The count of every decision this version of the app knows. */
  counts: DeliveryEventCount[];
  /** How many decisions were of a kind this version does not know. */
  unknownTypeCount: number;
}

/**
 * What the bug attribution looks for.
 *
 * A bug report names files and modules, and both are worth looking for:
 * the file that changed, and the module around it.
 */
export interface AttributionQuery {
  /** The paths of the files the bug names. */
  paths: readonly string[];
  /** The modules the bug names. */
  modulePrefixes: readonly string[];
  /**
   * The repository the answer is scoped to, as the uuid the platform spells.
   *
   * A pull request lookup passes the uuid of the pull request's repository,
   * so the answer cannot carry the rows of another repository that happens
   * to share a module prefix. The site's Bug Trace panel does not pass one:
   * it looks up a module, not a pull request, and its own scope is a
   * separate question.
   */
  repoUuid?: string;
}

/** The row of `pr_ownership_file` joined with `pr_ownership`. */
interface AttributionRow {
  pr_key: unknown;
  author_id: unknown;
  reviewer_id: unknown;
  jira_keys: unknown;
  merged_at: unknown;
  summary: unknown;
}

/** The row of `file_bug_history`. */
interface BugHistoryRow {
  file_path: unknown;
  bug_count: unknown;
  last_bug_at: unknown;
}

/** The row of `pr_ownership_file`. */
interface OwnershipFileRow {
  file_path: unknown;
}

/** The row of `delivery_event`. */
interface DeliveryEventRowRaw {
  id: unknown;
  pr_key: unknown;
  event_type: unknown;
  actor_id: unknown;
  occurred_at: unknown;
  detail: unknown;
}

/** The row of the attribution of a bug. */
interface BugAttributionRowRaw {
  pr_key: unknown;
  occurred_at: unknown;
  detail: unknown;
}

/** The row of the ownership of one pull request. */
interface OwnershipRowRaw {
  pr_key: unknown;
  author_id: unknown;
  reviewer_id: unknown;
  jira_keys: unknown;
  merged_at: unknown;
  summary: unknown;
}

/** The row of the aggregate over the delivery log. */
interface DeliveryEventCountRow {
  event_type: unknown;
  total: unknown;
}

/** The row of the count of the delivery log. */
interface DeliveryEventTotalRow {
  total: unknown;
}

/**
 * The statements of the repository.
 *
 * They are written down here, once, so that a reviewer can read the whole
 * data access of the app in one place — and so that a test can check them
 * for the rules the platform sets: one statement per query, a limit on
 * every read that can grow, and no foreign key.
 *
 * A statement that carries many rows is written as its head and its tail,
 * with the rows in between: the head is the table and the columns, the
 * tail is what happens to a row that is already there. The two are joined
 * with the placeholders of the rows, which is still one statement.
 */
export const STATEMENTS = {
  saveOwnership: `INSERT INTO ${PR_OWNERSHIP_TABLE} (pr_key, author_id, reviewer_id, jira_keys, merged_at, summary)
VALUES (?, ?, ?, ?, ?, ?)
ON DUPLICATE KEY UPDATE
  author_id = VALUES(author_id),
  reviewer_id = VALUES(reviewer_id),
  jira_keys = VALUES(jira_keys),
  merged_at = VALUES(merged_at),
  summary = VALUES(summary)`,
  deleteOwnershipFiles: `DELETE FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key = ?`,
  deleteOwnership: `DELETE FROM ${PR_OWNERSHIP_TABLE} WHERE pr_key = ?`,
  /**
   * The deletes of the rest of the trail of one pull request.
   *
   * The row and its files are the ownership; the decisions of the pull
   * request are the rest of what the app keeps about it. A trail that is
   * forgotten halfway is a trail that is still there.
   */
  deleteDeliveryEvents: `DELETE FROM ${DELIVERY_EVENT_TABLE} WHERE pr_key = ?`,
  /**
   * The deletes of a whole repository.
   *
   * A pull request is named by its key, `{repoUuid}:{prId}`, so the rows of
   * one repository are the rows whose key begins with the uuid of that
   * repository and a colon. The uuid carries no wildcard —
   * `repositoryPrefix` refuses one that does — so the pattern names the
   * rows of one repository and nothing else.
   */
  deleteOwnershipFilesOfRepository: `DELETE FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key LIKE ?`,
  deleteOwnershipOfRepository: `DELETE FROM ${PR_OWNERSHIP_TABLE} WHERE pr_key LIKE ?`,
  deleteDeliveryEventsOfRepository: `DELETE FROM ${DELIVERY_EVENT_TABLE} WHERE pr_key LIKE ?`,
  /** The deletes of a whole installation: every row of every table. */
  deleteAllOwnershipFiles: `DELETE FROM ${PR_OWNERSHIP_FILE_TABLE}`,
  deleteAllOwnership: `DELETE FROM ${PR_OWNERSHIP_TABLE}`,
  deleteAllDeliveryEvents: `DELETE FROM ${DELIVERY_EVENT_TABLE}`,
  deleteAllFileBugHistory: `DELETE FROM ${FILE_BUG_HISTORY_TABLE}`,
  insertOwnershipFiles: `INSERT INTO ${PR_OWNERSHIP_FILE_TABLE} (pr_key, file_path, module_prefix) VALUES `,
  updateOwnershipFile: `ON DUPLICATE KEY UPDATE module_prefix = VALUES(module_prefix)`,
  recordDeliveryEvent: `INSERT INTO ${DELIVERY_EVENT_TABLE} (pr_key, event_type, actor_id, occurred_at, detail)
VALUES (?, ?, ?, ?, ?)
ON DUPLICATE KEY UPDATE detail = VALUES(detail)`,
  insertFileBugHistory: `INSERT INTO ${FILE_BUG_HISTORY_TABLE} (file_path, bug_count, last_bug_at, last_pr_key) VALUES `,
  /**
   * The count is added to what is already there, and the newest bug wins
   * the date — and the pull request, because the two have to belong to the
   * same bug: a row that carries yesterday's date and last week's pull
   * request says the wrong thing about both.
   *
   * **The pull request is assigned first, on purpose.** The assignments of
   * an upsert are made in order, and each one sees what the ones before it
   * have already written. The pull request is compared against the date
   * that is *stored*, so it has to be decided before the date is
   * overwritten; the other order would compare the new date against itself
   * and always say yes.
   *
   * `VALUES()` is how the row that would have been inserted is named. The
   * engine is TiDB, which supports it.
   */
  updateFileBugHistory: `ON DUPLICATE KEY UPDATE
  bug_count = bug_count + VALUES(bug_count),
  last_pr_key = IF(VALUES(last_bug_at) >= COALESCE(last_bug_at, VALUES(last_bug_at)), VALUES(last_pr_key), last_pr_key),
  last_bug_at = GREATEST(COALESCE(last_bug_at, VALUES(last_bug_at)), VALUES(last_bug_at))`,
  readBugHistory: `SELECT file_path, bug_count, last_bug_at FROM ${FILE_BUG_HISTORY_TABLE} WHERE file_path IN `,
  /**
   * The files that carried the most bugs.
   *
   * The order is the order of the risk: the most bugs first, and the most
   * recent bug of the two first when the counts are the same. The list is
   * bounded by the caller, and the bound is on the rows the engine returns.
   */
  readTopBugHistory: `SELECT file_path, bug_count, last_bug_at FROM ${FILE_BUG_HISTORY_TABLE} WHERE file_path IS NOT NULL ORDER BY bug_count DESC, last_bug_at DESC LIMIT ?`,
  /**
   * The files of one module that carried bugs.
   *
   * The module is a **prefix** of the path of a file, and the pattern is
   * matched with `LIKE`: the wildcards of the prefix are escaped, and the
   * escape character is named in the statement.
   */
  readBugHistoryByPrefix: `SELECT file_path, bug_count, last_bug_at FROM ${FILE_BUG_HISTORY_TABLE} WHERE file_path LIKE ? ESCAPE '\\\\' ORDER BY bug_count DESC, last_bug_at DESC LIMIT ?`,
  /**
   * The files one pull request changed.
   *
   * The row of a pull request names the files it changed, and the list is
   * bounded by the caller.
   */
  readOwnershipFilesByPrKey: `SELECT file_path FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key = ? LIMIT ?`,
  /**
   * The attribution lookup.
   *
   * The two lists are marked, because a bug report names files *and* the
   * modules around them, and both are worth looking for. The mark is
   * replaced by the conditions of the lists that are not empty when the
   * statement is run, so the statement stays one statement.
   *
   * **A list that is empty is left out of the statement.** An `IN ()` with
   * nothing in it is not valid SQL, and a bug report that names only files
   * — or only a module — is an ordinary report, not a broken one. The
   * condition that is left out is the condition that had nothing to look
   * for.
   *
   * **A lookup that names a repository is scoped to it.** The rows of the
   * table belong to every repository the app is installed on, so a pull
   * request lookup adds a `pr_key LIKE ?` for the repository of the pull
   * request it names. The pattern is the one the deletes of a repository
   * use, and `repositoryPrefix` refuses a uuid that would reach past its
   * own repository.
   *
   * **One pull request is one row.** The lookup joins the pull requests to
   * the files they touched, and a pull request that touched ten files came
   * back ten times — so the ten rows the limit allows were one pull
   * request, and the candidates a ranking saw were a fraction of the ones
   * that existed. The rows are grouped by the pull request, so the limit
   * counts pull requests rather than files.
   */
  topBugAttribution: `SELECT o.pr_key, o.author_id, o.reviewer_id, o.jira_keys, o.merged_at, o.summary
FROM ${PR_OWNERSHIP_FILE_TABLE} f
JOIN ${PR_OWNERSHIP_TABLE} o ON o.pr_key = f.pr_key
WHERE __WHERE__
GROUP BY o.pr_key, o.author_id, o.reviewer_id, o.jira_keys, o.merged_at, o.summary
ORDER BY o.merged_at DESC
LIMIT ${BUG_ATTRIBUTION_LIMIT}`,
  readDeliveryEvents: `SELECT id, pr_key, event_type, actor_id, occurred_at, detail
FROM ${DELIVERY_EVENT_TABLE}
ORDER BY occurred_at DESC, id DESC
LIMIT ? OFFSET ?`,
  /**
   * The attribution of a bug.
   *
   * The attribution of a bug is a decision of the log, and the key of the
   * bug is inside the detail of that decision — so the rows are read by
   * their kind and the key is looked for in the detail.
   *
   * The key is looked for **in the engine** and not only in the answer: a
   * read that scanned a page of the log would find the newest bugs and
   * leave the older ones behind, and a bug that was traced a week ago would
   * then be read as a bug that was never traced. The pattern is bound as a
   * value, and the detail of every row that comes back is read again
   * afterwards, so a row that only looks like the one asked for is dropped.
   *
   * **The pattern names its escape character.** The key of a bug is a text
   * that may carry the wildcards of `LIKE` — a `%` or a `_` — and a
   * wildcard that was not escaped would match a text that is not the bug
   * that was asked about. The escape character is named in the statement,
   * and the pattern escapes the wildcards with it.
   */
  readBugAttributions: `SELECT pr_key, occurred_at, detail
FROM ${DELIVERY_EVENT_TABLE}
WHERE event_type = 'BUG_ATTRIBUTED'
AND detail LIKE ? ESCAPE '\\\\'
ORDER BY occurred_at DESC, id DESC
LIMIT ?`,
  /**
   * The ownership row of one pull request.
   *
   * The row is read by its key, which is the uuid of the repository and the
   * number of the pull request.
   */
  readOwnershipByPrKey: `SELECT pr_key, author_id, reviewer_id, jira_keys, merged_at, summary
FROM ${PR_OWNERSHIP_TABLE}
WHERE pr_key = ?`,
  countDeliveryEvents: `SELECT COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE}`,
  countDeliveryEventsByType: `SELECT event_type, COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE} GROUP BY event_type`,
  /**
   * The counts of what a delete is about to remove.
   *
   * A delete is asked to say how many rows it removed, and the engine
   * answers that with the rows it changed — but the answer of a write is
   * not the answer of every runtime, so the rows are counted before the
   * delete as well, and the count of the engine is preferred when it comes.
   *
   * The count of the whole installation carries a condition that is true of
   * every row, so that the statement of the whole installation is not the
   * same text as the statement of one pull request.
   */
  countOwnershipOfPullRequest: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_TABLE} WHERE pr_key = ?`,
  countOwnershipFilesOfPullRequest: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key = ?`,
  countDeliveryEventsOfPullRequest: `SELECT COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE} WHERE pr_key = ?`,
  countOwnershipOfRepository: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_TABLE} WHERE pr_key LIKE ?`,
  countOwnershipFilesOfRepository: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key LIKE ?`,
  countDeliveryEventsOfRepository: `SELECT COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE} WHERE pr_key LIKE ?`,
  countAllOwnership: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_TABLE} WHERE pr_key IS NOT NULL`,
  countAllOwnershipFiles: `SELECT COUNT(*) AS total FROM ${PR_OWNERSHIP_FILE_TABLE} WHERE pr_key IS NOT NULL`,
  countAllDeliveryEvents: `SELECT COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE} WHERE pr_key IS NOT NULL`,
  countAllFileBugHistory: `SELECT COUNT(*) AS total FROM ${FILE_BUG_HISTORY_TABLE} WHERE file_path IS NOT NULL`,
} as const;

/**
 * Whether the schema has been applied in this module instance.
 *
 * A Forge container is warm between invocations, so this memory outlives a
 * single invocation: the schema is applied once per module instance, and
 * applying it again is a no-op because the runner remembers what it has
 * applied.
 */
let schemaPromise: Promise<void> | null = null;

/**
 * Applies the schema, once per module instance.
 *
 * A failure is not remembered: the promise is dropped when it rejects, so a
 * transient failure of the DDL is tried again on the next call instead of
 * poisoning the container for as long as it lives.
 *
 * A failure is also not the platform's own error. The DDL path answers
 * with `SqlDataError('unavailable')` like every other path, so a caller
 * that branches on the code recognises it.
 *
 * @returns nothing; the promise is the same one every time it is called
 */
export function ensureSchema(): Promise<void> {
  if (schemaPromise === null) {
    schemaPromise = applySchema()
      .then(() => undefined)
      .catch((error: unknown) => {
        schemaPromise = null;
        throw new SqlDataError('unavailable', 'The durable store could not be reached.', error);
      });
  }
  return schemaPromise;
}

/**
 * A statement and the values bound to it.
 */
export interface BoundStatement {
  /** The statement, with its placeholders. */
  query: string;
  /** The values, in the order the placeholders take them. */
  params: Array<string | number | null>;
}

/**
 * The statement that writes the files of a pull request.
 *
 * The paths are normalised here, not by the caller: this statement is
 * exported, so the boundary has to be safe on its own. A file that is
 * written as `./src/a.ts` and looked for as `src/a.ts` is two rows of the
 * same file, and a file counted twice is a file that looks riskier than it
 * is.
 *
 * A list with nothing in it is refused: a statement with no rows is not a
 * statement the engine can run.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param files the paths it changed
 * @returns the statement and the values bound to it
 */
export function ownershipFilesStatement(
  prKey: string,
  files: readonly string[],
): BoundStatement {
  if (files.length === 0) {
    throw new SqlDataError('refused', 'A pull request cannot change no files.');
  }
  const placeholders = files.map(() => '(?, ?, ?)').join(', ');
  const params: Array<string | number | null> = [];
  for (const file of files) {
    const path = normalizePath(file);
    params.push(prKey, path, modulePrefixOf(path));
  }
  return {
    query: `${STATEMENTS.insertOwnershipFiles}${placeholders} ${STATEMENTS.updateOwnershipFile}`,
    params,
  };
}

/**
 * The statement that writes the bug history of some files.
 *
 * The paths are normalised here, for the same reason as the files of a pull
 * request: the boundary is safe on its own.
 *
 * @param entries the files that have been blamed
 * @returns the statement and the values bound to it
 */
export function bugHistoryStatement(entries: readonly BugHistoryEntryToSave[]): BoundStatement {
  if (entries.length === 0) {
    throw new SqlDataError('refused', 'A bug history cannot hold no files.');
  }
  const placeholders = entries.map(() => '(?, ?, ?, ?)').join(', ');
  const params: Array<string | number | null> = [];
  for (const entry of entries) {
    params.push(
      normalizePath(entry.filePath),
      entry.bugCountDelta,
      toSqlDateTime(entry.lastBugAt),
      entry.lastPrKey,
    );
  }
  return {
    query: `${STATEMENTS.insertFileBugHistory}${placeholders} ${STATEMENTS.updateFileBugHistory}`,
    params,
  };
}

/**
 * The statement that reads the bug history of some paths.
 *
 * The paths are normalised here, so that the file is looked for under the
 * spelling it was stored under.
 *
 * @param paths the paths to read
 * @returns the statement and the values bound to it
 */
export function bugHistoryReadStatement(paths: readonly string[]): BoundStatement {
  if (paths.length === 0) {
    throw new SqlDataError('refused', 'A bug history cannot be read for no paths.');
  }
  const placeholders = paths.map(() => '?').join(', ');
  return {
    query: `${STATEMENTS.readBugHistory}(${placeholders})`,
    params: paths.map((path) => normalizePath(path)),
  };
}

/**
 * The statement that looks for the pull requests that touched some files
 * or modules.
 *
 * A list that is empty is left out of the statement, because an `IN ()`
 * with nothing in it is not valid SQL — and a bug report that names only
 * files, or only a module, is an ordinary report.
 *
 * A repository that is named is one more condition, `AND`-ed with the
 * files and the modules: the rows of the table belong to every repository
 * the app is installed on, and a lookup for one pull request may not
 * answer with the rows of another repository that shares a module.
 *
 * @param paths the paths of the files to look for
 * @param modulePrefixes the modules to look for
 * @param repoUuid the repository to scope the answer to, when one is named
 * @returns the statement and the values bound to it
 */
export function attributionStatement(
  paths: readonly string[],
  modulePrefixes: readonly string[],
  repoUuid?: string,
): BoundStatement {
  const normalizedPaths = paths.map((path) => normalizePath(path));
  const normalizedModules = modulePrefixes.map((prefix) => normalizePath(prefix));

  const conditions: string[] = [];
  const params: Array<string | number | null> = [];
  if (normalizedPaths.length > 0) {
    conditions.push(`f.file_path IN (${normalizedPaths.map(() => '?').join(', ')})`);
    params.push(...normalizedPaths);
  }
  if (normalizedModules.length > 0) {
    conditions.push(`f.module_prefix IN (${normalizedModules.map(() => '?').join(', ')})`);
    params.push(...normalizedModules);
  }
  if (conditions.length === 0) {
    throw new SqlDataError('refused', 'An attribution lookup cannot look for nothing.');
  }

  let where = conditions.join(' OR ');
  if (repoUuid !== undefined) {
    where = `(${where}) AND f.pr_key LIKE ?`;
    params.push(repositoryPrefix(repoUuid));
  }

  return {
    query: STATEMENTS.topBugAttribution.replace('__WHERE__', where),
    params,
  };
}

/**
 * The number of bytes a text takes.
 *
 * @param text the text to measure
 * @returns its length in bytes, not in characters
 */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Refuses a value that does not fit the column it goes into.
 *
 * The columns count characters, not bytes, so the bound is a number of
 * characters. Refusing here means the caller gets a reason instead of an
 * error that looks like the store is down.
 *
 * @param value the value to check
 * @param limit how many characters the column holds
 * @param what the name of the value, for the sentence a person reads
 */
function assertFits(value: string, limit: number, what: string): void {
  if (value.length > limit) {
    throw new SqlDataError('too-large', `${what} cannot be longer than ${limit} characters.`);
  }
}

/**
 * The number a count column holds.
 *
 * A `BIGINT` may come back as a number or as a string, depending on how
 * the engine's driver hands it over. Both are read as a number, so a
 * count is never refused because of the spelling it arrived in.
 *
 * @param value the value the engine returned
 * @returns the number, or `null` when the value is not a number at all
 */
function asCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  // A count may arrive as a number, as an integer spelling, or as a
  // spelling with a fractional part that is zero: `3`, `'3'` and `'3.0'`
  // are the same count, and a count is never refused because of the way it
  // was written.
  if (typeof value === 'string' && /^-?\d+(?:\.0+)?$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

/**
 * The instant, as the engine stores it.
 *
 * The column is a `DATETIME` without a time zone, so the value is written
 * in UTC and read back as UTC. The two halves have to agree, or the
 * recency ordering of the Trace card would be off by the reader's own
 * time zone.
 *
 * @param value the instant to write
 * @returns the instant in the engine's format
 */
export function toSqlDateTime(value: Date): string {
  if (Number.isNaN(value.getTime())) {
    throw new SqlDataError('invalid', 'The instant is not an instant.');
  }
  return value.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * The instant, as the engine stores it — with the thousandth of a second.
 *
 * The delivery log holds a key of its own, so a trigger that is retried
 * writes one decision and not two. A key with the second in it would fold
 * two decisions taken in the same second into one row and lose the reason
 * of the first; the thousandth of a second is what the key needs to tell
 * one decision from another.
 *
 * @param value the instant to write
 * @returns the instant in the engine's format
 */
export function toSqlDateTimeMillis(value: Date): string {
  if (Number.isNaN(value.getTime())) {
    throw new SqlDataError('invalid', 'The instant is not an instant.');
  }
  return value.toISOString().slice(0, 23).replace('T', ' ');
}

/**
 * The instant, as the domain reads it.
 *
 * A value without a time zone is read as UTC, because that is how it was
 * written. A value that cannot be read at all comes back as `null`, and
 * the caller decides whether that is a row it refuses.
 *
 * @param value the value the engine returned
 * @returns the instant as an ISO 8601 string, or `null` when there is none
 */
export function fromSqlDateTime(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  if (text === '') {
    return null;
  }
  const carriesZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const withZone = carriesZone ? text : `${text.replace(' ', 'T')}Z`;
  const parsed = Date.parse(withZone);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/**
 * The module a file belongs to.
 *
 * The module prefix is what the Trace card groups by, so a file is grouped
 * with the module it belongs to and not with the whole repository. It is
 * the first two **directories** of the path, not the first two segments:
 * `src/core/invoice.ts` belongs to `src/core`, `tests/invoice.test.ts`
 * belongs to `tests`, and `README.md` belongs to no module at all.
 *
 * @param filePath the path of the file
 * @returns the module prefix, or an empty string when the path has none
 */
export function modulePrefixOf(filePath: string): string {
  const segments = filePath.split('/').filter((segment) => segment.length > 0);
  const directories = segments.slice(0, Math.max(segments.length - 1, 0));
  return directories.slice(0, 2).join('/');
}

/**
 * Runs a statement and hands back its rows.
 *
 * A statement that fails raises `SqlDataError` with the code
 * `unavailable`: the store could not answer. It never comes back as an
 * empty list.
 *
 * @param query the statement to run
 * @param params the values to bind
 * @param subject what the statement is about, for the sentence a person reads
 * @returns the rows the statement returned
 */
async function selectRows<Row>(
  query: string,
  params: readonly unknown[],
  subject: string,
): Promise<Row[]> {
  try {
    const result = await sql.prepare<Row>(query).bindParams(...params).execute();
    // The SDK types the rows of a statement as "the update answer when the
    // row type is the update answer, the rows otherwise". A generic row
    // type cannot settle that conditional, so the rows are narrowed here.
    return result.rows as Row[];
  } catch (error) {
    throw new SqlDataError(
      'unavailable',
      `The durable store could not answer for ${subject}.`,
      error,
    );
  }
}

/**
 * Runs a statement that writes.
 *
 * The answer of a write is the number of rows it changed, when the engine
 * reports one. The number is handed back so that a delete can say how much
 * it removed — and when the engine reports nothing, the number is `null`
 * and the caller falls back to the count it took before the write.
 *
 * @param query the statement to run
 * @param params the values to bind
 * @param subject what the statement is about, for the sentence a person reads
 * @returns how many rows the write changed, or `null` when the engine said nothing
 */
async function runWrite(
  query: string,
  params: readonly unknown[],
  subject: string,
): Promise<number | null> {
  try {
    const result = await sql.prepare<UpdateQueryResponse>(query).bindParams(...params).execute();
    return affectedRowsOf(result.rows);
  } catch (error) {
    throw new SqlDataError(
      'unavailable',
      `The durable store could not be written to for ${subject}.`,
      error,
    );
  }
}

/**
 * The number of rows a write changed.
 *
 * The rows of a write are the answer of the engine, and the answer is a
 * number when the engine reports one. A runtime that hands the rows of a
 * write back as a list has said nothing about the count, and `null` is what
 * that is read as — a count is never invented out of a list.
 *
 * @param rows the rows the engine answered with
 * @returns how many rows the write changed, or `null` when it is not known
 */
function affectedRowsOf(rows: unknown): number | null {
  if (typeof rows !== 'object' || rows === null || !('affectedRows' in rows)) {
    return null;
  }
  return asCount((rows as { affectedRows: unknown }).affectedRows);
}

/**
 * How many rows a statement counts.
 *
 * A `COUNT(*)` answers with exactly one row, so an answer without a row is
 * a malformed answer and not a table that holds nothing. It is refused
 * rather than read as zero, because zero is a number the caller would
 * report as what was removed.
 *
 * @param query the statement to run
 * @param params the values to bind
 * @param subject what the statement is about, for the sentence a person reads
 * @returns the number of rows the statement counted
 */
async function countRows(
  query: string,
  params: readonly unknown[],
  subject: string,
): Promise<number> {
  const rows = await selectRows<DeliveryEventTotalRow>(query, params, subject);
  const total = asCount(rows[0]?.total);
  if (total === null) {
    throw new SqlDataError('invalid', `The count of ${subject} does not make sense.`);
  }
  return total;
}

/**
 * What one delete did.
 */
interface TableDeletion {
  /** How many rows were removed. */
  removed: number;
  /** What could not be removed, when something could not. */
  failure: string | null;
}

/**
 * Counts the rows a delete is about to remove, removes them, and says what
 * happened.
 *
 * A delete that fails does not stop the deletes that follow: every table
 * stands on its own, and the rows that could not be removed are reported
 * rather than hidden behind the failure of another table.
 *
 * The count is part of the same bargain: a count that cannot be read means
 * the delete cannot run, so nothing of that table was removed either, and
 * that is reported the same way.
 *
 * @param countStatement the statement that counts the rows
 * @param countParams the values to bind to the count
 * @param deleteStatement the statement that removes the rows
 * @param deleteParams the values to bind to the delete
 * @param subject what the statement is about, for the sentence a person reads
 * @returns how many rows were removed, and what could not be removed
 */
async function deleteRows(
  countStatement: string,
  countParams: readonly unknown[],
  deleteStatement: string,
  deleteParams: readonly unknown[],
  subject: string,
): Promise<TableDeletion> {
  let before: number;
  try {
    before = await countRows(countStatement, countParams, subject);
  } catch (error) {
    // The delete never ran, so the rows are still there. The failure is
    // said out loud rather than thrown away with the counts of the tables
    // that went before it.
    return { removed: 0, failure: messageOf(error) };
  }
  try {
    const changed = await runWrite(deleteStatement, deleteParams, subject);
    return { removed: changed ?? before, failure: null };
  } catch (error) {
    // Nothing of this table was removed: the rows are still there. The
    // failure is said out loud, because a delete that is reported as done
    // and was not is the one answer a site must not get.
    return { removed: 0, failure: messageOf(error) };
  }
}

/**
 * What could not be removed, as a list.
 *
 * @param deletion what one delete did
 * @returns the failure, or nothing when the delete went through
 */
function failuresOf(deletion: TableDeletion): string[] {
  return deletion.failure === null ? [] : [deletion.failure];
}

/**
 * The message of what was thrown.
 *
 * @param error what was thrown
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}

/**
 * Whether the value is one of the decisions the app records.
 *
 * @param value the value to check
 * @returns whether it is one of them
 */
function isDeliveryEventType(value: unknown): value is DeliveryEventType {
  return (
    typeof value === 'string' && (DELIVERY_EVENT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Refuses a detail that is not a JSON object.
 *
 * The detail is what the dashboard reads to say why a decision was taken,
 * so it has to be readable as what it says it is.
 *
 * @param detail the detail to check
 */
function assertJsonObject(detail: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    throw new SqlDataError('refused', 'The detail of a decision has to be a JSON object.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SqlDataError('refused', 'The detail of a decision has to be a JSON object.');
  }
}

/**
 * Records a merged pull request.
 *
 * The row is written first and the files after it, so that a failure in
 * between leaves a pull request without its files rather than files
 * without a pull request.
 *
 * A pull request that is recorded twice is updated rather than refused:
 * the row is written with an upsert, and the files it had before are
 * removed before the new ones go in, so a pull request that changed fewer
 * files the second time does not keep the files it no longer has.
 *
 * A row that would not fit its column is refused: the description has to
 * be shortened by whoever wrote it, not here.
 *
 * @param record the merged pull request
 * @returns nothing
 */
export async function saveOwnership(record: OwnershipRecord): Promise<void> {
  if (record.files.length > MAX_OWNERSHIP_FILES) {
    throw new SqlDataError(
      'too-large',
      `A pull request cannot change more than ${MAX_OWNERSHIP_FILES} files.`,
    );
  }

  const jiraKeys = record.jiraKeys.join(',');
  assertFits(record.prKey, COLUMN_LIMITS.prKey, 'The key of a pull request');
  assertFits(record.authorId, COLUMN_LIMITS.authorId, 'The author of a pull request');
  if (record.reviewerId !== null) {
    assertFits(record.reviewerId, COLUMN_LIMITS.reviewerId, 'The reviewer of a pull request');
  }
  assertFits(jiraKeys, COLUMN_LIMITS.jiraKeys, 'The tickets of a pull request');
  assertFits(record.summary, COLUMN_LIMITS.summary, 'The summary of a pull request');

  // The path is stored the way every module spells it, so one file is one
  // row and one lookup finds it.
  const files = record.files.map((file) => normalizePath(file));
  for (const file of files) {
    assertFits(file, COLUMN_LIMITS.filePath, 'The path of a changed file');
    assertFits(modulePrefixOf(file), COLUMN_LIMITS.modulePrefix, 'The module of a changed file');
  }

  const row = [
    record.prKey,
    record.authorId,
    record.reviewerId,
    jiraKeys,
    toSqlDateTime(record.mergedAt),
    record.summary,
  ].join(' ');

  if (byteLength(row) > MAX_OWNERSHIP_BYTES) {
    throw new SqlDataError(
      'too-large',
      `The ownership row of a pull request cannot be larger than ${MAX_OWNERSHIP_BYTES} bytes.`,
    );
  }

  await ensureSchema();
  await runWrite(
    STATEMENTS.saveOwnership,
    [
      record.prKey,
      record.authorId,
      record.reviewerId,
      jiraKeys,
      toSqlDateTime(record.mergedAt),
      record.summary,
    ],
    `the pull request ${record.prKey}`,
  );

  await runWrite(STATEMENTS.deleteOwnershipFiles, [record.prKey], `the files of ${record.prKey}`);

  for (const chunk of chunks(files, FILES_PER_STATEMENT)) {
    const statement = ownershipFilesStatement(record.prKey, chunk);
    await runWrite(statement.query, statement.params, `the files of ${record.prKey}`);
  }
}

/**
 * How many rows of the trail a request removed.
 *
 * The count is by table, because the tables are what the trail is made of:
 * the ownership row, the files of the pull request, the decisions of the
 * pull request and the rows of the bug history.
 */
export interface TrailDeletion {
  /** The rows of the ownership table. */
  prOwnership: number;
  /** The rows of the files of the pull requests. */
  prOwnershipFile: number;
  /** The rows of the delivery log. */
  deliveryEvent: number;
  /** The rows of the bug history. */
  fileBugHistory: number;
}

/**
 * What a request removed, and what it could not.
 *
 * The engine has no transaction that spans the tables, so a delete that
 * fails halfway leaves the rows it did remove gone. The answer says so
 * instead of hiding the rows that went behind the failure of another
 * table: a delete that is reported as done and was not is the one answer
 * a site must not get.
 */
export interface TrailDeletionResult {
  /** The rows that were removed, by table. */
  removed: TrailDeletion;
  /** What could not be removed, said out loud. Empty when everything went. */
  failed: readonly string[];
}

/**
 * Forgets a merged pull request.
 *
 * The engine has no foreign keys, so the files go first and the pull
 * request after: the reverse order would leave files behind that point at
 * nothing.
 *
 * The rows are counted before they are removed, so the answer can say how
 * many rows went even when the engine does not report what its delete
 * changed.
 *
 * The two tables it removes are the ownership row and the files of the
 * pull request; the other two of the trail are the decisions and the bug
 * history, and they are zero here because this does not touch them.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns what was removed, and what could not be removed
 */
export async function deleteOwnership(prKey: string): Promise<TrailDeletionResult> {
  await ensureSchema();

  const files = await deleteRows(
    STATEMENTS.countOwnershipFilesOfPullRequest,
    [prKey],
    STATEMENTS.deleteOwnershipFiles,
    [prKey],
    `the files of ${prKey}`,
  );
  const ownership = await deleteRows(
    STATEMENTS.countOwnershipOfPullRequest,
    [prKey],
    STATEMENTS.deleteOwnership,
    [prKey],
    `the pull request ${prKey}`,
  );

  return {
    removed: {
      prOwnership: ownership.removed,
      prOwnershipFile: files.removed,
      deliveryEvent: 0,
      fileBugHistory: 0,
    },
    failed: [...failuresOf(files), ...failuresOf(ownership)],
  };
}

/**
 * Forgets the whole trail of one pull request.
 *
 * This is the trail of the pull request and nothing else: its ownership
 * row, its files and the decisions it was part of. The pull request itself,
 * its comments and its diff are not ours to delete — the app only deletes
 * its own record of them.
 *
 * **The bug history is not part of it.** The rows of that table are keyed
 * by the path of a file and their count is a total over every pull request
 * that ever touched that file, so a row cannot be split between the pull
 * requests that filled it: deleting it would take the counts of the pull
 * requests that were not named, and keeping it leaves a row that names a
 * pull request that is gone. The trail of one pull request is the row, the
 * files and the decisions, and the counter of the files belongs to the
 * files.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns what was removed, and what could not be removed
 */
export async function deleteTrailOfPullRequest(prKey: string): Promise<TrailDeletionResult> {
  await ensureSchema();

  const ownership = await deleteOwnership(prKey);
  const events = await deleteRows(
    STATEMENTS.countDeliveryEventsOfPullRequest,
    [prKey],
    STATEMENTS.deleteDeliveryEvents,
    [prKey],
    `the decisions of ${prKey}`,
  );

  return {
    removed: {
      prOwnership: ownership.removed.prOwnership,
      prOwnershipFile: ownership.removed.prOwnershipFile,
      deliveryEvent: events.removed,
      fileBugHistory: 0,
    },
    failed: [...ownership.failed, ...failuresOf(events)],
  };
}

/**
 * Forgets the trail of every pull request of one repository.
 *
 * The rows of a repository are the rows whose key begins with the uuid of
 * that repository, because a key is `{repoUuid}:{prId}`. The uuid carries
 * no wildcard — a uuid that does is refused — so the pattern names the
 * rows of one repository and the rows of no other.
 *
 * The bug history is not part of it, for the same reason it is not part of
 * the trail of one pull request: its rows are keyed by the path of a file
 * and belong to the file, not to a repository.
 *
 * @param repoUuid the repository, as the uuid the platform spells
 * @returns what was removed, and what could not be removed
 */
export async function deleteTrailOfRepository(repoUuid: string): Promise<TrailDeletionResult> {
  const prefix = repositoryPrefix(repoUuid);
  await ensureSchema();

  const files = await deleteRows(
    STATEMENTS.countOwnershipFilesOfRepository,
    [prefix],
    STATEMENTS.deleteOwnershipFilesOfRepository,
    [prefix],
    'the files of the repository',
  );
  const ownership = await deleteRows(
    STATEMENTS.countOwnershipOfRepository,
    [prefix],
    STATEMENTS.deleteOwnershipOfRepository,
    [prefix],
    'the pull requests of the repository',
  );
  const events = await deleteRows(
    STATEMENTS.countDeliveryEventsOfRepository,
    [prefix],
    STATEMENTS.deleteDeliveryEventsOfRepository,
    [prefix],
    'the decisions of the repository',
  );

  return {
    removed: {
      prOwnership: ownership.removed,
      prOwnershipFile: files.removed,
      deliveryEvent: events.removed,
      fileBugHistory: 0,
    },
    failed: [...failuresOf(files), ...failuresOf(ownership), ...failuresOf(events)],
  };
}

/**
 * Forgets every row of the database of the app.
 *
 * This is the whole installation and nothing else: the rows of the app's
 * own database, the bug history among them — the counter of the files
 * belongs to the installation here, because the installation is every file
 * there is. The other app has a database of its own — the two do not share
 * one — so the rows of the other app are not touched by this.
 *
 * @returns what was removed, and what could not be removed
 */
export async function deleteTrailOfInstallation(): Promise<TrailDeletionResult> {
  await ensureSchema();

  const files = await deleteRows(
    STATEMENTS.countAllOwnershipFiles,
    [],
    STATEMENTS.deleteAllOwnershipFiles,
    [],
    'the files of the installation',
  );
  const ownership = await deleteRows(
    STATEMENTS.countAllOwnership,
    [],
    STATEMENTS.deleteAllOwnership,
    [],
    'the ownership rows of the installation',
  );
  const events = await deleteRows(
    STATEMENTS.countAllDeliveryEvents,
    [],
    STATEMENTS.deleteAllDeliveryEvents,
    [],
    'the decisions of the installation',
  );
  const history = await deleteRows(
    STATEMENTS.countAllFileBugHistory,
    [],
    STATEMENTS.deleteAllFileBugHistory,
    [],
    'the bug history of the installation',
  );

  return {
    removed: {
      prOwnership: ownership.removed,
      prOwnershipFile: files.removed,
      deliveryEvent: events.removed,
      fileBugHistory: history.removed,
    },
    failed: [
      ...failuresOf(files),
      ...failuresOf(ownership),
      ...failuresOf(events),
      ...failuresOf(history),
    ],
  };
}

/**
 * The pattern that names the rows of one repository.
 *
 * A key is `{repoUuid}:{prId}`, so the rows of one repository are the rows
 * whose key begins with the uuid of that repository and a colon.
 *
 * The uuid carries no wildcard: a `%` or an `_` in it would make the
 * pattern name rows of another repository as well, a `\` in it would
 * escape the pattern, and a `:` in it would make the pattern reach past
 * the uuid it names — so a uuid that carries one is refused rather than
 * repaired.
 *
 * The braces the platform spells the uuid with are taken off here, once:
 * the keys of the rows carry the uuid without them. A uuid that still
 * carries braces after that is refused: it is not a uuid the platform
 * spells, and unwrapping it again would name rows that are not there.
 *
 * @param repoUuid the repository, as the uuid the platform spells
 * @returns the pattern that names the rows of that repository
 */
function repositoryPrefix(repoUuid: string): string {
  const uuid = unwrapUuid(repoUuid.trim());
  if (uuid.length === 0) {
    throw new SqlDataError('refused', 'The repository needs a uuid.');
  }
  if (uuid.startsWith('{') || uuid.endsWith('}')) {
    throw new SqlDataError('refused', 'The uuid of a repository cannot carry braces.');
  }
  if (/[%_\\:]/.test(uuid)) {
    throw new SqlDataError('refused', 'The uuid of a repository cannot carry a wildcard.');
  }
  return `${uuid}:%`;
}

/**
 * Records a decision the app took.
 *
 * @param event the decision
 * @returns nothing
 */
export async function recordDeliveryEvent(event: DeliveryEventRecord): Promise<void> {
  if (!isDeliveryEventType(event.eventType)) {
    throw new SqlDataError('refused', 'The decision is not one the app records.');
  }
  assertFits(event.prKey, COLUMN_LIMITS.prKey, 'The key of a pull request');
  assertFits(event.actorId, COLUMN_LIMITS.actorId, 'The actor of a decision');
  assertFits(event.detail, COLUMN_LIMITS.detail, 'The detail of a decision');
  assertJsonObject(event.detail);

  await ensureSchema();
  await runWrite(
    STATEMENTS.recordDeliveryEvent,
    [
      event.prKey,
      event.eventType,
      event.actorId,
      toSqlDateTimeMillis(event.occurredAt),
      event.detail,
    ],
    `the decision ${event.eventType} of ${event.prKey}`,
  );
}

/**
 * Records the bugs a file has carried.
 *
 * The count is added to what is already there, and the newest bug wins the
 * date and the pull request: a file that was blamed in an old pull request
 * and again yesterday carries both bugs, and points at yesterday.
 *
 * @param entries the files that have been blamed
 * @returns nothing
 */
export async function upsertFileBugHistory(entries: BugHistoryEntryToSave[]): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  for (const entry of entries) {
    assertFits(
      normalizePath(entry.filePath),
      COLUMN_LIMITS.filePath,
      'The path of a blamed file',
    );
    assertFits(entry.lastPrKey, COLUMN_LIMITS.prKey, 'The pull request of a blamed file');
    if (!Number.isInteger(entry.bugCountDelta) || entry.bugCountDelta < 0) {
      throw new SqlDataError('refused', 'The number of bugs of a file has to be a whole number.');
    }
  }

  await ensureSchema();
  for (const chunk of chunks(entries, FILES_PER_STATEMENT)) {
    const statement = bugHistoryStatement(chunk);
    await runWrite(statement.query, statement.params, 'the bug history of the files');
  }
}

/**
 * The bug history of the files that are given.
 *
 * This is the closed loop with the Check module: the risk ranking reads
 * what comes back here, so a file that has been blamed before is ranked
 * above a file that has not.
 *
 * A file with no history is not in the answer: it is a file with no
 * recorded risk, and the ranking says so by treating it as a file with
 * no bugs rather than as a file with a bug count of zero that was stored.
 *
 * @param paths the paths to read
 * @returns the history of the paths that have some
 */
export async function readBugHistory(paths: readonly string[]): Promise<BugHistoryEntry[]> {
  if (paths.length === 0) {
    return [];
  }

  await ensureSchema();
  // The chunks are independent reads, so they are made together.
  const chunksOfRows = await Promise.all(
    chunks(paths, FILES_PER_STATEMENT).map(async (chunk) => {
      const statement = bugHistoryReadStatement(chunk);
      return await selectRows<BugHistoryRow>(
        statement.query,
        statement.params,
        'the bug history of the files',
      );
    }),
  );
  const rows = chunksOfRows.flat();

  return rows.map((row) => bugHistoryEntryOf(row));
}

/**
 * The files that carried the most bugs.
 *
 * This is the answer for a caller that names no file: the hot part of the
 * installation, as the history of it knows it. The list is bounded, and the
 * bound is on the rows the engine returns.
 *
 * @param limit how many files are to be read at most
 * @returns the files that carried the most bugs, the worst first
 */
export async function readTopBugHistory(limit: number): Promise<BugHistoryEntry[]> {
  await ensureSchema();
  const rows = await selectRows<BugHistoryRow>(
    STATEMENTS.readTopBugHistory,
    [boundedLimit(limit)],
    'the bug history of the whole installation',
  );

  return rows.map((row) => bugHistoryEntryOf(row));
}

/**
 * The files of one module that carried bugs.
 *
 * The module is a prefix of the path of a file: `src/core` names the files
 * under `src/core/`. The wildcards of the prefix are escaped, so that a
 * module whose name carries one does not match a file of another module.
 *
 * @param prefix the module to look for
 * @param limit how many files are to be read at most
 * @returns the files of the module that carried bugs, the worst first
 */
export async function readBugHistoryByPrefix(
  prefix: string,
  limit: number,
): Promise<BugHistoryEntry[]> {
  const normalized = normalizePath(prefix);
  if (normalized.length === 0) {
    return [];
  }

  await ensureSchema();
  const rows = await selectRows<BugHistoryRow>(
    STATEMENTS.readBugHistoryByPrefix,
    [`${escapeLikeWildcards(normalized)}/%`, boundedLimit(limit)],
    'the bug history of the files of a module',
  );

  return rows.map((row) => bugHistoryEntryOf(row));
}

/**
 * The files one pull request changed.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param limit how many files are to be read at most
 * @returns the paths of the files the pull request changed
 */
export async function readOwnershipFilesByPrKey(
  prKey: string,
  limit: number,
): Promise<string[]> {
  await ensureSchema();
  const rows = await selectRows<OwnershipFileRow>(
    STATEMENTS.readOwnershipFilesByPrKey,
    [prKey, boundedLimit(limit)],
    'the files of a pull request',
  );

  const files: string[] = [];
  for (const row of rows) {
    if (typeof row.file_path !== 'string') {
      throw new SqlDataError('invalid', 'The file row of a pull request does not make sense.');
    }
    if (!files.includes(row.file_path)) files.push(row.file_path);
  }

  return files;
}

/**
 * The bound of a read that asks for a number of rows.
 *
 * A bound that is not a whole number, or that is not positive, is refused:
 * a read of no rows answers a question nobody asked, and a read of every
 * row is the read that a `SELECT` has to finish inside five seconds.
 *
 * @param limit the bound the caller asked for
 * @returns the bound to bind
 */
function boundedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new SqlDataError('refused', 'The number of rows to read has to be a whole number.');
  }
  return Math.min(limit, FILES_PER_STATEMENT);
}

/**
 * One entry of the bug history, as a row spells it.
 *
 * A row that does not make sense is refused rather than repaired: a count of
 * bugs that is not a number, or a date that is neither a date nor nothing,
 * is a row this version cannot read.
 *
 * @param row the row of the history
 * @returns the entry of the history
 */
function bugHistoryEntryOf(row: BugHistoryRow): BugHistoryEntry {
  const bugCount = asCount(row.bug_count);
  if (typeof row.file_path !== 'string' || bugCount === null) {
    throw new SqlDataError('invalid', 'The bug history row does not make sense.');
  }
  const lastBugAt = fromSqlDateTime(row.last_bug_at);
  if (lastBugAt === null && row.last_bug_at !== null && row.last_bug_at !== undefined) {
    throw new SqlDataError('invalid', 'The bug history row does not make sense.');
  }
  return {
    path: row.file_path,
    bugCount,
    lastBugAt,
  };
}

/**
 * The pull requests that touched the same files or modules, most recent
 * first.
 *
 * A bug report names files and the modules around them, and both are worth
 * looking for: the file that changed, and the module it belongs to.
 *
 * The lookup stops at ten rows: the Trace card shows the ten most likely
 * origins, and a `SELECT` that has to finish inside five seconds is not
 * one that asks for every pull request that ever touched a file.
 *
 * @param query the files and the modules to look for
 * @returns the pull requests, most recent first
 */
export async function topBugAttribution(
  query: AttributionQuery,
): Promise<AttributionCandidate[]> {
  if (query.paths.length === 0 && query.modulePrefixes.length === 0) {
    return [];
  }
  if (query.paths.length > MAX_ATTRIBUTION_ITEMS) {
    throw new SqlDataError(
      'too-large',
      `An attribution lookup cannot name more than ${MAX_ATTRIBUTION_ITEMS} files.`,
    );
  }
  if (query.modulePrefixes.length > MAX_ATTRIBUTION_ITEMS) {
    throw new SqlDataError(
      'too-large',
      `An attribution lookup cannot name more than ${MAX_ATTRIBUTION_ITEMS} modules.`,
    );
  }

  await ensureSchema();
  const statement = attributionStatement(query.paths, query.modulePrefixes, query.repoUuid);
  const rows = await selectRows<AttributionRow>(
    statement.query,
    statement.params,
    'the pull requests that touched the files',
  );

  const candidates: AttributionCandidate[] = [];
  // **One pull request is one candidate.** The statement groups the rows by
  // the pull request, and this is the second half of the same rule: a row
  // that names a pull request that is already in the list is not a second
  // candidate, and the list keeps the first of them.
  const seen = new Set<string>();
  for (const row of rows) {
    const mergedAt = fromSqlDateTime(row.merged_at);
    if (
      typeof row.pr_key !== 'string' ||
      typeof row.author_id !== 'string' ||
      typeof row.jira_keys !== 'string' ||
      typeof row.summary !== 'string' ||
      mergedAt === null
    ) {
      throw new SqlDataError('invalid', 'The ownership row does not make sense.');
    }
    if (row.reviewer_id !== null && typeof row.reviewer_id !== 'string') {
      throw new SqlDataError('invalid', 'The ownership row does not make sense.');
    }
    if (seen.has(row.pr_key)) continue;
    seen.add(row.pr_key);
    candidates.push({
      prKey: row.pr_key,
      authorId: row.author_id,
      reviewerId: row.reviewer_id,
      jiraKeys: row.jira_keys.length > 0 ? row.jira_keys.split(',') : [],
      mergedAt,
      summary: row.summary,
    });
  }
  return candidates;
}

/**
 * One page of the delivery log, most recent first.
 *
 * The log is paged rather than read whole: it grows with every decision
 * the app takes, and a `SELECT` that has to finish inside five seconds is
 * not one that fetches the whole log.
 *
 * A row that holds a decision this version of the app does not know is
 * skipped and counted: the log outlives the deployments that wrote it, and
 * one decision of a kind this version cannot name must not cost the
 * dashboard the whole page.
 *
 * **A short page is not the end of the log.** The rows that are skipped
 * make a page shorter than it asked for, so the page says whether the log
 * holds rows past it: `hasMore` is the answer.
 *
 * @param page the page to read
 * @returns the rows of that page, how many were skipped, and whether the
 *   log holds rows past it
 */
export async function readDeliveryEvents(page: {
  limit: number;
  offset: number;
}): Promise<DeliveryEventPage> {
  if (!Number.isFinite(page.limit) || !Number.isFinite(page.offset)) {
    throw new SqlDataError('invalid', 'The page of the delivery log is not a number.');
  }
  const limit = Math.min(Math.max(Math.trunc(page.limit), 0), MAX_PAGE_SIZE);
  const offset = Math.min(Math.max(Math.trunc(page.offset), 0), MAX_PAGE_OFFSET);

  await ensureSchema();
  // One row more than the page holds, so that the page can say whether
  // the log holds rows past it. A row that comes back after the page is
  // the sign, and it is not read.
  const rows = await selectRows<DeliveryEventRowRaw>(
    STATEMENTS.readDeliveryEvents,
    [limit + 1, offset],
    'the delivery log',
  );
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);

  const known: DeliveryEventRow[] = [];
  let unknownTypeCount = 0;
  for (const row of pageRows) {
    const id = asCount(row.id);
    const occurredAt = fromSqlDateTime(row.occurred_at);
    if (
      id === null ||
      // The number of a row is a `BIGINT`, and a number past the safe
      // range cannot be held exactly by a JavaScript number. Such a row
      // is refused rather than read as a number that is not the one that
      // is stored.
      !Number.isSafeInteger(id) ||
      typeof row.pr_key !== 'string' ||
      typeof row.actor_id !== 'string' ||
      typeof row.detail !== 'string' ||
      occurredAt === null
    ) {
      throw new SqlDataError('invalid', 'The delivery row does not make sense.');
    }
    if (!isDeliveryEventType(row.event_type)) {
      if (typeof row.event_type !== 'string') {
        throw new SqlDataError('invalid', 'The delivery row does not make sense.');
      }
      unknownTypeCount += 1;
      continue;
    }
    known.push({
      id,
      prKey: row.pr_key,
      eventType: row.event_type,
      actorId: row.actor_id,
      occurredAt,
      detail: row.detail,
    });
  }

  return { rows: known, unknownTypeCount, hasMore };
}

/**
 * The ownership row of one pull request.
 */
export interface OwnershipRecordRead {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The account that wrote it. */
  authorId: string;
  /** The account that reviewed it, when there was one. */
  reviewerId: string | null;
  /** The tickets it carried, such as `PROJ-114`. */
  jiraKeys: string[];
  /** When it landed, as an ISO 8601 instant. */
  mergedAt: string | null;
  /** One line about what it was for. */
  summary: string;
}

/**
 * One attribution of a bug.
 *
 * The attribution is what the Trace module decided when a bug was traced to
 * a pull request: which pull request, when, and where the ranking came
 * from.
 */
export interface BugAttributionRecord {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** When the attribution was made, as an ISO 8601 instant. */
  occurredAt: string;
  /** Where the ranking came from: the model, or the fallback. */
  source: 'model' | 'fallback' | null;
  /**
   * How many bugs the files of the report had carried **before** this bug,
   * as the decision wrote it down. `null` when the decision holds no count.
   */
  priorBugs: number | null;
}

/**
 * How many attributions of bugs are read at once.
 *
 * The read is bounded, and it is bounded on the rows that are **about the
 * bug asked for**: the engine only answers with the decisions that name it,
 * so the bound is about how many times one bug was traced and not about how
 * many bugs the log holds.
 */
export const BUG_ATTRIBUTION_ROWS = 100;

/**
 * Reads the attribution of a bug.
 *
 * The attribution is a decision of the log, and the key of the bug is inside
 * the detail of that decision. The rows are read by their kind and by the
 * key the detail holds, so a decision this version cannot read is skipped
 * rather than read as a decision about every bug.
 *
 * The newest decision wins: a bug that was traced again is traced to the
 * pull request of the last time.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the attribution of the bug, or `null` when nothing was traced to it
 */
export async function readBugAttribution(
  issueKey: string,
): Promise<BugAttributionRecord | null> {
  await ensureSchema();
  const rows = await selectRows<BugAttributionRowRaw>(
    STATEMENTS.readBugAttributions,
    [attributionPatternOf(issueKey), BUG_ATTRIBUTION_ROWS],
    'the attribution of a bug',
  );

  for (const row of rows) {
    if (typeof row.pr_key !== 'string' || row.pr_key.length === 0) {
      throw new SqlDataError('invalid', 'The attribution of the bug does not make sense.');
    }
    const occurredAt = fromSqlDateTime(row.occurred_at);
    if (occurredAt === null) {
      throw new SqlDataError('invalid', 'The attribution of the bug does not make sense.');
    }
    if (typeof row.detail !== 'string') {
      throw new SqlDataError('invalid', 'The attribution of the bug does not make sense.');
    }

    const detail = attributionDetailOf(row.detail);
    if (detail === null || detail.issue !== issueKey) continue;

    return { prKey: row.pr_key, occurredAt, source: detail.source, priorBugs: detail.priorBugs };
  }

  return null;
}

/**
 * The pattern that finds the decisions about one bug.
 *
 * The detail of a decision is a small JSON object, and the bug is written
 * into it as a member. The pattern is the text the writer would have
 * written — the key is put through `JSON.stringify`, so a key that carries
 * a quote or a backslash is written the way the writer writes it — and it is
 * bound as a value, never written into the statement.
 *
 * **The wildcards of the key are escaped.** The pattern is matched with
 * `LIKE`, and the key of a bug may carry the wildcards of `LIKE` itself: a
 * `%` or a `_` of the key would match any text, and the read would answer
 * with the decisions about other bugs. The key is therefore escaped with the
 * escape character the statement names — the backslash — so that the
 * pattern matches the key and only the key.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the pattern the engine looks for
 */
function attributionPatternOf(issueKey: string): string {
  return `%"issue":${escapeLikeWildcards(JSON.stringify(issueKey))}%`;
}

/**
 * Escapes the wildcards of a text that is matched with `LIKE`.
 *
 * The escape character is the backslash, and it is the one the statement
 * names. A backslash is escaped first, so that the backslashes this
 * function writes are not escaped again.
 *
 * @param text the text to escape
 * @returns the text with the wildcards escaped
 */
function escapeLikeWildcards(text: string): string {
  let escaped = '';
  for (const character of text) {
    if (character === '\\' || character === '%' || character === '_') {
      escaped += `\\${character}`;
      continue;
    }
    escaped += character;
  }
  return escaped;
}

/**
 * The bug a decision of the log is about.
 *
 * @param detail the detail of the decision
 * @returns the key of the bug, where the ranking came from and the count of
 *   bugs the files carried before it, or `null` when the detail is not one
 *   this version can read. A count that is not a non-negative integer is
 *   `null`: it is an unknown count and never a reason to refuse the decision.
 */
function attributionDetailOf(detail: string): {
  issue: string;
  source: 'model' | 'fallback' | null;
  priorBugs: number | null;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  const issue = record['issue'];
  if (typeof issue !== 'string') return null;

  const source = record['source'];
  if (source !== 'model' && source !== 'fallback' && source !== null) return null;

  const prior = record['priorBugs'];
  const priorBugs = typeof prior === 'number' && Number.isInteger(prior) && prior >= 0 ? prior : null;

  return { issue, source, priorBugs };
}

/**
 * Reads the ownership row of one pull request.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns the row, or `null` when the pull request was never recorded
 */
export async function readOwnershipByPrKey(prKey: string): Promise<OwnershipRecordRead | null> {
  await ensureSchema();
  const rows = await selectRows<OwnershipRowRaw>(
    STATEMENTS.readOwnershipByPrKey,
    [prKey],
    `the pull request ${prKey}`,
  );

  const row = rows[0];
  if (row === undefined) return null;

  if (
    typeof row.pr_key !== 'string' ||
    typeof row.author_id !== 'string' ||
    typeof row.jira_keys !== 'string' ||
    typeof row.summary !== 'string' ||
    (row.reviewer_id !== null && typeof row.reviewer_id !== 'string')
  ) {
    throw new SqlDataError('invalid', 'The ownership row of the pull request does not make sense.');
  }

  const mergedAt = fromSqlDateTime(row.merged_at);

  return {
    prKey: row.pr_key,
    authorId: row.author_id,
    reviewerId: row.reviewer_id,
    jiraKeys: row.jira_keys.length === 0 ? [] : row.jira_keys.split(','),
    mergedAt,
    summary: row.summary,
  };
}

/**
 * How many decisions the app has recorded.
 *
 * The count is a scan of the log, which is the one read here that grows
 * with the app: the log holds one row per decision, and a decision is
 * something a person has to take for it to be there at all.
 *
 * A `COUNT(*)` answers with exactly one row, so an answer without a row is
 * a malformed answer and not a log that holds nothing. It is refused
 * rather than read as zero, because zero decisions is a number the
 * dashboard would draw.
 *
 * @returns the number of rows in the delivery log
 */
export async function countDeliveryEvents(): Promise<number> {
  await ensureSchema();
  const rows = await selectRows<DeliveryEventTotalRow>(
    STATEMENTS.countDeliveryEvents,
    [],
    'the count of the delivery log',
  );
  const total = asCount(rows[0]?.total);
  if (total === null) {
    throw new SqlDataError('invalid', 'The count of the delivery log does not make sense.');
  }
  return total;
}

/**
 * How many times each decision has been recorded.
 *
 * This is an aggregate read at read time, not a stored metric: the
 * numbers live in the delivery log, and the log is the only thing that
 * holds them.
 *
 * A decision this version of the app does not know is counted apart: it
 * is not folded into a decision it is not, and it does not cost the
 * dashboard the counts it does know.
 *
 * @returns the count of every decision, and how many are of an unknown kind
 */
export async function countDeliveryEventsByType(): Promise<DeliveryEventCounts> {
  await ensureSchema();
  const rows = await selectRows<DeliveryEventCountRow>(
    STATEMENTS.countDeliveryEventsByType,
    [],
    'the count of the decisions of every kind',
  );

  const counts: DeliveryEventCount[] = [];
  let unknownTypeCount = 0;
  for (const row of rows) {
    const total = asCount(row.total);
    if (total === null) {
      throw new SqlDataError('invalid', 'The count of the delivery log does not make sense.');
    }
    if (!isDeliveryEventType(row.event_type)) {
      if (typeof row.event_type !== 'string') {
        throw new SqlDataError('invalid', 'The count of the delivery log does not make sense.');
      }
      unknownTypeCount += total;
      continue;
    }
    counts.push({ eventType: row.event_type, count: total });
  }

  return { counts, unknownTypeCount };
}

/**
 * Splits a list into chunks of at most a given size.
 *
 * @param entries the list to split
 * @param size the largest chunk
 * @returns the chunks, in order
 */
function chunks<T>(entries: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < entries.length; index += size) {
    result.push(entries.slice(index, index + size));
  }
  return result;
}
