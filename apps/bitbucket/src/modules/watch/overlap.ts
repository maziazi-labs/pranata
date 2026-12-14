/**
 * The overlap radar of the Watch module.
 *
 * When a pull request lands, every pull request that is still open and that
 * changes **the same file** may have to be rebased. The radar is the part of
 * the Watch module that finds those pull requests: it reads the file list
 * the check cached for every open pull request and compares it with the files
 * that just landed.
 *
 * The module is called by the **Trace** module, from the one handler of the
 * merge event: one event drives two modules, and the fan-out happens inside
 * one handler — never by subscribing twice to the same event.
 *
 * The radar finds the collisions and says what it could not look at. What it
 * does with a collision — the warning, the summary and the badge — belongs
 * to the Watch module's own work.
 */

import { overlappingFiles } from '../../../../../src/core/overlap';
import { addressOf } from '../../../../../src/core/address';
import type { RepositoryAddress, WatchState } from '../../../../../src/core/types';
import { readOpenPrIndex, readPrFiles } from '../../../../../src/data/kvsStore';

/** The pull request that landed. */
export interface MergedPullRequest extends RepositoryAddress {
  /** The repository it landed in, unwrapped. */
  repoUuid: string;
  /** Its number. */
  prId: number;
  /** The files it changed. */
  files: readonly string[];
}

/** One open pull request that changes a file the merged pull request changed. */
export interface OverlapCollision extends RepositoryAddress {
  /** The open pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The open pull request's number. */
  prId: number;
  /** The files the two pull requests have in common. */
  files: string[];
}

/** What the radar found, and what it could not look at. */
export interface OverlapResult {
  /** The open pull requests that overlap with the one that landed. */
  collisions: OverlapCollision[];
  /**
   * Whether the radar could compare every open pull request.
   *
   * `not-compared` means the radar may have missed a collision: the index of
   * the open pull requests could not be read whole, or the file list of one
   * of them is not there. A pull request that was never checked has no cached
   * file list, and "no list" is not "no overlap".
   *
   * The state is named, and not left to a flag: a caller that reads an empty
   * list of collisions has to be able to tell "nothing overlapped" from
   * "nothing could be compared".
   */
  state: WatchState;
  /** Why the radar could not look at everything, when it could not. */
  reason: string | null;
}

/**
 * Finds the open pull requests that overlap with the one that landed.
 *
 * Only the pull requests of the **same repository** are looked at: a pull
 * request in another repository cannot conflict with this one.
 *
 * @param merged the pull request that landed
 * @returns the collisions, and whether every open pull request was looked at
 */
export async function findOverlaps(merged: MergedPullRequest): Promise<OverlapResult> {
  const index = await readOpenPrIndex();
  const others = index.entries.filter(
    (entry) => entry.repoUuid === merged.repoUuid && entry.prId !== merged.prId,
  );

  const reads = await Promise.all(
    others.map(async (entry) => ({
      entry,
      files: await readPrFiles(entry.repoUuid, entry.prId),
    })),
  );

  const collisions: OverlapCollision[] = [];
  const missing: number[] = [];
  for (const read of reads) {
    if (read.files.kind !== 'found') {
      // The file list of this pull request is not there, so nothing can be
      // said about it: it may well overlap.
      missing.push(read.entry.prId);
      continue;
    }
    const shared = overlappingFiles(merged.files, read.files.files);
    if (shared.length === 0) continue;
    collisions.push({
      prKey: `${read.entry.repoUuid}:${read.entry.prId}`,
      prId: read.entry.prId,
      files: shared,
      // The address of the repository comes with the entry: the run holds
      // the uuid of the repository and nothing else, and the platform
      // answers a repository under its workspace and its slug and never
      // under the repository alone.
      ...addressOf(read.entry),
    });
  }

  const complete = index.complete && missing.length === 0;
  const reasons: string[] = [];
  if (!index.complete) {
    reasons.push('the list of the open pull requests could not be read whole');
  }
  if (missing.length > 0) {
    reasons.push(`the file list of ${missing.length} open pull request(s) is not there`);
  }

  return {
    collisions,
    state: complete ? 'compared' : 'not-compared',
    reason: reasons.length === 0 ? null : reasons.join('; '),
  };
}
