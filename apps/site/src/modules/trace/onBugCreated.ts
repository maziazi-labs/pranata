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
 * 4. the **trail**: the ownership of a merged pull request, carried into
 *    the ticket by a person, is written into this app's own database as a
 *    candidate — the pull request app may not be read from here, so the
 *    candidate rows of this app are its own;
 * 5. the **candidates**: the merged pull requests that touched the files
 *    or the modules the report names;
 * 6. the **ranking**: the model says which of them probably caused the
 *    bug, and the answer is grounded in the candidates;
 * 7. the **history**: what this app's own database knows about the files
 *    the bug is about;
 * 8. the **decision**: the attribution is written in the delivery log,
 *    with the state of the history at that moment;
 * 9. the **history of the files**: the files the bug names carry the bug
 *    from now on, in this app's own database.
 *
 * **The history of the files is written by this app and read back by this
 * app, in this app's own database.** The reader of the history is in the
 * app that writes it, and both read and write the same database. The count
 * is carried in the decision. **No ranking consumes it yet**: the ranking
 * that would weigh it — the risk ranking of the Check module — still lives
 * in the pull request app, which reads the history out of *its* own
 * database, where this app's blame does not reach it, and says so in its
 * own module README.
 *
 * The decision is written **before** the history is written, on purpose: the
 * decision is what says that the bug has been attributed, and a bug that is
 * attributed twice carries a count of two for one bug. A failure of the
 * history therefore costs a missing count in the history of the files, and
 * it is said out loud; the other order would cost a count that is wrong.
 *
 * **The handler never throws.** A handler that throws is a handler the
 * platform runs again, and a run that is run again counts the same bug
 * twice.
 *
 * **The trail is read from the description the platform hands over.** A
 * trigger runs as the app, and `api.asUser()` — the only grant that may
 * read a ticket — does not exist in a trigger; the app's own grant is
 * forbidden in this app. So the comments of the ticket are not readable
 * here, and a trail that is pasted into a comment is a trail this handler
 * does not see. The trail has to be in the description of the ticket.
 */

import { readTextField } from '../../api/adf';
import {
  MAX_ATTRIBUTION_ITEMS,
  MAX_OWNERSHIP_FILES,
  readBugHistory,
  readDeliveryEvents,
  recordDeliveryEvent,
  saveOwnership,
  topBugAttribution,
  upsertFileBugHistory,
} from '../../../../../src/data/ownershipRepo';
import type {
  AttributionCandidate,
  BugHistoryEntryToSave,
  OwnershipRecord,
} from '../../../../../src/data/ownershipRepo';
import { COLUMN_LIMITS } from '../../../../../src/data/sqlSchema';
import { parseTrailEnvelope } from '../../../../../src/core/traceEnvelope';
import type { TrailEnvelope } from '../../../../../src/core/traceEnvelope';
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
 * How many tickets a carried trail writes down.
 *
 * The row of a pull request holds the tickets it carried, and the column
 * holds a bounded number of characters: a trail that names more tickets
 * than fit is written with the ones that fit, and the rest are left out.
 */
