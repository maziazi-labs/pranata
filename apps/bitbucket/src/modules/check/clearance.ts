/**
 * The clearance of a pull request, written on the pull request itself.
 *
 * A Free Bitbucket workspace has no merge check: the gate the app writes is
 * not shown there, and a pull request that was held looks like a pull request
 * nobody looked at. The clearance is what a person reads instead — **one**
 * comment that says where the work stands, what holds it, what the diff is
 * checked against and what it could not be told, and the native tasks of
 * Bitbucket that carry the things that have to be done.
 *
 * Nothing here is allowed to break the check. The clearance is written
 * **after** the state of the pull request was written, and every call in it
 * is guarded: a scorecard that could not be written costs a person the
 * reading, and it never costs the pull request its verdict.
 */

import {
  createPullRequestTask,
  readPullRequestComments,
  readPullRequestTasks,
  setPullRequestTaskState,
  upsertPullRequestComment,
} from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { CLEARANCE_MARKER, clearanceScorecard } from './scorecard';
import type { ClearanceBlocker, ClearanceCoverage, ClearanceStatus } from './scorecard';
import { clearanceTaskBody, isPranataTask, MAX_TASKS } from './tasks';

/**
 * What the clearance is written from.
 */
export interface ClearanceInput {
  /** Where the pull request stands. */
  status: ClearanceStatus;
  /** The findings that hold the pull request. */
  blockers: readonly ClearanceBlocker[];
  /** The acceptance criteria the diff is audited against. */
  criteria: readonly string[];
  /** What the model answered about the criteria, when it answered. */
  coverage: ClearanceCoverage | null;
  /** The decisions that were written down behind the criteria. */
  rules: readonly { title: string; rule: string }[];
  /** The files that carried bugs before. */
  bugHistory: readonly { path: string; bugCount: number }[];
  /** The reasons the run could not tell everything. */
  degradations: readonly string[];
}

/**
 * What the clearance managed to write.
 */
export interface ClearanceOutcome {
  /** Whether the comment was written. */
  comment: boolean;
  /** How many tasks were written. */
  tasks: number;
}

/**
 * Writes the clearance of a pull request.
 *
 * The comment is written in place: the one that carries the mark is found
 * and updated, so a pull request that was pushed to five times carries one
 * comment and not five.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param input what the clearance is written from
 * @returns what the clearance managed to write
 */
export async function writeClearance(
  repository: RepositoryRef,
  prId: number,
  input: ClearanceInput,
): Promise<ClearanceOutcome> {
  const comment = await writeScorecard(repository, prId, input);
  const tasks = await syncTasks(repository, prId, input.blockers);
  return { comment, tasks };
}

/**
 * Writes the scorecard of a pull request.
 *
 * The comment of this app is found by the mark it carries and updated in its
 * place. When the comments cannot be read, **nothing** is written: a comment
 * that is written without knowing the one that is there is a second comment,
 * and a pull request with two scorecards is worse than a pull request with
 * none.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param input what the scorecard is written from
 * @returns whether the comment was written
 */
async function writeScorecard(
  repository: RepositoryRef,
  prId: number,
  input: ClearanceInput,
): Promise<boolean> {
  const body = clearanceScorecard(input);
  try {
    const comments = await readPullRequestComments(repository, prId);
    if (!comments.ok) {
      console.warn(
        `pranata: the scorecard of pull request ${prId} was not written: the comments could not be read`,
      );
      return false;
    }

    const existing = lastScorecard(comments.value);
    const written = await upsertPullRequestComment(repository, prId, body, existing);
    if (!written.ok) {
      console.warn(
        `pranata: the scorecard of pull request ${prId} was not written: the comment was refused`,
      );
      return false;
    }
    return true;
  } catch (error) {
    console.warn(
      `pranata: the scorecard of pull request ${prId} was not written: ${messageOf(error)}`,
    );
    return false;
  }
}

/**
 * Finds the comment of this app on a pull request.
 *
 * The **last** one is the one that is updated: a comment that was written
 * before is a comment of an earlier run, and the run that came after it is
 * the one that is still true.
 *
 * @param comments the comments of the pull request
 * @returns the id of the comment of this app, or `null` when there is none
 */
function lastScorecard(comments: readonly { id: number; body: string }[]): number | null {
  const mine = comments.filter((comment) => comment.body.includes(CLEARANCE_MARKER));
  const last = mine.length > 0 ? mine[mine.length - 1] : undefined;
  return last === undefined ? null : last.id;
}

/**
 * Keeps the native tasks of a pull request in step with the blockers.
 *
 * A task of this app that no longer holds is **resolved** and not removed: a
 * task that was ticked off is a record of what was fixed, and a pull request
 * that is cleared carries tasks that are resolved. A blocker that comes back
 * opens its task again.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param blockers the findings that hold the pull request
 * @returns how many tasks were written
 */
async function syncTasks(
  repository: RepositoryRef,
  prId: number,
  blockers: readonly ClearanceBlocker[],
): Promise<number> {
  try {
    const read = await readPullRequestTasks(repository, prId);
    if (!read.ok) {
      console.warn(
        `pranata: the tasks of pull request ${prId} were not written: the tasks could not be read`,
      );
      return 0;
    }

    const mine = read.value.filter((task) => isPranataTask(task.body));
    const wanted = blockers.slice(0, MAX_TASKS).map((blocker) => clearanceTaskBody(blocker.message));
    const wantedBodies = new Set(wanted);

    let written = 0;
    for (const task of mine) {
      const holds = wantedBodies.has(task.body);
      const state = holds ? 'UNRESOLVED' : 'RESOLVED';
      if (task.state === state) continue;
      const changed = await setPullRequestTaskState(repository, prId, task.id, state);
      if (!changed.ok) {
        console.warn(
          `pranata: the task ${task.id} of pull request ${prId} was not written: the platform refused it`,
        );
        continue;
      }
      written += 1;
    }

    const present = new Set(mine.map((task) => task.body));
    for (const body of wanted) {
      if (present.has(body)) continue;
      const created = await createPullRequestTask(repository, prId, body);
      if (!created.ok) {
        console.warn(
          `pranata: the task of pull request ${prId} was not written: the platform refused it`,
        );
        continue;
      }
      present.add(body);
      written += 1;
    }

    return written;
  } catch (error) {
    console.warn(
      `pranata: the tasks of pull request ${prId} were not written: ${messageOf(error)}`,
    );
    return 0;
  }
}

/**
 * The message of a failure.
 *
 * @param error what was thrown
 * @returns the message a person reads
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
