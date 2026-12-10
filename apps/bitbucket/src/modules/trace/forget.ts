/**
 * The forgetting of the trail.
 *
 * The trail is the record: who wrote a pull request, who approved it,
 * which ticket it carried and which files it changed. It is kept on
 * purpose. But a customer who needs one pull request, one repository or a
 * whole installation to be forgotten needs a way to ask for it that does
 * not involve uninstalling the app and losing the working surface with it.
 *
 * This module is that way. It is the **decision of what is to be deleted**,
 * and the data layer below it is the hand that does it.
 *
 * The rules that shape it:
 *
 * - **A delete is a request from the site, and it is reported.** The
 *   request carries the account that asked for it, and a request without
 *   one is refused: the app never deletes its own record on its own. The
 *   answer carries the number of rows that were removed, so the site can
 *   be told what happened.
 * - **The app deletes its own record and nothing else.** A forgotten pull
 *   request is still a pull request, its comments are still there and the
 *   ticket is still the ticket. The answer says so out loud.
 * - **The two apps do not share a database.** What this app forgets is
 *   what this app holds; the rows of the other app are its own.
 * - **The scope is decided here, not in the data layer.** The data layer
 *   is told what to remove; the module says what "a repository" or "a pull
 *   request" is, and how the two are named.
 */

import {
  deleteTrailOfInstallation,
  deleteTrailOfPullRequest,
  deleteTrailOfRepository,
  SqlDataError,
  type TrailDeletion,
} from '../../../../../src/data/ownershipRepo';
import { unwrapUuid } from '../../../../../src/core/uuid';

/** What a request asks to be forgotten. */
export type TrailScope =
  | {
      /** One pull request. */
      kind: 'pull-request';
      /** The repository it belongs to, as the uuid the platform spells. */
      repoUuid: string;
      /** The number of the pull request. */
      prId: number;
    }
  | {
      /** Every pull request of one repository. */
      kind: 'repository';
      /** The repository, as the uuid the platform spells. */
      repoUuid: string;
    }
  | {
      /** Everything this app holds. */
      kind: 'installation';
    };

/** The kinds of scope, without what each of them carries. */
export type TrailScopeKind = TrailScope['kind'];

/** A request to forget part of the trail. */
export interface TrailForgettingRequest {
  /** What is to be forgotten. */
  scope: TrailScope;
  /**
   * The account that asked for it.
   *
   * The request comes from the site, and the account that made it is what
   * makes it a request. A request without one is refused.
   */
  requestedBy: string;
}

/** What a request did. */
export interface TrailForgettingReport {
  /** The scope that was forgotten. */
  scope: TrailScopeKind;
  /** The rows that were removed, by table. */
  removed: TrailDeletion;
  /**
   * What the request did not touch.
   *
   * The answer says it out loud, because a site that asks for a row to be
   * removed is entitled to know that the pull request itself is still
   * there.
   */
  notRemoved: readonly string[];
}

/**
 * What a request never touches.
 *
 * These are the sentences a site is told, and they are the same for every
 * scope: the app deletes its own record of a pull request, and never the
 * pull request.
 */
const NOT_REMOVED: readonly string[] = [
  'The pull request itself, its comments and its diff: what the site holds is not ours to delete.',
  'The ticket and the work items: they belong to the site.',
  'The rows of the other app: the two apps do not share a database.',
];

/**
 * Forgets the trail a request names.
 *
 * @param request the request from the site
 * @returns what was removed, and what was not
 */
export async function forgetTrail(
  request: TrailForgettingRequest,
): Promise<TrailForgettingReport> {
  const requestedBy = request.requestedBy.trim();
  if (requestedBy.length === 0) {
    // The app never deletes its own record on its own: a delete is a
    // request from the site, and the account that made it is what makes
    // it a request.
    throw new SqlDataError(
      'refused',
      'A request to forget the trail has to say who asked for it.',
    );
  }

  const scope = request.scope;
  switch (scope.kind) {
    case 'pull-request': {
      const prKey = pullRequestKey(scope.repoUuid, scope.prId);
      const removed = await deleteTrailOfPullRequest(prKey);
      return { scope: 'pull-request', removed, notRemoved: NOT_REMOVED };
    }
    case 'repository': {
      const removed = await deleteTrailOfRepository(repositoryUuid(scope.repoUuid));
      return { scope: 'repository', removed, notRemoved: NOT_REMOVED };
    }
    case 'installation': {
      const removed = await deleteTrailOfInstallation();
      return { scope: 'installation', removed, notRemoved: NOT_REMOVED };
    }
  }
}

/**
 * The key of one pull request.
 *
 * The key is `{repoUuid}:{prId}` — the uuid of the repository and the
 * number of the pull request — and it is the name every row of that pull
 * request is stored under.
 *
 * @param repoUuid the repository, as the uuid the platform spells
 * @param prId the number of the pull request
 * @returns the key of that pull request
 */
function pullRequestKey(repoUuid: string, prId: number): string {
  const uuid = repositoryUuid(repoUuid);
  if (!Number.isSafeInteger(prId) || prId <= 0) {
    throw new SqlDataError('refused', 'The number of a pull request has to be a positive number.');
  }
  return `${uuid}:${prId}`;
}

/**
 * The uuid of a repository.
 *
 * The braces the platform spells the uuid with are taken off here, once:
 * the store refuses them.
 *
 * @param repoUuid the repository, as the uuid the platform spells
 * @returns the uuid, without the braces
 */
function repositoryUuid(repoUuid: string): string {
  const uuid = unwrapUuid(repoUuid.trim());
  if (uuid.length === 0) {
    throw new SqlDataError('refused', 'A repository needs a uuid.');
  }
  return uuid;
}
