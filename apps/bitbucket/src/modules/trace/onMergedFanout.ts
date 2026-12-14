/**
 * The fan-out of the merge event.
 *
 * The platform calls this when a pull request lands. The handler does four
 * things, and each of them stands on its own:
 *
 * 1. it writes down **who owns the work** — the account that wrote the pull
 *    request, the account that approved it, the ticket it carried and the
 *    files it changed — into the durable tables of `@forge/sql`;
 * 2. it leaves **the trail of the work** in a comment on the pull request,
 *    as a block of text a person carries into the ticket of the bug: the
 *    app that reads Jira may not read Bitbucket, and this app may not read
 *    Jira, so the copy of the trail is carried by a person;
 * 3. it writes down the **decision** in the delivery log, so that every
 *    number the dashboard shows has a row it can be counted from;
 * 4. it calls the **overlap radar** of the Watch module, because a pull
 *    request that lands under the feet of a pull request that is still open
 *    is a fact the author of the open one has to know;
 * 5. it **cleans the store** of everything the pull request left behind.
 *
 * One event drives two modules, and the fan-out happens **inside one
 * handler**: the platform is never subscribed to the same event twice.
 *
 * The steps do not depend on each other for their *success*: a failure of
 * the database does not keep the overlap radar from running, and a failure of
 * the radar does not keep the store from being cleaned. What could not be
 * done is said out loud, and what was done is written down.
 */

import {
  readPullRequestComments,
  readPullRequestDiffstat,
  readPullRequestOwnership,
  resolveRepository,
  upsertPullRequestComment,
} from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { repositoryRefOfEvent } from '../../api/repositoryRef';
import { addressOf } from '../../../../../src/core/address';
import { issueKeyIn } from '../../../../../src/core/issueKey';
import { formatTrailEnvelope, TRAIL_TAG } from '../../../../../src/core/traceEnvelope';
import { cleanupPullRequest, eventScope } from '../../../../../src/data/kvsStore';
import type { EventScope } from '../../../../../src/data/kvsStore';
import {
  MAX_OWNERSHIP_BYTES,
  MAX_OWNERSHIP_FILES,
  recordDeliveryEvent,
  saveOwnership,
  toSqlDateTime,
} from '../../../../../src/data/ownershipRepo';
import type { DeliveryEventRecord, OwnershipRecord } from '../../../../../src/data/ownershipRepo';
import { COLUMN_LIMITS } from '../../../../../src/data/sqlSchema';
import { runOverlapRadar } from '../watch/overlapRadar';
import type { OverlapRadarResult } from '../watch/overlapRadar';
import type { MergedPullRequest } from '../watch/overlap';

/** How many files a warning about an overlap may name. */
const MAX_DETAIL_FILES = 20;

/** The parts of an ownership row that are not the summary. */
interface OwnershipParts {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The account that wrote it. */
  authorId: string;
  /** The account that reviewed it, when there was one. */
  reviewerId: string | null;
  /** The tickets it carried. */
  jiraKeys: string[];
  /** When it landed. */
  mergedAt: Date;
}

/**
 * The payload of a merge event.
 *
 * Only the fields the handler reads are named; the rest of the payload is
 * carried by the platform and is not used here.
 */
export interface MergedEvent {
  /** Whether the app itself caused this event. */
  selfGenerated?: boolean;
  /** The event that happened, for example `avi:bitbucket:fulfilled:pullrequest`. */
  eventType?: string;
  /** The repository the pull request belongs to. */
  repository?: { uuid?: string; slug?: string };
  /** The workspace the repository is in. */
  workspace?: { uuid?: string };
  /** The site this event happened on. */
  context?: { cloudId?: string };
  /** The pull request itself. */
  pullrequest?: { id?: number };
}

/**
 * Runs the fan-out of the merge event.
 *
 * The **self-generated guard** is the first statement of the handler, and it
 * is not optional: a pull request that the app itself writes to raises the
 * very event the app listens to, and a handler that does not stop it answers
 * its own event for ever.
 *
 * @param event the event the platform delivered
 * @returns nothing; what was done is written down, not returned
 */
