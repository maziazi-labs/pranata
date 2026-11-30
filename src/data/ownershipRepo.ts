/**
 * The `@forge/sql` repository of Pranata.
 *
 * The Trace module reads and writes the durable index of what has been
 * merged, and the Check module reads the bug history out of it. This module
 * is the only place in `src/` that talks to `@forge/sql`, and it is the
 * only place that knows the shape of the tables.
 *
 * The rules that shape it:
 *
 * - **One statement per query.** Every string in this file is a single
 *   statement. The platform does not accept two statements in one query,
 *   and a query that grows a second statement is a query that fails.
 * - **No foreign keys, so deletes clean up themselves.** The engine cannot
 *   cascade, so a row in `pr_ownership` and its rows in
 *   `pr_ownership_file` are removed by hand, in that order.
 * - **A read that can grow is limited.** The bug attribution lookup stops at
 *   ten rows and the dashboard pages; a `SELECT` that has to finish inside
 *   five seconds is one that never asks for the whole table.
 * - **A failure is not an empty table.** A query that fails raises
 *   `SqlDataError`. It never comes back as an empty list, because an empty
 *   list is what the dashboard would draw as "nothing has happened yet" —
 *   and a store that cannot answer must not look like a store that found
 *   nothing.
 * - **What comes back is checked.** A row is read into the domain only
 *   after it has been checked, because a row is data and data is checked
 *   before it is believed.
 * - **The row is bounded.** An ownership row is under 1 KB, a delivery
 *   detail is bounded, a pull request has a bounded number of files, and a
 *   page has a bounded size. A value that does not fit is refused with a
 *   reason rather than truncated: a truncated row is a row that lies.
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
import {
  applySchema,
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

/** How many bytes the detail of a delivery event may take. */
export const MAX_DETAIL_BYTES = 1024;

/** How many changed files one pull request may contribute. */
export const MAX_OWNERSHIP_FILES = 500;

/** How many file rows one statement may insert. */
export const FILES_PER_STATEMENT = 100;

/** How many rows the bug attribution lookup may return. */
export const BUG_ATTRIBUTION_LIMIT = 10;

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
   */
  constructor(code: SqlDataErrorCode, message: string) {
    super(message);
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
  /** When it was decided. */
  occurredAt: Date;
  /** A small JSON object with the detail of the decision. */
  detail: string;
}

