/**
 * The Bitbucket client of the site app — a client that reads nothing.
 *
 * The platform does not let one app hold a pull request scope and a site
 * scope at the same time, so this app may not read Bitbucket at all. The pull
 * request a bug was traced to lives in the pull request app, and this client
 * says so instead of asking.
 *
 * The consequence is written down here because it is the whole reason the Bug
 * Trace panel changed: a panel in this app may not name a pull request it
 * has not seen, and a pull request it has not seen is every pull request.
 */

import type { ApiResult } from '../../../../src/api/http';

/** The repository a pull request lives in. */
export interface RepositoryRef {
  /** The repository's UUID — with or without the braces the platform spells it with. */
  uuid: string;
  /** The workspace slug, when the caller knows it. */
  workspace?: string;
  /** The repository slug, when the caller knows it. */
  slug?: string;
}

/** The author of a pull request, as the platform names them. */
export interface PullRequestAuthor {
  /** The Atlassian account id of the author, when the platform carries one. */
  accountId: string | null;
  /** The name the platform shows, when it shows one. */
  displayName: string | null;
}

/**
 * Reads the author of one pull request.
 *
 * @param repository the repository the pull request lives in
 * @param prId the number of the pull request
 * @returns the failure this app always ends in
 */
export async function readPullRequestAuthor(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestAuthor>> {
  void repository;
  void prId;
  return { ok: false, failure: { code: 'forbidden', status: null } };
}