export async function onMergedFanout(event: MergedEvent): Promise<void> {
  if (event.selfGenerated) return;

  const repository = repositoryRefOfEvent(event);
  if (repository === null) return;

  const prId = prIdOf(event);
  if (prId === null) return;

  if (!isPullRequestEvent(event)) return;

  const scope = eventScope(event);
  const prKey = `${repository.uuid}:${prId}`;

  const resolved = await resolveRepository(repository);
  if (!resolved.ok) {
    // The repository could not be addressed, so nothing can be read of the
    // pull request. The store is still cleaned: a pull request that landed
    // must leave nothing behind that the merge check could read.
    console.warn(`pranata: the repository of ${prKey} could not be read`);
    await cleanUp(scope, prKey, repository.uuid, prId);
    return;
  }

  // The facts of the merge are read together: the three reads are
  // independent, and one wait for both is one wait.
  const [ownershipRead, diffstatRead, commentsRead] = await Promise.all([
    readPullRequestOwnership(resolved.value, prId),
    readPullRequestDiffstat(resolved.value, prId),
    readPullRequestComments(resolved.value, prId),
  ]);

  const files = filesOf(diffstatRead);
  const mergedAt = mergedAtOf(ownershipRead.ok ? ownershipRead.value.updatedOn : null);

  // 1. The ownership of the work.
  if (!ownershipRead.ok) {
    console.warn(`pranata: the people of ${prKey} could not be read`);
  } else {
    const record = await recordOwnership(prKey, ownershipRead.value, files, mergedAt);
    // 2. The trail of the work, in a comment on the pull request, for a
    // person to carry into the ticket of the bug.
    await writeTrailComment(prKey, resolved.value, prId, record, commentsRead);
  }

  // 3. The decision in the delivery log.
  await recordMerge(prKey, files.length, mergedAt);

  // 4. The overlap radar of the Watch module. It runs even when the writes
  // above failed: a pull request that landed is a fact whether the app
  // managed to write it down or not.
  await warnAboutOverlaps(prKey, resolved.value, prId, files, mergedAt, scope);

  // 5. The store is cleaned of everything the pull request left behind.
  await cleanUp(scope, prKey, repository.uuid, prId);
}

/**
 * Writes down who owns the work of a merged pull request.
 *
 * The record is returned even when the write failed: the facts of the
 * pull request are what the trail carries, and a trail is worth carrying
 * even when this app could not write its own row of it.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param ownership who wrote and approved the pull request
 * @param files the files it changed
 * @param mergedAt when it landed
 * @returns the record of the ownership
 */
async function recordOwnership(
  prKey: string,
  ownership: { authorId: string | null; reviewerId: string | null; title: string; description: string },
  files: string[],
  mergedAt: Date,
): Promise<OwnershipRecord> {
  const key = issueKeyIn(ownership.title, ownership.description);
  const jiraKeys = key === null ? [] : [key];
  // The account that wrote the pull request is what the attribution
  // assigns a bug to. When the platform says nothing, the row says
  // nothing too: an unknown author is never a guessed one.
  const authorId = ownership.authorId ?? '';
  const reviewerId = ownership.reviewerId;

  const record: OwnershipRecord = {
    prKey,
    authorId,
    reviewerId,
    jiraKeys,
    mergedAt,
    summary: fitSummary(ownership.title, { prKey, authorId, reviewerId, jiraKeys, mergedAt }),
    files,
  };

  try {
    await saveOwnership(record);
  } catch (error) {
    console.warn(`pranata: the ownership of ${prKey} was not written: ${messageOf(error)}`);
  }
  return record;
}

/**
 * Writes the trail of a merged pull request in a comment on the pull request.
 *
 * **The comment is a carrier, not a copy.** The site app may not read
 * Bitbucket, and this app may not read Jira: the trail reaches the site
 * app only where a person pastes it into the ticket of the bug. The
 * comment is where the person takes it from.
 *
 * **One pull request holds one comment of this module.** The comment that
 * was written before is found by what it says — it carries the tag of the
 * envelope — and **the last comment that carries the tag is the one that is
 * updated in its place**, so a merge event that is delivered twice does not
 * leave two comments behind.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param repository the repository the pull request landed in, with its address
 * @param prId its number
 * @param record the ownership of the pull request
 * @param commentsRead the comments the pull request holds
 * @returns nothing
 */
