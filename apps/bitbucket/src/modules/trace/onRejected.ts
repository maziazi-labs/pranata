/**
 * The handler of the rejected event.
 *
 * The platform calls this when a pull request is declined or closed without
 * being merged. Nothing was delivered, so there is **no ownership to write
 * down** and no decision to log: the only thing left to do is to remove
 * everything the pull request left in the store.
 *
 * The cleanup is the whole of the handler. It removes every key under the
 * pull request's prefix and drops the pull request from the index of the
 * open ones, so that the stale-PR watchdog stops watching a pull request
 * that will never land.
 *
 * The **self-generated guard** is the first statement of the handler, for the
 * same reason it is the first statement of every handler: a pull request the
 * app itself writes to raises the very event the app listens to.
 */

import type { RepositoryRef } from '../../api/bitbucket';
import { unwrapUuid } from '../../../../../src/core/uuid';
import { cleanupPullRequest, eventScope } from '../../../../../src/data/kvsStore';

/**
 * The payload of a rejected event.
 *
 * Only the fields the handler reads are named; the rest of the payload is
 * carried by the platform and is not used here.
 */
export interface RejectedEvent {
  /** Whether the app itself caused this event. */
  selfGenerated?: boolean;
  /** The event that happened, for example `avi:bitbucket:rejected:pullrequest`. */
  eventType?: string;
  /** The repository the pull request belongs to. */
  repository?: { uuid?: string };
  /** The pull request itself. */
  pullrequest?: { id?: number };
}

/**
 * Cleans the store of a pull request that was declined.
 *
 * @param event the event the platform delivered
 * @returns nothing; the store is cleaned, not reported
 */
export async function onRejected(event: RejectedEvent): Promise<void> {
  if (event.selfGenerated) return;

  const repository = repositoryOf(event);
  if (repository === null) return;

  const prId = prIdOf(event);
  if (prId === null) return;

  if (!isPullRequestEvent(event)) return;

  const scope = eventScope(event);
  const prKey = `${repository.uuid}:${prId}`;

  try {
    const result = await cleanupPullRequest(scope, repository.uuid, prId);
    if (!result.listingComplete) {
      // The cleanup could not look at every key of the pull request, so a
      // key another part of the app wrote under the same prefix may have
      // survived without being seen. The failure is said out loud.
      console.warn(
        `pranata: the cleanup of ${prKey} could not look at every key of the pull request`,
      );
    }
    if (result.survivors.length > 0) {
      // A key that survived the cleanup is still there, and the watchdog
      // would still see it. The failure is said out loud: a pull request
      // that was declined must not go on being watched.
      console.warn(
        `pranata: ${result.survivors.length} key(s) of the declined pull request survived the cleanup`,
      );
    }
  } catch (error) {
    // The cleanup failed. The handler does not throw for a store that could
    // not be cleaned: the platform is not asked to run it again, and the
    // failure is said out loud instead.
    console.warn(`pranata: the store was not cleaned: ${messageOf(error)}`);
  }
}

/**
 * The repository the event is about.
 *
 * The braces the platform spells the uuid with are taken off here, once:
 * the store refuses them.
 *
 * @param event the event the platform delivered
 * @returns the repository, or `null` when the event carries none
 */
function repositoryOf(event: RejectedEvent): RepositoryRef | null {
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
function prIdOf(event: RejectedEvent): number | null {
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
function isPullRequestEvent(event: RejectedEvent): boolean {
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
