/**
 * The stale-pull-request watchdog of the Watch module.
 *
 * A pull request that nobody touches is a pull request that quietly rots: it
 * sits in the queue of the reviewer, it drifts away from `main`, and nobody
 * is told. This module is the part of the Watch module that notices. The
 * platform calls it on a schedule; nobody is there when it runs.
 *
 * The rules it follows are short, and every one of them exists because of a
 * way this could go wrong:
 *
 * - **The list of the open pull requests is the only listing.** The watchdog
 *   reads the index the app already keeps, and never scans the store for
 *   keys it cannot enumerate. A watchdog that scans the store is a watchdog
 *   that spends its time listing whatever is in there.
 * - **A pull request that has been quiet for six hours is reminded once.**
 *   The reminder is claimed with the platform's "fail if the key is there"
 *   policy, so two sweeps that run in the same instant cannot both claim the
 *   same pull request. The claim lives under the pull request's own prefix,
 *   so it dies with the pull request: a pull request that was closed leaves
 *   nothing behind and is never reminded about again.
 * - **A reminder that could not be read is not given.** A guard that could
 *   not be looked at is not a guard that found nothing to stop, and a
 *   reminder that is given twice is the one thing this watchdog must never
 *   do.
 * - **A pull request that has been quiet for a day is reported, not
 *   commented on.** The owner asked for one reminder at six hours; the
 *   twenty-four hour mark is something the sweep reports and nobody is
 *   nagged about. The only exception is a pull request that was never
 *   reminded about at all: the reminder is at most once per lifecycle, and
 *   that is its only chance.
 * - **Nothing is said that was not measured.** The sweep says how long a
 *   pull request has been quiet, and it says nothing else.
 */

import { postPullRequestComment } from '../../api/bitbucket';
import { repositoryRefOf } from '../../api/repositoryRef';
import { addressOf } from '../../../../../src/core/address';
import type { RepositoryAddress } from '../../../../../src/core/types';
import type { WatchState } from '../../../../../src/core/types';
import {
  readOpenPrIndex,
  readStaleReminder,
  scheduledScope,
  writeOpenPrIndexState,
  writeStaleReminder,
} from '../../../../../src/data/kvsStore';
import type { StaleReminderRead } from '../../../../../src/data/kvsStore';

/**
 * How long a pull request may be quiet before the watchdog speaks up: six
 * hours.
 *
 * The number is the owner's decision, not a measurement: it is how long a
 * pull request may sit before somebody says something about it.
 */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * How long a pull request may be quiet before it is reported as long-stale: a
 * day.
 *
 * The second mark does not bring a second reminder. It is the point at which
 * the sweep says that a pull request is not merely quiet any more.
 */
export const LONG_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** One millisecond in an hour, for turning an idle time into a number of hours. */
const HOUR_MS = 60 * 60 * 1000;

/**
 * How quiet a pull request is.
 *
 * `stale` is the pull request that has been quiet long enough to be
 * reminded about. `long-stale` is the one that has been quiet for a day: it
 * is reported, and it is not commented on.
 */
export type StaleTier = 'stale' | 'long-stale';

/** One open pull request the watchdog has something to say about. */
export interface StaleCandidate extends RepositoryAddress {
  /** The repository the pull request lives in, unwrapped. */
  repoUuid: string;
  /** The pull request's number. */
  prId: number;
  /** How quiet the pull request is. */
  tier: StaleTier;
  /** How long the pull request has been quiet, in milliseconds. */
  idleMs: number;
  /**
   * When the pull request was reminded about, when it was.
   *
   * `null` when it was not reminded about: the reminder is missing, the
   * guard could not be read, the claim was lost, or the comment could not be
   * posted. It is the moment of the reminder, never a moment that was made
   * up.
   */
  remindedAt: string | null;
}

/** What one sweep of the watchdog found, and what it could not tell. */
export interface SweepResult {
  /**
   * Whether the sweep could compare every open pull request.
   *
   * `not-compared` means the sweep may have missed a pull request: the index
   * could not be listed, or one of its entries is not the shape this app
   * writes. The sweep still looks at the entries it did read.
   *
   * The state is named, and not left to a flag: the state is what a person
   * reads, and "the sweep could not compare" and "the sweep found nothing
   * to say" are not the same thing.
   */
  state: WatchState;
  /**
   * Why the sweep could not say everything, when it could not.
   *
   * `null` when the sweep had nothing to report: every open pull request
   * was looked at, and every reminder of every quiet one could be read.
   */
  reason: string | null;
  /** How many open pull requests the sweep looked at. */
  scanned: number;
  /** How many pull requests the sweep reminded about. */
  reminded: number;
  /** The quiet pull requests, in the order the index gave them. */
  candidates: StaleCandidate[];
}