async function writeTrailComment(
  prKey: string,
  repository: RepositoryRef,
  prId: number,
  record: OwnershipRecord,
  commentsRead: Awaited<ReturnType<typeof readPullRequestComments>>,
): Promise<void> {
  const body = trailCommentBody(record);

  const existing = existingTrailComment(commentsRead, body);
  if (existing.unchanged) {
    // The comment already says this: nothing is written, and no pull request
    // is notified a second time about a trail it already holds.
    return;
  }
  if (!commentsRead.ok) {
    // The comments could not be read, so the comment of this module may
    // already be there: it is written, and it may be written twice. The app
    // says so, rather than leaving the duplicate to be found by a person.
    console.warn(
      `pranata: the comments of ${prKey} could not be read: the trail of ${prKey} may be written twice`,
    );
  }

  try {
    const written = await upsertPullRequestComment(repository, prId, body, existing.id);
    if (!written.ok) {
      console.warn(`pranata: the trail of ${prKey} was not written: ${written.failure.code}`);
    }
  } catch (error) {
    console.warn(`pranata: the trail of ${prKey} was not written: ${messageOf(error)}`);
  }
}

/**
 * The comment the trail of a merged pull request is written in.
 *
 * The comment follows the shape the comments of the app follow: a bold
 * first line, and then the sentences. It says what the block below it is,
 * and it says that **a person** carries it — the app does not copy it
 * anywhere by itself, and it may not.
 *
 * **The envelope travels in a fenced block.** The identity of the envelope
 * is two HTML comments, and a rendered comment hides HTML comments: without
 * the fence, the person who copies the trail out of the rendered comment
 * copies a block with no identity in it, and the app that reads Jira does
 * not know which pull request to look at. Inside the fence the envelope is
 * shown whole, HTML comments included.
 *
 * @param record the ownership of the pull request
 * @returns the text of the comment
 */
export function trailCommentBody(record: OwnershipRecord): string {
  const envelope = formatTrailEnvelope({
    prKey: record.prKey,
    authorId: record.authorId,
    approverId: record.reviewerId,
    jiraKeys: record.jiraKeys,
    mergedAt: record.mergedAt.toISOString(),
    title: record.summary,
    files: record.files,
  });

  return [
    '**The trail of this pull request.**',
    'Copy the block below into the ticket of the bug, and the app that reads Jira will know which pull request to look at.',
    'Nothing is copied on its own: a person carries it, the way they carry the brief into a pull request.',
    '',
    '```',
    envelope,
    '```',
  ].join('\n');
}

/**
 * The comment of this module that is already on the pull request.
 */
interface ExistingTrailComment {
  /** The id of the comment to update, or `null` when there is none. */
  id: number | null;
  /** Whether the comment already says what has to be said. */
  unchanged: boolean;
}

/**
 * The comment of this module that is already on the pull request.
 *
 * The comment is found by the tag of the envelope it carries: every comment
 * whose body carries the tag is a candidate, and **the last one of them is
 * the one that is updated** — whatever else was written on the pull request.
 *
 * @param commentsRead the comments the pull request holds
 * @param body the text the comment would have
 * @returns the comment to update, and whether it already says it
 */
function existingTrailComment(
  commentsRead: Awaited<ReturnType<typeof readPullRequestComments>>,
  body: string,
): ExistingTrailComment {
  if (!commentsRead.ok) {
    // The comments could not be read, so the comment of this module may
    // already be there: it is written, and it may be written twice.
    return { id: null, unchanged: false };
  }

  const mine = commentsRead.value.filter((comment) => comment.body.includes(TRAIL_TAG));
  const last = mine.length > 0 ? mine[mine.length - 1] : undefined;
  if (last === undefined) return { id: null, unchanged: false };
  if (last.body === body) return { id: last.id, unchanged: true };
  return { id: last.id, unchanged: false };
}

/**
 * Writes the merge down in the delivery log.
 *
 * The decision is the one of the merge itself: the platform does not say
 * who merged the pull request, so the row carries no actor rather than a
 * guessed one.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param fileCount how many files it changed
 * @param mergedAt when it landed
 * @returns nothing
 */
async function recordMerge(prKey: string, fileCount: number, mergedAt: Date): Promise<void> {
  const event: DeliveryEventRecord = {
    prKey,
    eventType: 'MERGED',
    actorId: '',
    occurredAt: mergedAt,
    detail: JSON.stringify({ files: fileCount }),
  };
  try {
    await recordDeliveryEvent(event);
  } catch (error) {
    console.warn(`pranata: the merge of ${prKey} was not written: ${messageOf(error)}`);
  }
}

