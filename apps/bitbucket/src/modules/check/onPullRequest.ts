/**
 * The trigger handler of the Check module.
 *
 * The platform calls this when a pull request is opened or pushed to. The
 * handler does three things and nothing else: it stops the events the app
 * itself caused, it reads the pull request the event is about, and it runs
 * the check.
 *
 * The **self-generated guard** is the first line of the handler, and it is
 * not optional: a pull request that the app itself writes to raises the very
 * event the app listens to, and a handler that does not stop it answers its
 * own event for ever.
 *
 * The handler never throws for a check that could not be given: a failure of
 * the check is a **result**, and the platform's own error is only reported
 * when the check itself could not run at all.
 */

import type { RepositoryRef } from '../../api/bitbucket';
import { unwrapUuid } from '../../../../../src/core/uuid';
import { eventScope } from '../../../../../src/data/kvsStore';
import { runCheck } from './pipeline';
import type { CheckRunResult } from './pipeline';

/**
 * The payload of a pull request event.
 *
 * Only the fields the handler reads are named; the rest of the payload is
 * carried by the platform and is not used here.
 */
export interface PullRequestEvent {
  /** Whether the app itself caused this event. */
  selfGenerated?: boolean;
  /** The event that happened, for example `avi:bitbucket:created:pullrequest`. */
  eventType?: string;
  /** The repository the pull request belongs to. */
  repository?: { uuid?: string };
  /** The pull request itself. */
  pullrequest?: { id?: number };
}

/**
 * Runs the check when a pull request is opened or pushed to.
 *
 * @param event the event the platform delivered
 * @returns nothing; the result of the check is written down, not returned
 */
export async function onPullRequest(event: PullRequestEvent): Promise<void> {
  if (event.selfGenerated) return;

  const repository = repositoryOf(event);
  if (repository === null) {
    // The event is not about a pull request this app can read, and there is
    // nothing to check. The platform will not be told about it: a trigger
    // that failed for an event it was not written for is noise.
    return;
  }

  const prId = event.pullrequest?.id;
  if (typeof prId !== 'number' || !Number.isSafeInteger(prId) || prId <= 0) {
    // The number of a pull request is a positive number that fits in a
    // JavaScript number. Anything else is not a pull request this app can
    // read, and the store refuses it: the handler returns quietly rather
    // than throwing for an event it was not written for.
    return;
  }

  if (!isPullRequestEvent(event)) {
    // The scope of a write is taken from the event, and the store refuses an
    // event that is not a pull request event. The handler asks the question
    // first and returns quietly: the platform sends events for more than the
    // trigger listens to, and one of them is not an error.
    return;
  }

  const scope = eventScope(event);

  let result: CheckRunResult;
  try {
    result = await runCheck({
      repository,
      pr: { repoUuid: repository.uuid, prId },
      scope,
    });
  } catch (error) {
    // The check fell over in a way it did not plan for. The handler does not
    // throw for a check that could not be given: the failure is said out
    // loud, and the platform is not asked to run a check that failed again.
    console.error(`pranata: check of ${repository.uuid}#${prId} fell over: ${messageOf(error)}`);
    return;
  }

  // The result of the check is written down, but the sentences a person reads
  // are worth saying out loud as well: until the panel of the pull request
  // exists, the log is the only place where a check that could not tell is
  // visible.
  for (const degradation of result.degradations) {
    console.warn(`pranata: check of ${repository.uuid}#${prId}: ${degradation.reason}`);
  }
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
 * Whether the event is a pull request event.
 *
 * The store takes a scope from a pull request event and refuses anything
 * else, so the handler has to know what the event is before it asks for one.
 *
 * @param event the event the platform delivered
 * @returns whether the event is about a pull request
 */
function isPullRequestEvent(event: PullRequestEvent): boolean {
  const type = event.eventType;
  if (typeof type !== 'string') return false;
  return type.startsWith('avi:bitbucket:') && type.endsWith(':pullrequest');
}

/**
 * The repository the event is about.
 *
 * The event carries the repository as a UUID, wrapped in the braces the
 * platform spells it with. The braces are taken off here, once: the store
 * refuses them, and the reads of the repository take them either way.
 *
 * @param event the event the platform delivered
 * @returns the repository, or `null` when the event carries none
 */
function repositoryOf(event: PullRequestEvent): RepositoryRef | null {
  const uuid = event.repository?.uuid;
  if (typeof uuid !== 'string' || uuid.length === 0) return null;
  return { uuid: unwrapUuid(uuid) };
}
