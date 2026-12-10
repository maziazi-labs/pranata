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
 *   answer carries the account that asked, the number of rows that were
 *   removed, and what could not be removed.
 * - **The app deletes its own record in its database and nothing else.** A
 *   forgotten pull request is still a pull request, its comments are still
 *   there and the ticket is still the ticket. The answer says so out loud.
 * - **The two apps do not share a database.** What this app forgets is
 *   what this app holds; the rows of the other app are its own.
 * - **The scope is decided here, not in the data layer.** The data layer
 *   is told what to remove; the module says what "a repository" or "a pull
 *   request" is, and how the two are named.
 * - **A request is read, not trusted.** The request comes from outside the
 *   module, so it is read the way the platform payloads are read, and
 *   what it says that the module does not know is refused.
 * - **The caller is the authorization.** The module checks that the request
 *   says who asked for it, and carries that account into the answer so
 *   that the surface can be audited — but it cannot check the account
 *   itself: it does not know who may ask, and the installation scope
 *   removes every row of the database. That is the job of the surface
 *   that calls this module (issue #147), and it has to happen there.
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
  /** What was forgotten, in the words of the request. */
  forgotten: string;
  /** The account that asked for it. */
  requestedBy: string;
  /** The rows that were removed, by table. */
  removed: TrailDeletion;
  /**
   * What could not be removed.
   *
   * The engine has no transaction that spans the tables, so a delete that
   * fails halfway leaves the rows it did remove gone. This says what was
   * left behind, because a delete that is reported as done and was not is
   * the one answer a site must not get.
   */
  failed: readonly string[];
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
const NOT_REMOVED: readonly string[] = Object.freeze([
  'The pull request itself, its comments and its diff: what the site holds is not ours to delete.',
  'The ticket and the work items: they belong to the site.',
  'The keys in the store: the ones of a pull request that landed or was declined were cleaned then, and the ones of a pull request that is still open are still there — the app is still watching it.',
  'The cached verdicts, the reading guides and the cut-off markers: the verdict and the marker are keyed by the hash of a diff and the digest of its context, and the guide by the hash of a diff alone — none of them by a pull request, so a request cannot name them and they are not removed here. The verdict and the guide are trusted for seven days, and the marker for an hour.',
  'The rows of the other app: the two apps do not share a database.',
]);

/**
 * What a request does not touch, for the scope it names.
 *
 * The counter of the files that have carried a bug belongs to the file,
 * and it cannot be split between the pull requests that filled it — so it
 * is not part of the trail of a pull request, nor of the trail of a
 * repository. The whole installation is the other way round: it is every
 * file there is, so the rows this app holds go with it.
 *
 * Either way the counter a customer has is the one of the other app — the
 * site — in its own database, and that one is not removed here.
 *
 * @param scope the scope that was forgotten
 * @returns the sentences a site is told
 */
function notRemovedOf(scope: TrailScopeKind): readonly string[] {
  if (scope === 'installation') {
    // The installation takes the rows of this app's own table with it, so
    // what is left is the counter of the other app — the one a customer
    // actually has, in the site's own database.
    return [
      ...NOT_REMOVED,
      'The counter of the files that have carried a bug: the rows this app holds went with the installation, but the counter a customer has is written by the other app — the site — in its own database, so it is not removed here.',
    ];
  }
  const subject = scope === 'pull-request' ? 'pull request' : 'repository';
  return [
    ...NOT_REMOVED,
    `The counter of the files that have carried a bug: it belongs to the file, not to the ${subject}, and the counter a customer has is written by the other app — the site — in its own database, so it is not removed here.`,
  ];
}

/**
 * Forgets the trail a request names.
 *
 * @param request the request from the site, as it arrived
 * @returns what was removed, what could not be removed, and what was not touched
 */
export async function forgetTrail(request: unknown): Promise<TrailForgettingReport> {
  const read = readTrailRequest(request);

  switch (read.scope.kind) {
    case 'pull-request': {
      const prKey = pullRequestKey(read.scope.repoUuid, read.scope.prId);
      const result = await deleteTrailOfPullRequest(prKey);
      return report('pull-request', `the pull request ${prKey}`, read.requestedBy, result);
    }
    case 'repository': {
      const repoUuid = repositoryUuid(read.scope.repoUuid);
      const result = await deleteTrailOfRepository(repoUuid);
      return report('repository', `the repository ${repoUuid}`, read.requestedBy, result);
    }
    case 'installation': {
      const result = await deleteTrailOfInstallation();
      return report('installation', 'every row of the installation', read.requestedBy, result);
    }
  }
}

/**
 * The answer of a request.
 *
 * A request that could not remove everything says so out loud: the rows
 * that went are counted, and what stayed behind is named.
 *
 * @param scope the scope that was forgotten
 * @param forgotten what was forgotten, in the words of the request
 * @param requestedBy the account that asked for it
 * @param result what the store removed
 * @returns the answer of the request
 */
function report(
  scope: TrailScopeKind,
  forgotten: string,
  requestedBy: string,
  result: { removed: TrailDeletion; failed: readonly string[] },
): TrailForgettingReport {
  if (result.failed.length > 0) {
    // Something was left behind, and the site has to hear it from the
    // answer and not only from the log.
    console.warn(
      `pranata: the trail of ${forgotten} was not removed whole: ${result.failed.join('; ')}`,
    );
  }
  return {
    scope,
    forgotten,
    requestedBy,
    removed: result.removed,
    failed: result.failed,
    notRemoved: notRemovedOf(scope),
  };
}

/**
 * The request, as it was read.
 *
 * The request comes from outside the module — from a surface of the app,
 * and from there from a person — so it is read the way the platform
 * payloads are read: what it says that the module does not know is
 * refused, and what it leaves out is not filled in with a guess.
 *
 * @param request the request as it arrived
 * @returns the request, read
 */
function readTrailRequest(request: unknown): TrailForgettingRequest {
  if (typeof request !== 'object' || request === null) {
    throw new SqlDataError('refused', 'A request to forget the trail has to be an object.');
  }
  const record = request as Record<string, unknown>;

  const requestedBy = textOf(record.requestedBy);
  if (requestedBy === null) {
    throw new SqlDataError(
      'refused',
      'A request to forget the trail has to say who asked for it.',
    );
  }

  return { scope: readScope(record.scope), requestedBy };
}

/**
 * The scope of a request, as it was read.
 *
 * @param scope the scope as it arrived
 * @returns the scope, read
 */
function readScope(scope: unknown): TrailScope {
  if (typeof scope !== 'object' || scope === null) {
    throw new SqlDataError(
      'refused',
      'A request to forget the trail has to name what is to be forgotten.',
    );
  }
  const record = scope as Record<string, unknown>;

  if (record.kind === 'installation') {
    return { kind: 'installation' };
  }
  if (record.kind === 'pull-request') {
    return {
      kind: 'pull-request',
      repoUuid: uuidOf(record.repoUuid),
      prId: numberOf(record.prId),
    };
  }
  if (record.kind === 'repository') {
    return { kind: 'repository', repoUuid: uuidOf(record.repoUuid) };
  }
  throw new SqlDataError(
    'refused',
    'A request to forget the trail has to name a scope the app knows.',
  );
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
  if (!Number.isSafeInteger(prId) || prId <= 0) {
    throw new SqlDataError('refused', 'The number of a pull request has to be a positive number.');
  }
  return `${repositoryUuid(repoUuid)}:${prId}`;
}

/**
 * The uuid of a repository.
 *
 * The braces the platform spells the uuid with are taken off here, once:
 * the store refuses them. A uuid that still carries braces after that is
 * refused as well — it is not a uuid the platform spells, and unwrapping
 * it a second time would name rows that are not there.
 *
 * @param repoUuid the repository, as the uuid the platform spells
 * @returns the uuid, without the braces
 */
function repositoryUuid(repoUuid: string): string {
  const uuid = unwrapUuid(repoUuid.trim());
  if (uuid.length === 0) {
    throw new SqlDataError('refused', 'A repository needs a uuid.');
  }
  if (uuid.startsWith('{') || uuid.endsWith('}')) {
    throw new SqlDataError('refused', 'The uuid of a repository cannot carry braces.');
  }
  return uuid;
}

/**
 * A text that is there.
 *
 * @param value the value to read
 * @returns the text, or `null` when it is not a text that is there
 */
function textOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

/**
 * The uuid of a repository, as it was read.
 *
 * @param value the value to read
 * @returns the uuid, without the braces
 */
function uuidOf(value: unknown): string {
  const text = textOf(value);
  if (text === null) {
    throw new SqlDataError('refused', 'A repository needs a uuid.');
  }
  return repositoryUuid(text);
}

/**
 * The number of a pull request, as it was read.
 *
 * @param value the value to read
 * @returns the number of the pull request
 */
function numberOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new SqlDataError('refused', 'The number of a pull request has to be a positive number.');
  }
  return value;
}
