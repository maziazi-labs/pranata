/**
 * The fan-out of the merge event.
 *
 * The platform calls this when a pull request lands. The handler does four
 * things, and each of them stands on its own:
 *
 * 1. it writes down **who owns the work** — the account that wrote the pull
 *    request, the account that approved it, the ticket it carried and the
 *    files it changed — into the durable tables of `@forge/sql`;
 * 2. it writes down the **decision** in the delivery log, so that every
 *    number the dashboard shows has a row it can be counted from;
 * 3. it calls the **overlap radar** of the Watch module, because a pull
 *    request that lands under the feet of a pull request that is still open
 *    is a fact the author of the open one has to know;
 * 4. it **cleans the store** of everything the pull request left behind.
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
  readPullRequestDiffstat,
  readPullRequestOwnership,
  resolveRepository,
} from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { issueKeyIn } from '../../../../../src/core/issueKey';
import { unwrapUuid } from '../../../../../src/core/uuid';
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
  repository?: { uuid?: string };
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

  const repository = repositoryOf(event);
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

  // The facts of the merge are read together: the two reads are
  // independent, and one wait for both is one wait.
  const [ownershipRead, diffstatRead] = await Promise.all([
    readPullRequestOwnership(resolved.value, prId),
    readPullRequestDiffstat(resolved.value, prId),
  ]);

  const files = filesOf(diffstatRead);
  const mergedAt = mergedAtOf(ownershipRead.ok ? ownershipRead.value.updatedOn : null);

  // 1. The ownership of the work.
  if (ownershipRead.ok) {
    await recordOwnership(prKey, ownershipRead.value, files, mergedAt);
  } else {
    console.warn(`pranata: the people of ${prKey} could not be read`);
  }

  // 2. The decision in the delivery log.
  await recordMerge(prKey, files.length, mergedAt);

  // 3. The overlap radar of the Watch module. It runs even when the writes
  // above failed: a pull request that landed is a fact whether the app
  // managed to write it down or not.
  await warnAboutOverlaps(prKey, repository.uuid, prId, files, mergedAt, scope);

  // 4. The store is cleaned of everything the pull request left behind.
  await cleanUp(scope, prKey, repository.uuid, prId);
}

/**
 * Writes down who owns the work of a merged pull request.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @param ownership who wrote and approved the pull request
 * @param files the files it changed
 * @param mergedAt when it landed
 * @returns nothing
 */
async function recordOwnership(
  prKey: string,
  ownership: { authorId: string | null; reviewerId: string | null; title: string; description: string },
  files: string[],
  mergedAt: Date,
): Promise<void> {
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
 * @param repoUuid the repository it landed in
 * @param prId its number
 * @param files the files it changed
 * @param mergedAt when it landed
 * @param scope the scope of the merge event
 * @returns nothing
 */
async function warnAboutOverlaps(
  prKey: string,
  repoUuid: string,
  prId: number,
  files: string[],
  mergedAt: Date,
  scope: EventScope,
): Promise<void> {
  if (files.length === 0) {
    console.warn(`pranata: the overlap of ${prKey} was not checked — no file was read`);
    return;
  }

  const result = await radar({ repoUuid, prId, files }, scope, mergedAt.getTime());
  if (result === null) {
    // The radar fell over. The cleanup of the store still has to happen, so
    // the failure is said out loud and the handler goes on.
    return;
  }
  if (!result.complete) {
    console.warn(`pranata: the overlap of ${prKey} was not checked whole: ${result.reason}`);
  }
  if (result.reason !== null) {
    console.warn(`pranata: the overlap radar of ${prKey} had gaps: ${result.reason}`);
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
  let summary = title.trim();
  if (summary.length > COLUMN_LIMITS.summary) {
    summary = [...summary].slice(0, COLUMN_LIMITS.summary).join('');
  }
  while (byteLength(summary) > budget) {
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
 * The repository the event is about.
 *
 * The braces the platform spells the uuid with are taken off here, once:
 * the store refuses them, and the reads of the repository take them either
 * way.
 *
 * @param event the event the platform delivered
 * @returns the repository, or `null` when the event carries none
 */
function repositoryOf(event: MergedEvent): RepositoryRef | null {
  const uuid = event.repository?.uuid;
  if (typeof uuid !== 'string' || uuid.length === 0) return null;
  return { uuid: unwrapUuid(uuid) };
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