/** The reason the sweep gives when the index of the open pull requests is a part. */
const REASON_INDEX_INCOMPLETE = 'the list of the open pull requests could not be read whole';

/**
 * Builds the comment the watchdog posts on a quiet pull request.
 *
 * The comment says what was measured — how long the pull request has been
 * quiet — and asks the one question that helps: is this still going to
 * happen, or is it finished. It does not blame anybody, and it does not
 * call the pull request stale: a person reads this on their own pull
 * request, and nobody is on trial there.
 *
 * @param idleMs how long the pull request has been quiet
 * @returns the comment, as it is posted
 */
export function staleReminderBody(idleMs: number): string {
  const hours = Math.max(1, Math.floor(idleMs / HOUR_MS));
  const unit = hours === 1 ? 'hour' : 'hours';
  return [
    `**This pull request has been quiet for ${hours} ${unit}.**`,
    'Is this still a work in progress, or is it ready to close? — Pranata',
  ].join('\n');
}

/**
 * The tier a quiet pull request is in.
 *
 * @param idleMs how long the pull request has been quiet
 * @returns the tier, or `null` when the pull request is still active
 */
function tierOf(idleMs: number): StaleTier | null {
  if (idleMs >= LONG_STALE_AFTER_MS) return 'long-stale';
  if (idleMs >= STALE_AFTER_MS) return 'stale';
  return null;
}

/**
 * One reminder read, with the pull request it is about.
 */
interface ReminderRead {
  /** The pull request the read is about. */
  candidate: StaleCandidate;
  /** What the store said about the reminder of this pull request. */
  reminder: StaleReminderRead;
}

/**
 * One claim of a reminder, with the pull request it is about.
 */
interface ReminderClaim {
  /** The pull request the claim is about. */
  candidate: StaleCandidate;
  /** Whether this sweep claimed the reminder. */
  claimed: boolean;
  /** Whether the claim could not be written at all. */
  writeFailed: boolean;
}

/**
 * One comment, with the pull request it is about.
 */
