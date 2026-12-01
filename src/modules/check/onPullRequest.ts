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
import { unwrapUuid } from '../../core/uuid';
import { eventScope } from '../../data/kvsStore';
import { runCheck } from './pipeline';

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
  if (typeof prId !== 'number' || !Number.isInteger(prId)) return;

  const scope = eventScope(event);

  await runCheck({
    repository,
    pr: { repoUuid: repository.uuid, prId },
    scope,
  });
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