const MAX_JIRA_KEYS = 8;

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

  // 4. The trail a person carried into the ticket. The pull request app
  // wrote the ownership of the merged pull request into **its** database,
  // and this app may not read it — so the candidate row of that pull
  // request is written here, into **this** app's own database, before the
  // lookup that reads it.
  const trail = parseTrailEnvelope(description);
  if (trail !== null) {
    await writeCandidateRows(issue.key, trail);
  }
  const trailFiles = trail === null ? [] : trail.files;

  // 5. The candidates: the files the report names, and the files of the
  // trail — the report may name no file at all, and the trail is then the
  // only thing that says which pull request the bug is about.
  const lookupPaths = pathsOf(scope.paths, trailFiles);
  if (lookupPaths.length === 0 && scope.modulePrefixes.length === 0) {
    console.warn(`pranata: ${issue.key}: ${REASON_ATTRIBUTION_NO_SCOPE}`);
    return;
  }
  const paths = lookupPaths.slice(0, MAX_ATTRIBUTION_ITEMS);
  if (paths.length < lookupPaths.length) {
    console.warn(
      `pranata: ${issue.key}: ${lookupPaths.length - paths.length} file(s) were left out of the lookup`,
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

  const blamedPaths = blamedPathsOf(scope.paths, trailFiles);

  // 8. The history of the files, read in **this** app's own database. The
  // reader of the history is in the app that writes it: the site app writes
  // the blame of these files below, into its own database, and it reads
  // them back from that same database, so what this app knows about a file
  // is never a number it holds somewhere else.
  const priorBugs = await readPriorBugs(blamedPaths);

  const decided = await recordAttribution(
    issue.key,
    result.cause.prKey,
    paths.length,
    result.source,
    priorBugs,
    occurredAt,
  );
  if (!decided) {
    // The decision could not be written, so the history of the files is left alone:
    // a bug that is counted without a decision behind it is a bug that a
    // run of the trigger that is run again counts twice.
    return;
  }
  await recordBugHistory(blamedPaths, result.cause.prKey, occurredAt);
}

/**
 * The number of bugs the files of a bug had already carried.
 *
 * The number is the **highest** count of the files, not the sum of them: one
 * bug that touched two files is written in two rows, and a sum would count
 * it twice.
 *
 * **A history that was not read is `null` and not a zero.** A zero says the
 * files carried nothing, and a count of nothing the app does not know is not
 * the same thing: a history that could not be read, a list of files to read
 * that is empty, and a history that holds no row for the files are all
 * `null`, because the app read no count at all.
 *
 * The function is exported so that the rule can be tested on its own: the
 * handler always reaches it with a file to read, and the rule of an empty
 * list is a rule of the count, not of the handler.
 *
 * @param paths the files that carry the bug
 * @returns the number of bugs the files had carried, or `null` when no count was read
 */
export async function readPriorBugs(paths: readonly string[]): Promise<number | null> {
  if (paths.length === 0) return null;
  try {
    const entries = await readBugHistory(paths);
    if (entries.length === 0) return null;
    let highest = 0;
    for (const entry of entries) {
      if (entry.bugCount > highest) highest = entry.bugCount;
    }
    return highest;
  } catch (error) {
    console.warn(`pranata: the bug history could not be read: ${messageOf(error)}`);
    return null;
  }
}

/**
 * The files of a report and of a trail, the report's first.
 *
 * The report names the file the bug is about; the trail names the files the
 * pull request changed. Both are worth looking for, and the report's file is
 * the one that is kept when there is only room for some of them.
 *
 * @param reportPaths the files the report names
 * @param trailFiles the files the trail names
 * @returns the files, without a repeat
 */
function pathsOf(reportPaths: readonly string[], trailFiles: readonly string[]): string[] {
  const paths: string[] = [];
  for (const path of [...reportPaths, ...trailFiles]) {
    if (paths.includes(path)) continue;
    paths.push(path);
  }
  return paths;
}

/**
 * The files that carry the bug from now on.
 *
 * The files of the report are the ones that carry it. A report that names
 * no file at all names none, and the files of the trail are then what the
 * bug is about — the person carried the trail into this ticket because the
 * bug is about that pull request.
 *
 * @param reportPaths the files the report names
 * @param trailFiles the files the trail names
 * @returns the files that carry the bug
 */
function blamedPathsOf(reportPaths: readonly string[], trailFiles: readonly string[]): string[] {
  const paths = reportPaths.length > 0 ? reportPaths : trailFiles;
  return paths.slice(0, MAX_ATTRIBUTION_ITEMS);
}

/**
 * Writes the candidate row of a carried trail into this app's own database.
 *
 * The row is the ownership of a merged pull request, and it is written with
 * the facts the trail carries: the pull request, the account that wrote it,
 * the account that approved it, the ticket it carried, when it landed, and
 * the files it changed. The row is written **before** the lookup that reads
 * it, so that the attribution of the bug finds it.
 *
 * A row that does not fit is refused by the store, and the refusal is said
 * out loud: a bug whose trail could not be written is a bug the app does
 * not know the origin of, and it says so rather than guessing one.
 *
 * @param issueKey the key of the bug
 * @param trail the trail a person carried into the ticket
 * @returns nothing
 */
async function writeCandidateRows(issueKey: string, trail: TrailEnvelope): Promise<void> {
  const record: OwnershipRecord = {
    prKey: trail.prKey.slice(0, COLUMN_LIMITS.prKey),
    authorId: trail.authorId.slice(0, COLUMN_LIMITS.authorId),
    reviewerId:
      trail.approverId === null ? null : trail.approverId.slice(0, COLUMN_LIMITS.reviewerId),
    jiraKeys: trail.jiraKeys.slice(0, MAX_JIRA_KEYS),
    mergedAt: new Date(trail.mergedAt),
    summary: fitSummary(trail.title),
    files: trail.files.slice(0, MAX_OWNERSHIP_FILES),
  };

  try {
    await saveOwnership(record);
  } catch (error) {
    console.warn(`pranata: the trail of ${issueKey} was not written: ${messageOf(error)}`);
  }
}

/**
 * The title of a pull request, cut to the row it goes into.
 *
 * The column of the summary holds a bounded number of characters, and a
 * title of the platform is bound by neither: the title is cut until it
 * fits, because a trail whose title does not fit is a trail whose pull
 * request cannot be written down at all.
 *
 * @param title the title of the pull request
 * @returns the title that fits
 */
function fitSummary(title: string): string {
  const summary = title.trim();
  if (summary.length <= COLUMN_LIMITS.summary) return summary;
  return [...summary].slice(0, COLUMN_LIMITS.summary).join('');
}

/**
 * Writes the attribution down in the delivery log.
 *
 * The decision is written with the moment the bug happened, so that a
 * trigger that is run again writes one decision and not two.
 *
 * The decision carries the number of bugs the files of the bug had already
 * carried, which this app read out of its own history. It is the state of
 * the history at the moment of the decision, and it is read from the same
 * database the blame is written to. **No ranking consumes that count yet**:
 * the ranking that would weigh it lives in the pull request app.
 *
 * @param issueKey the key of the bug
 * @param prKey the pull request the bug is attributed to
 * @param files how many files the report named
 * @param source where the ranking came from
 * @param priorBugs the number of bugs the files had carried before this one
 * @param occurredAt when the bug happened
 * @returns whether the decision was written
 */
async function recordAttribution(
  issueKey: string,
  prKey: string,
  files: number,
  source: 'model' | 'fallback' | null,
  priorBugs: number | null,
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
      detail: JSON.stringify({ issue: issueKey, files, source, priorBugs }),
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
 * This is the history of the files in this app: the files the bug is about
 * carry it from now on, and this app reads that history back out of its own
 * database — the number of bugs a file carried is read before the next
 * decision that names it. **No ranking consumes that count yet**: the
 * ranking that would weigh it lives in the pull request app.
 *
 * The count is a **delta**: a file that carried three bugs and is blamed
 * again is written with `1`.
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