/** One file that has been blamed. */
export interface BugHistoryEntryToSave {
  /** The path of the file, as the repository spells it. */
  filePath: string;
  /** How many bugs it has carried. */
  bugCount: number;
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

/** How many times each decision has been recorded. */
export interface DeliveryEventCount {
  /** What was decided. */
  eventType: DeliveryEventType;
  /** How many times. */
  count: number;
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

/** The row of `delivery_event`. */
interface DeliveryEventRowRaw {
  id: unknown;
  pr_key: unknown;
  event_type: unknown;
  actor_id: unknown;
  occurred_at: unknown;
  detail: unknown;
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
  insertOwnershipFiles: `INSERT INTO ${PR_OWNERSHIP_FILE_TABLE} (pr_key, file_path, module_prefix) VALUES `,
  recordDeliveryEvent: `INSERT INTO ${DELIVERY_EVENT_TABLE} (pr_key, event_type, actor_id, occurred_at, detail)
VALUES (?, ?, ?, ?, ?)`,
  upsertFileBugHistory: `INSERT INTO ${FILE_BUG_HISTORY_TABLE} (file_path, bug_count, last_bug_at, last_pr_key)
VALUES (?, ?, ?, ?)
ON DUPLICATE KEY UPDATE
  bug_count = bug_count + VALUES(bug_count),
  last_bug_at = GREATEST(COALESCE(last_bug_at, VALUES(last_bug_at)), VALUES(last_bug_at)),
  last_pr_key = VALUES(last_pr_key)`,
  readBugHistory: `SELECT file_path, bug_count, last_bug_at FROM ${FILE_BUG_HISTORY_TABLE} WHERE file_path IN `,
  topBugAttribution: `SELECT o.pr_key, o.author_id, o.reviewer_id, o.jira_keys, o.merged_at, o.summary
FROM ${PR_OWNERSHIP_FILE_TABLE} f
JOIN ${PR_OWNERSHIP_TABLE} o ON o.pr_key = f.pr_key
WHERE f.file_path = ?
ORDER BY o.merged_at DESC
LIMIT ${BUG_ATTRIBUTION_LIMIT}`,
  readDeliveryEvents: `SELECT id, pr_key, event_type, actor_id, occurred_at, detail
FROM ${DELIVERY_EVENT_TABLE}
ORDER BY occurred_at DESC, id DESC
LIMIT ? OFFSET ?`,
  countDeliveryEvents: `SELECT COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE}`,
  countDeliveryEventsByType: `SELECT event_type, COUNT(*) AS total FROM ${DELIVERY_EVENT_TABLE} GROUP BY event_type`,
} as const;

/**
 * Whether the schema has been applied in this invocation.
 *
 * The schema is applied once per invocation, before the first statement:
 * a caller cannot forget it, and applying it twice is a no-op because the
 * runner remembers what it has applied.
 */
let schemaPromise: Promise<void> | null = null;

/**
 * Applies the schema, once per invocation.
 *
 * @returns nothing; the promise is the same one every time it is called
 */
export function ensureSchema(): Promise<void> {
  if (schemaPromise === null) {
    schemaPromise = applySchema().then(() => undefined);
  }
  return schemaPromise;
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
  return value.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * The instant, as the domain reads it.
 *
 * @param value the value the engine returned
 * @returns the instant as an ISO 8601 string, or `null` when there is none
 */
export function fromSqlDateTime(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }
  const parsed = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/**
 * The first two segments of a path.
 *
 * The module prefix is what the Trace card groups by, so a file is grouped
 * with the module it belongs to and not with the whole repository.
 *
 * @param filePath the path of the file
 * @returns the module prefix, or an empty string when the path has none
 */
export function modulePrefixOf(filePath: string): string {
  const segments = filePath.split('/').filter((segment) => segment.length > 0);
  return segments.slice(0, 2).join('/');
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
 * @returns the rows the statement returned
 */
async function selectRows<Row>(query: string, params: readonly unknown[]): Promise<Row[]> {
  try {
    const result = await sql.prepare<Row>(query).bindParams(...params).execute();
    // The SDK types the rows of a statement as "the update answer when the
    // row type is the update answer, the rows otherwise". A generic row
    // type cannot settle that conditional, so the rows are narrowed here.
    return result.rows as Row[];
  } catch (error) {
    throw new SqlDataError(
      'unavailable',
      `The durable store could not answer: ${error instanceof Error ? error.message : 'the query failed'}`,
    );
  }
}

/**
 * Runs a statement that writes.
 *
 * @param query the statement to run
 * @param params the values to bind
 * @returns nothing
 */
async function runWrite(query: string, params: readonly unknown[]): Promise<void> {
  try {
    await sql.prepare<UpdateQueryResponse>(query).bindParams(...params).execute();
  } catch (error) {
    throw new SqlDataError(
      'unavailable',
      `The durable store could not be written to: ${error instanceof Error ? error.message : 'the query failed'}`,
    );
  }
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
 * Records a merged pull request.
 *
 * The row is written first and the files after it, so that a failure in
 * between leaves a pull request without its files rather than files
 * without a pull request.
 *
 * A row that would be larger than {@link MAX_OWNERSHIP_BYTES} is refused:
 * the description has to be shortened by whoever wrote it, not here.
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
  await runWrite(STATEMENTS.saveOwnership, [
    record.prKey,
    record.authorId,
    record.reviewerId,
    jiraKeys,
    toSqlDateTime(record.mergedAt),
    record.summary,
  ]);

  for (const chunk of chunks(record.files, FILES_PER_STATEMENT)) {
    const placeholders = chunk.map(() => '(?, ?, ?)').join(', ');
    const params: unknown[] = [];
    for (const file of chunk) {
      params.push(record.prKey, file, modulePrefixOf(file));
    }
    await runWrite(`${STATEMENTS.insertOwnershipFiles}${placeholders}`, params);
  }
}

/**
 * Forgets a merged pull request.
 *
 * The engine has no foreign keys, so the files go first and the pull
 * request after: the reverse order would leave files behind that point at
 * nothing.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns nothing
 */
export async function deleteOwnership(prKey: string): Promise<void> {
  await ensureSchema();
  await runWrite(STATEMENTS.deleteOwnershipFiles, [prKey]);
  await runWrite(STATEMENTS.deleteOwnership, [prKey]);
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
  if (byteLength(event.detail) > MAX_DETAIL_BYTES) {
    throw new SqlDataError(
      'too-large',
      `The detail of a decision cannot be larger than ${MAX_DETAIL_BYTES} bytes.`,
    );
  }

  await ensureSchema();
  await runWrite(STATEMENTS.recordDeliveryEvent, [
    event.prKey,
    event.eventType,
    event.actorId,
    toSqlDateTime(event.occurredAt),
    event.detail,
  ]);
}

/**
 * Records the bugs a file has carried.
 *
 * The count is added to what is already there, and the newest bug wins the
 * date: a file that was blamed in an old pull request and again yesterday
 * carries both bugs and the date of yesterday.
 *
 * @param entries the files that have been blamed
 * @returns nothing
 */
export async function upsertFileBugHistory(entries: BugHistoryEntryToSave[]): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  await ensureSchema();
  for (const entry of entries) {
    await runWrite(STATEMENTS.upsertFileBugHistory, [
      entry.filePath,
      entry.bugCount,
      toSqlDateTime(entry.lastBugAt),
      entry.lastPrKey,
    ]);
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
  const rows: BugHistoryRow[] = [];
  for (const chunk of chunks(paths, FILES_PER_STATEMENT)) {
    const placeholders = chunk.map(() => '?').join(', ');
    rows.push(
      ...(await selectRows<BugHistoryRow>(
        `${STATEMENTS.readBugHistory}(${placeholders})`,
        [...chunk],
      )),
    );
  }

  return rows.map((row) => {
    if (typeof row.file_path !== 'string' || typeof row.bug_count !== 'number') {
      throw new SqlDataError('invalid', 'The bug history row does not make sense.');
    }
    return {
      path: row.file_path,
      bugCount: row.bug_count,
      lastBugAt: fromSqlDateTime(row.last_bug_at),
    };
  });
}

/**
 * The pull requests that touched the same file, most recent first.
 *
 * The lookup stops at ten rows: the Trace card shows the ten most likely
 * origins, and a `SELECT` that has to finish inside five seconds is not
 * one that asks for every pull request that ever touched a file.
 *
 * @param filePath the path of the file
 * @returns the pull requests, most recent first
 */
export async function topBugAttribution(filePath: string): Promise<AttributionCandidate[]> {
  await ensureSchema();
  const rows = await selectRows<AttributionRow>(STATEMENTS.topBugAttribution, [filePath]);

  return rows.map((row) => {
    const mergedAt = row.merged_at;
    if (
      typeof row.pr_key !== 'string' ||
      typeof row.author_id !== 'string' ||
      !(
        typeof mergedAt === 'string' ||
        mergedAt instanceof Date ||
        mergedAt === null
      )
    ) {
      throw new SqlDataError('invalid', 'The ownership row does not make sense.');
    }
    return {
      prKey: row.pr_key,
      authorId: row.author_id,
      reviewerId: typeof row.reviewer_id === 'string' ? row.reviewer_id : null,
      jiraKeys:
        typeof row.jira_keys === 'string' && row.jira_keys.length > 0
          ? row.jira_keys.split(',')
          : [],
      mergedAt: fromSqlDateTime(row.merged_at) ?? '',
      summary: typeof row.summary === 'string' ? row.summary : '',
    };
  });
}

/**
 * One page of the delivery log, most recent first.
 *
 * The log is paged rather than read whole: it grows with every decision
 * the app takes, and a `SELECT` that has to finish inside five seconds is
 * not one that fetches the whole log.
 *
 * @param page the page to read
 * @returns the rows of that page
 */
export async function readDeliveryEvents(page: {
  limit: number;
  offset: number;
}): Promise<DeliveryEventRow[]> {
  const limit = Math.min(Math.max(Math.trunc(page.limit), 0), MAX_PAGE_SIZE);
  const offset = Math.min(Math.max(Math.trunc(page.offset), 0), MAX_PAGE_OFFSET);

  await ensureSchema();
  const rows = await selectRows<DeliveryEventRowRaw>(STATEMENTS.readDeliveryEvents, [
    limit,
    offset,
  ]);

  return rows.map((row) => {
    if (typeof row.id !== 'number' || typeof row.pr_key !== 'string') {
      throw new SqlDataError('invalid', 'The delivery row does not make sense.');
    }
    if (!isDeliveryEventType(row.event_type)) {
      throw new SqlDataError('invalid', 'The delivery row holds a decision the app never records.');
    }
    return {
      id: row.id,
      prKey: row.pr_key,
      eventType: row.event_type,
      actorId: typeof row.actor_id === 'string' ? row.actor_id : '',
      occurredAt: fromSqlDateTime(row.occurred_at) ?? '',
      detail: typeof row.detail === 'string' ? row.detail : '',
    };
  });
}

/**
 * How many decisions the app has recorded.
 *
 * @returns the number of rows in the delivery log
 */
export async function countDeliveryEvents(): Promise<number> {
  await ensureSchema();
  const rows = await selectRows<DeliveryEventTotalRow>(STATEMENTS.countDeliveryEvents, []);
  const total = rows[0]?.total;
  if (typeof total !== 'number') {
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
 * @returns the count of every decision that has been recorded
 */
export async function countDeliveryEventsByType(): Promise<DeliveryEventCount[]> {
  await ensureSchema();
  const rows = await selectRows<DeliveryEventCountRow>(STATEMENTS.countDeliveryEventsByType, []);

  return rows.map((row) => {
    if (!isDeliveryEventType(row.event_type) || typeof row.total !== 'number') {
      throw new SqlDataError('invalid', 'The count of the delivery log does not make sense.');
    }
    return { eventType: row.event_type, count: row.total };
  });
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
