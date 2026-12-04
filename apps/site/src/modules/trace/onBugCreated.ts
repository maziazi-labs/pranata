/**
 * The handler of the bug report.
 *
 * The platform calls this when a Jira issue is created. The handler is the
 * **entry of the attribution**: it finds the pull requests that touched the
 * files the report names, has them ranked, and writes down what the bug
 * says about the files it is about.
 *
 * The order of the handler:
 *
 * 1. the **self-generated guard** — the first statement, as it is of every
 *    handler;
 * 2. the **filter**: only a bug or an incident is attributed, because a
 *    story and a task are not bugs;
 * 3. the **cache**: a bug that has already been attributed is not asked
 *    about again;
 * 4. the **candidates**: the merged pull requests that touched the files
 *    or the modules the report names;
 * 5. the **ranking**: the model says which of them probably caused the
 *    bug, and the answer is grounded in the candidates;
 * 6. the **decision**: the attribution is written in the delivery log;
 * 7. the **closed loop**: the files the bug names carry the bug from now
 *    on, and the Check module ranks them higher.
 *
 * The decision is written **before** the closed loop, on purpose: the
 * decision is what says that the bug has been attributed, and a bug that is
 * attributed twice carries a count of two for one bug. A failure of the
 * closed loop therefore costs a missing risk weight, and it is said out
 * loud; the other order would cost a count that is wrong.
 *
 * **The handler never throws.** A handler that throws is a handler the
 * platform runs again, and a run that is run again counts the same bug
 * twice.
 */

import { readTextField } from '../../api/adf';
import {
  MAX_ATTRIBUTION_ITEMS,
  readDeliveryEvents,
  recordDeliveryEvent,
  topBugAttribution,
  upsertFileBugHistory,
} from '../../../../../src/data/ownershipRepo';
import type { AttributionCandidate, BugHistoryEntryToSave } from '../../../../../src/data/ownershipRepo';
import {
  REASON_ATTRIBUTION_NO_SCOPE,
  attributeBug,
  extractBugScope,
} from './attribution';

/**
 * The kinds of issue that are bugs.
 *
 * A story and a task are work that is not broken, and attributing a bug to
 * a pull request that a story asked for is a wrong answer, not a rough one.
 */
const BUG_ISSUE_TYPES = ['bug', 'incident'] as const;

/**
 * How many decisions of the delivery log the cache of the attribution reads.
 *
 * The cache is the delivery log itself: the log is the one thing this
 * handler can write that says a bug has already been attributed, and the
 * rows of the log are read newest first. The bound is what a busy app
 * writes in a while, and a bug that was attributed longer ago than that is
 * asked about again.
 */
const CACHE_PAGES = 3;

/** How many decisions one page of the cache holds. */
const CACHE_PAGE_SIZE = 100;

/**
 * The fields of the issue the handler reads.
 */
export interface BugIssueFields {
  /** The kind of the issue. */
  issuetype?: { name?: string } | string;
  /** The title of the issue. */
  summary?: string;
  /** The description of the issue, as a text or as a document. */
  description?: unknown;
  /** When the issue was created. */
  created?: string;
}

/**
 * The issue the event is about.
 *
 * Only the fields the handler reads are named; the rest of the issue is
 * carried by the platform and is not used here.
 */
export interface BugIssue {
  /** The key of the issue, such as `PROJ-114`. */
  key?: string;
  /** The fields of the issue. */
  fields?: BugIssueFields;
}

/**
 * An issue whose key could be read.
 */
export interface ReadBugIssue {
  /** The key of the issue, such as `PROJ-114`. */
  key: string;
  /** The fields of the issue. */
  fields?: BugIssueFields | undefined;
}

/**
 * The payload of a bug report.
 *
 * Only the fields the handler reads are named; the rest of the payload is
 * carried by the platform and is not used here.
 */
export interface BugCreatedEvent {
  /** Whether the app itself caused this event. */
  selfGenerated?: boolean;
  /** The event that happened, for example `avi:jira:created:issue`. */
  eventType?: string;
  /** The issue that was created. */
  issue?: BugIssue;
}

