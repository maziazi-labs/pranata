/**
 * Whether the person may read a pull request.
 *
 * Every surface that answers **about a pull request to a person** asks this
 * question first, and it asks it the same way: with the person's own read of
 * the pull request (`canReadPullRequest()`, which runs `asUser()` on purpose).
 *
 * The question is not decoration. The app holds `read:pullrequest:bitbucket`
 * for the whole site, so a read made as the app succeeds for everybody — a
 * guard built on it would answer "yes" to a person who may not see the pull
 * request, and guard nothing. The platform's own read of the pull request,
 * made as the person, is the only proof of permission there is.
 *
 * The answer is **one refusal for two causes**. A pull request the person may
 * not see comes back 403, and one that is not there comes back 404; an answer
 * that named the cause would tell the caller whether a pull request they
 * cannot see exists. The two are therefore one refusal, and the refusal says
 * nothing about the pull request.
 *
 * The third answer is not a refusal: a platform that did not answer has said
 * nothing about this person's permission, and a caller that is turned into a
 * refused person by a store that fell over is a caller turned away from a
 * pull request they may well read.
 */

import { canReadPullRequest } from '../api/bitbucket';

/**
 * What the app could learn about the person's access to a pull request.
 *
 * - `allowed` — the person may read the pull request.
 * - `refused` — the platform refused the person's read of the pull request:
 *   one sentence for the two causes, and nothing about the pull request.
 * - `unverified` — the check itself could not be carried out.
 */
export type PullRequestAccess = 'allowed' | 'refused' | 'unverified';

/**
 * Asks the platform whether the person may read a pull request.
 *
 * The read is made as the person, and every spelling of the path is read, so
 * that the number of requests does not depend on the answer (see
 * `canReadPullRequest()`).
 *
 * @param repoUuid the uuid of the repository the pull request is in
 * @param prId the number of the pull request
 * @returns what the app could learn about the person's access
 */
export async function readAccessOf(repoUuid: string, prId: number): Promise<PullRequestAccess> {
  const access = await canReadPullRequest({ uuid: repoUuid }, prId);
  if (access.ok) {
    return 'allowed';
  }
  if (access.failure.code === 'forbidden' || access.failure.code === 'not_found') {
    // One sentence for both causes: an answer that named the cause would
    // tell the caller whether a pull request they cannot see exists.
    return 'refused';
  }
  // The check itself could not be carried out. It is not a refusal: a
  // platform that did not answer has said nothing about this person's
  // permission.
  return 'unverified';
}