/**
 * Runs the overlap radar and writes down what it found.
 *
 * @param prKey the pull request that landed, as `{repoUuid}:{prId}`
 * @param repository the repository it landed in, with its address
 * @param prId its number
 * @param files the files it changed
 * @param mergedAt when it landed
 * @param scope the scope of the merge event
 * @returns nothing
 */
async function warnAboutOverlaps(
  prKey: string,
  repository: RepositoryRef,
  prId: number,
  files: string[],
  mergedAt: Date,
  scope: EventScope,
): Promise<void> {
  if (files.length === 0) {
    console.warn(`pranata: the overlap of ${prKey} was not checked — no file was read`);
    return;
  }

  const result = await radar(
    { repoUuid: repository.uuid, prId, files, ...addressOf(repository) },
    scope,
    mergedAt.getTime(),
  );
  if (result === null) {
    // The radar fell over. The cleanup of the store still has to happen, so
    // the failure is said out loud and the handler goes on.
    return;
  }
  if (result.state !== 'compared' || result.reason !== null) {
    // The state says whether the comparison happened whole, and the reason
    // says what was missing. They are one thing to say, not two: a warning
    // that names the same gap twice is noise that hides the other gaps.
    console.warn(
      `pranata: the overlap radar of ${prKey} was not checked whole: ${result.reason ?? 'the comparison was not complete'}`,
    );
  }

  for (const collision of result.collisions) {
    const event: DeliveryEventRecord = {
      prKey: collision.prKey,
      eventType: 'WATCH_WARNED',
      actorId: '',
      occurredAt: mergedAt,
      detail: overlapDetail(prKey, collision.files),
    };
    try {
      await recordDeliveryEvent(event);
    } catch (error) {
      console.warn(
        `pranata: the overlap of ${collision.prKey} was not written: ${messageOf(error)}`,
      );
    }
  }
}

/**
 * The result of the overlap radar, when the radar could answer.
 *
 * @param merged the pull request that landed
 * @param scope the scope of the merge event
 * @param now the moment the pull request landed
 * @returns what the radar did, or `null` when it fell over
 */
async function radar(
  merged: MergedPullRequest,
  scope: EventScope,
  now: number,
): Promise<OverlapRadarResult | null> {
  try {
    return await runOverlapRadar(merged, scope, now);
  } catch (error) {
    console.warn(`pranata: the overlap radar fell over: ${messageOf(error)}`);
    return null;
  }
}

/**
 * The detail of a warning about an overlap.
 *
 * The column of the detail is bound, and a pull request may change many
 * files: the files that are named are the ones that fit, and the count of
 * the ones that did not is said in their place.
 *
 * @param mergedPrKey the pull request that landed, as `{repoUuid}:{prId}`
 * @param files the files the two pull requests have in common
 * @returns the detail, small enough for its column
 */
function overlapDetail(mergedPrKey: string, files: string[]): string {
  const named = files.slice(0, MAX_DETAIL_FILES);
  let detail = JSON.stringify({
    merged: mergedPrKey,
    files: named,
    more: files.length - named.length,
  });
  while (detail.length > COLUMN_LIMITS.detail && named.length > 0) {
    named.pop();
    detail = JSON.stringify({
      merged: mergedPrKey,
      files: named,
      more: files.length - named.length,
    });
  }
  return detail;
}

/**
 * Removes everything the pull request left in the store.
 *
 * A cleanup that could not look at every key of the pull request is not a
 * cleanup that removed everything: the store says so, and so does this
 * handler.
 *
 * @param scope the scope of the event
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param repoUuid the repository the pull request is in
 * @param prId its number
 * @returns nothing
 */
async function cleanUp(
  scope: EventScope,
  prKey: string,
  repoUuid: string,
  prId: number,
): Promise<void> {
  try {
    const result = await cleanupPullRequest(scope, repoUuid, prId);
    if (!result.listingComplete) {
      console.warn(
        `pranata: the cleanup of ${prKey} could not look at every key of the pull request`,
      );
    }
    if (result.survivors.length > 0) {
      console.warn(
        `pranata: ${result.survivors.length} key(s) of the pull request survived the cleanup`,
      );
    }
  } catch (error) {
    console.warn(`pranata: the store was not cleaned: ${messageOf(error)}`);
  }
}