/**
 * Attributes a bug to the pull request that probably caused it.
 *
 * @param event the event the platform delivered
 * @returns nothing; what was done is written down, not returned
 */
export async function onBugCreated(event: BugCreatedEvent): Promise<void> {
  if (event.selfGenerated) return;

  const issue = issueOf(event);
  if (issue === null) return;

  const issueType = issueTypeOf(issue);
  if (issueType === null) {
    // The kind of the issue could not be read, so the issue is not known to
    // be a bug. It is said out loud rather than left out quietly.
    console.warn(`pranata: the kind of ${issue.key} could not be read`);
    return;
  }
  if (!isBugIssue(issueType)) return;

  const title = issue.fields?.summary ?? '';
  const description = readTextField(issue.fields?.description) ?? '';
  const occurredAt = createdAtOf(issue) ?? new Date();

  const cached = await readAttributionCache(issue.key);
  if (cached === 'unreadable') {
    // The cache of the attribution could not be read, so nothing is sent to
    // the model: a bug that is asked about twice is a bug that is counted
    // twice.
    console.warn(`pranata: the cache of the attribution of ${issue.key} could not be read`);
    return;
  }
  if (cached === 'hit') {
    // The bug has already been attributed. Nothing is asked again.
    return;
  }

  const scope = extractBugScope(`${title}\n${description}`);
  if (scope.paths.length === 0 && scope.modulePrefixes.length === 0) {
    console.warn(`pranata: ${issue.key}: ${REASON_ATTRIBUTION_NO_SCOPE}`);
    return;
  }
  const paths = scope.paths.slice(0, MAX_ATTRIBUTION_ITEMS);
  if (paths.length < scope.paths.length) {
    console.warn(
      `pranata: ${issue.key}: ${scope.paths.length - paths.length} file(s) of the report were left out of the lookup`,
    );
  }

  let candidates: AttributionCandidate[];
  try {
    candidates = await topBugAttribution({
      paths,
      modulePrefixes: scope.modulePrefixes,
    });
  } catch (error) {
    // The candidates could not be read. A store that cannot answer is not
    // a store that found nothing, so the bug is not attributed to nobody:
    // it is not attributed at all.
    console.warn(
      `pranata: the candidates of ${issue.key} could not be read: ${messageOf(error)}`,
    );
    return;
  }

  const result = await attributeBug({
    issueKey: issue.key,
    title,
    description,
    candidates,
  });
  for (const degradation of result.degradations) {
    console.warn(`pranata: ${issue.key}: ${degradation.reason}`);
  }
  if (result.outcome !== 'attributed' || result.cause === null) return;

  const decided = await recordAttribution(
    issue.key,
    result.cause.prKey,
    paths.length,
    result.source,
    occurredAt,
  );
  if (!decided) {
    // The decision could not be written, so the closed loop is left alone:
    // a bug that is counted without a decision behind it is a bug that a
    // run of the trigger that is run again counts twice.
    return;
  }
  await recordBugHistory(paths, result.cause.prKey, occurredAt);
}

/**
 * Writes the attribution down in the delivery log.
 *
 * The decision is written with the moment the bug happened, so that a
 * trigger that is run again writes one decision and not two.
 *
 * @param issueKey the key of the bug
 * @param prKey the pull request the bug is attributed to
 * @param files how many files the report named
 * @param source where the ranking came from
 * @param occurredAt when the bug happened
 * @returns whether the decision was written
 */
async function recordAttribution(
  issueKey: string,
  prKey: string,
  files: number,
  source: 'model' | 'fallback' | null,
  occurredAt: Date,
): Promise<boolean> {
  try {
    await recordDeliveryEvent({
      prKey,
      eventType: 'BUG_ATTRIBUTED',
      // No person decided this: the app attributed the bug on its own, and
      // the log says so with an empty actor rather than a guessed one.
      actorId: '',
      occurredAt,
      detail: JSON.stringify({ issue: issueKey, files, source }),
    });
    return true;
  } catch (error) {
    console.warn(`pranata: the attribution of ${issueKey} could not be written: ${messageOf(error)}`);
    return false;
  }
}