interface ReminderPost {
  /** The claim the comment belongs to. */
  claim: ReminderClaim;
  /** Whether the comment reached the pull request. */
  posted: boolean;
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

/**
 * The key a candidate is filed under.
 *
 * @param candidate the candidate
 * @returns the key of the pull request
 */
function keyOf(candidate: StaleCandidate): string {
  return `${candidate.repoUuid}:${candidate.prId}`;
}

/**
 * Runs one sweep of the stale-pull-request watchdog.
 *
 * The sweep reads the index of the open pull requests, works out which of
 * them have been quiet for too long, and reminds a pull request once — at
 * most once in its whole life.
 *
 * The sweep never throws. A watchdog that falls over is a watchdog that
 * says nothing at all, and what it could not do is reported in the result
 * instead.
 *
 * @param now the moment the quiet time is judged by, in epoch milliseconds
 * @returns the quiet pull requests, the reminders that were given, and what
 *   the sweep could not tell
 */
export async function sweepStale(now: number = Date.now()): Promise<SweepResult> {
  const index = await readOpenPrIndex();
  const reasons: string[] = [];
  if (!index.complete) {
    reasons.push(REASON_INDEX_INCOMPLETE);
  }

  // What the sweep knows about the list is written down, because it is what
  // a person reads: the panel shows it when the Watch module could not see
  // the whole list, so the blindness is not a line in a log nobody reads.
  const scope = scheduledScope();
  try {
    await writeOpenPrIndexState(
      scope,
      index.complete,
      index.complete ? null : REASON_INDEX_INCOMPLETE,
      now,
    );
  } catch (error) {
    reasons.push(`the state of the list of the open pull requests could not be written (${messageOf(error)})`);
  }

  const candidates: StaleCandidate[] = [];
  for (const entry of index.entries) {
    const updatedAt = Date.parse(entry.updatedAt);
    if (Number.isNaN(updatedAt)) {
      // The moment the index last saw this pull request cannot be read, so
      // nothing can be said about how quiet it is. It is left out and named.
      reasons.push(`the last moment of pull request ${entry.prId} could not be read`);
      continue;
    }
    const idleMs = now - updatedAt;
    const tier = tierOf(idleMs);
    if (tier === null) continue;
    candidates.push({
      repoUuid: entry.repoUuid,
      prId: entry.prId,
      tier,
      idleMs,
      remindedAt: null,
      // The address of the repository comes with the entry: the watchdog
      // holds the uuid of the repository and nothing else, and the platform
      // answers a repository under its workspace and its slug and never
      // under the repository alone.
      ...addressOf(entry),
    });
  }

  const reads = await Promise.all(
    candidates.map(async (candidate): Promise<ReminderRead> => ({
      candidate,
      reminder: await readStaleReminder(candidate.repoUuid, candidate.prId),
    })),
  );

  const claims = await Promise.all(
    reads
      .filter((read) => read.reminder.kind === 'missing')
      .map(async (read): Promise<ReminderClaim> => {
        try {
          const claimed = await writeStaleReminder(
            scope,
            read.candidate.repoUuid,
            read.candidate.prId,
            now,
          );
          return { candidate: read.candidate, claimed, writeFailed: false };
        } catch {
          // The store refused the reminder. The pull request is not
          // reminded about, and it is not reminded about later either: the
          // guard is not there, so nobody knows whether it was given.
          return { candidate: read.candidate, claimed: false, writeFailed: true };
        }
      }),
  );

  const posts = await Promise.all(
    claims
      .filter((claim) => claim.claimed)
      .map(async (claim): Promise<ReminderPost> => {
        const answer = await postPullRequestComment(
          repositoryRefOf(claim.candidate.repoUuid, addressOf(claim.candidate)),
          claim.candidate.prId,
          staleReminderBody(claim.candidate.idleMs),
          // The sweep is the app's own work: it runs on a schedule, and no
          // person is behind it.
          'app',
        );
        return { claim, posted: answer.ok };
      }),
  );

  const claimsByKey = new Map(claims.map((claim) => [keyOf(claim.candidate), claim]));
  const postsByKey = new Map(posts.map((post) => [keyOf(post.claim.candidate), post]));

  let reminded = 0;
  const results: StaleCandidate[] = [];
  for (const read of reads) {
    const candidate = read.candidate;
    const key = keyOf(candidate);

    if (read.reminder.kind === 'found') {
      // The pull request was reminded about before. The reminder is at most
      // once per lifecycle, and this lifecycle has had it.
      results.push({ ...candidate, remindedAt: read.reminder.remindedAt });
      continue;
    }

    if (read.reminder.kind === 'unreadable' || read.reminder.kind === 'unavailable') {
      // The guard could not be read. A reminder that might already have been
      // given must not be given again.
      reasons.push(`the reminder of pull request ${candidate.prId} could not be read`);
      results.push(candidate);
      continue;
    }

    const claim = claimsByKey.get(key);
    if (claim === undefined || claim.writeFailed) {
      reasons.push(`the reminder of pull request ${candidate.prId} could not be written`);
      results.push(candidate);
      continue;
    }

    if (!claim.claimed) {
      // Somebody else claimed the reminder in the same instant. This sweep
      // says nothing, and the other sweep does.
      results.push(candidate);
      continue;
    }

    const post = postsByKey.get(key);
    if (post === undefined || !post.posted) {
      // The claim stands — the reminder is never given twice — but nobody
      // was told, so nobody was reminded.
      reasons.push(`the comment on pull request ${candidate.prId} could not be posted`);
      results.push(candidate);
      continue;
    }

    reminded += 1;
    results.push({ ...candidate, remindedAt: new Date(now).toISOString() });
  }

  return {
    state: index.complete ? 'compared' : 'not-compared',
    reason: reasons.length === 0 ? null : reasons.join('; '),
    scanned: index.entries.length,
    reminded,
    candidates: results,
  };
}

/**
 * The handler the platform calls every hour.
 *
 * The platform hands the scheduled trigger its own payload, and the payload
 * is of no use here: the sweep judges the quiet time by the clock of the run,
 * not by anything the platform says. The handler therefore takes no argument
 * and calls the sweep with the moment of the run.
 *
 * @returns nothing; what the sweep did is written down, not returned
 */
export async function onScheduledSweep(): Promise<void> {
  const result = await sweepStale(Date.now());
  if (result.reason !== null) {
    console.warn(`pranata: the stale sweep could not say everything: ${result.reason}`);
  }
}