/**
 * The files a pull request changed.
 *
 * The diffstat is the platform's own record of what landed. When it cannot
 * be read, the pull request is recorded without files: a file list that was
 * never read is not a file list without files.
 *
 * @param diffstat what the platform answered
 * @returns the paths that changed
 */
function filesOf(diffstat: Awaited<ReturnType<typeof readPullRequestDiffstat>>): string[] {
  if (!diffstat.ok) return [];
  const paths = diffstat.value.files.map((file) => file.path);
  if (paths.length <= MAX_OWNERSHIP_FILES) return paths;
  // The table holds a bounded number of rows. The files that do not fit are
  // left out and the count of them is said out loud.
  console.warn(
    `pranata: the pull request changed ${paths.length} files; only ${MAX_OWNERSHIP_FILES} are recorded`,
  );
  return paths.slice(0, MAX_OWNERSHIP_FILES);
}

/**
 * The moment a pull request landed.
 *
 * The platform has no "merged at" of its own: the last change of a merged
 * pull request is the merge. When the platform says nothing about it, the
 * clock of the app is the moment the merge was seen.
 *
 * @param updatedOn when the platform last changed the pull request
 * @returns the moment of the merge
 */
function mergedAtOf(updatedOn: string | null): Date {
  if (updatedOn === null) return new Date();
  const moment = new Date(updatedOn);
  if (Number.isNaN(moment.getTime())) return new Date();
  return moment;
}

/**
 * The summary of a pull request, cut to the row it goes into.
 *
 * The Trace index is meant to be small enough to read whole: the row that
 * holds it is bound to a number of bytes, and the column of the summary to
 * a number of characters. A title of the platform is bound by neither, so
 * the title is cut until it fits both — the writer shortens, and the writer
 * here is this module.
 *
 * @param title the title of the pull request
 * @param fixed the other parts of the row, whose room the summary shares
 * @returns the summary that fits
 */
function fitSummary(title: string, fixed: OwnershipParts): string {
  const budget = summaryBudget(fixed);
  // The other parts of the row are longer than the row itself: there is no
  // room for a summary at all, and a summary that is cut to a room of zero
  // bytes is cut for ever.
  if (budget <= 0) return '';
  let summary = title.trim();
  if (summary.length > COLUMN_LIMITS.summary) {
    summary = [...summary].slice(0, COLUMN_LIMITS.summary).join('');
  }
  // The summary is cut until it fits, and it is cut one character at a time:
  // a summary that is already empty is not cut any further.
  while (summary.length > 0 && byteLength(summary) > budget) {
    const points = [...summary];
    points.pop();
    summary = points.join('');
  }
  return summary;
}

/**
 * The room the summary has in the row.
 *
 * The row is written as its parts joined by a space, and the parts are
 * written by this module — so the room the summary has is the room of the
 * row that is left once the other parts are counted.
 *
 * @param fixed the other parts of the row
 * @returns the number of bytes the summary may take
 */
function summaryBudget(fixed: OwnershipParts): number {
  const used =
    byteLength(fixed.prKey) +
    byteLength(fixed.authorId) +
    byteLength(fixed.reviewerId ?? '') +
    byteLength(fixed.jiraKeys.join(',')) +
    byteLength(toSqlDateTime(fixed.mergedAt)) +
    // The five spaces the parts of the row are joined with.
    5;
  return MAX_OWNERSHIP_BYTES - used;
}

/**
 * The number of bytes a text holds.
 *
 * @param text the text
 * @returns the number of bytes
 */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The number of the pull request the event is about.
 *
 * @param event the event the platform delivered
 * @returns the number, or `null` when the event carries none
 */
function prIdOf(event: MergedEvent): number | null {
  const id = event.pullrequest?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  return id;
}

/**
 * Whether the event is a pull request event.
 *
 * @param event the event the platform delivered
 * @returns whether the event is one the store takes a scope for
 */
function isPullRequestEvent(event: MergedEvent): boolean {
  const type = event.eventType;
  if (typeof type !== 'string') return false;
  return type.startsWith('avi:bitbucket:') && type.endsWith(':pullrequest');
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