/**
 * Writes the bug down in the history of the files it is about.
 *
 * This is the closed loop with the Check module: the risk ranking reads
 * what comes back from here, so a file that has been blamed before is
 * ranked above a file that has not.
 *
 * @param paths the files the report named
 * @param prKey the pull request the bug is attributed to
 * @param occurredAt when the bug happened
 * @returns nothing
 */
async function recordBugHistory(
  paths: readonly string[],
  prKey: string,
  occurredAt: Date,
): Promise<void> {
  if (paths.length === 0) return;
  const entries: BugHistoryEntryToSave[] = paths.map((filePath) => ({
    filePath,
    bugCountDelta: 1,
    lastBugAt: occurredAt,
    lastPrKey: prKey,
  }));
  try {
    await upsertFileBugHistory(entries);
  } catch (error) {
    console.warn(`pranata: the bug history could not be written: ${messageOf(error)}`);
  }
}

/**
 * Whether the bug has already been attributed.
 *
 * The cache of the attribution is the delivery log: the log is the one
 * thing this handler writes that says a bug has been attributed, and its
 * rows are read newest first. The store does not hand out a write scope for
 * a Jira event, so the cache of the app cannot be used here.
 *
 * @param issueKey the key of the bug
 * @returns whether the bug has been attributed, or that the cache could not be read
 */
async function readAttributionCache(
  issueKey: string,
): Promise<'miss' | 'hit' | 'unreadable'> {
  let pages;
  try {
    // The pages are independent reads, so they are made together.
    pages = await Promise.all(
      Array.from({ length: CACHE_PAGES }, (_unused, index) =>
        readDeliveryEvents({ limit: CACHE_PAGE_SIZE, offset: index * CACHE_PAGE_SIZE }),
      ),
    );
  } catch {
    return 'unreadable';
  }

  for (const page of pages) {
    for (const row of page.rows) {
      if (row.eventType !== 'BUG_ATTRIBUTED') continue;
      if (namesIssue(row.detail, issueKey)) return 'hit';
    }
  }
  return 'miss';
}

/**
 * Whether a decision of the log is about a bug.
 *
 * @param detail the detail of the decision
 * @param issueKey the key of the bug
 * @returns whether the decision is about that bug
 */
function namesIssue(detail: string, issueKey: string): boolean {
  try {
    const parsed: unknown = JSON.parse(detail);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const issue = (parsed as Record<string, unknown>)['issue'];
    return typeof issue === 'string' && issue === issueKey;
  } catch {
    // A detail that is not a JSON object is a detail this version cannot
    // read, and it is not read as one.
    return false;
  }
}

/**
 * The issue the event is about.
 *
 * @param event the event the platform delivered
 * @returns the issue, or `null` when the event carries none
 */
function issueOf(event: BugCreatedEvent): ReadBugIssue | null {
  const issue = event.issue;
  if (issue === undefined || issue === null) return null;
  if (typeof issue.key !== 'string' || issue.key.trim().length === 0) return null;
  return { key: issue.key, fields: issue.fields };
}

/**
 * The kind of the issue.
 *
 * @param issue the issue
 * @returns the kind, or `null` when it could not be read
 */
function issueTypeOf(issue: ReadBugIssue): string | null {
  const issuetype = issue.fields?.issuetype;
  if (typeof issuetype === 'string') {
    return issuetype.trim().length === 0 ? null : issuetype.trim();
  }
  const name = issuetype?.name;
  if (typeof name !== 'string' || name.trim().length === 0) return null;
  return name.trim();
}

/**
 * Whether the issue is a bug.
 *
 * @param issueType the kind of the issue
 * @returns whether the issue is a bug or an incident
 */
function isBugIssue(issueType: string): boolean {
  const name = issueType.toLowerCase();
  return BUG_ISSUE_TYPES.some((bugType) => bugType === name);
}

/**
 * When the bug happened.
 *
 * @param issue the issue
 * @returns the moment the issue was created, or `null` when the platform says none
 */
function createdAtOf(issue: ReadBugIssue): Date | null {
  const created = issue.fields?.created;
  if (typeof created !== 'string' || created.trim().length === 0) return null;
  const parsed = Date.parse(created);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed);
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
