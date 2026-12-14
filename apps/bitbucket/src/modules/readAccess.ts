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
 *
 * The **address** of the repository decides what the platform's answer is
 * about. The platform answers a repository under its workspace and its slug
 * and never under the repository alone (measured 2026-12-09 against the
 * Bitbucket Cloud API), so a read that names the repository alone asks about
 * a repository that is not there: the platform answers 404, and that answer
 * says nothing about the person who is looking. A refusal under an address
 * the platform knows is a verdict about the person; a refusal under an
 * address the platform does not know is a verdict about the app, and the app
 * does not turn that into an accusation against the person.
 */

import { canReadPullRequest } from '../api/bitbucket';
import type { RepositoryRef } from '../api/repositoryRef';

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
 * The shape of a uuid, as the platform spells it.
 *
 * A uuid that lost its braces is still a uuid, and the platform answers a
 * path under the slug of a workspace and under the uuid of one under two
 * different paths.
 */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Asks the platform whether the person may read a pull request.
 *
 * The read is made as the person, and every spelling of the path is read, so
 * that the number of requests does not depend on the answer (see
 * `canReadPullRequest()`).
 *
 * @param repoUuid the uuid of the repository the pull request is in
 * @param prId the number of the pull request
 * @param workspace the workspace the repository lives in, when it is known
 * @returns what the app could learn about the person's access
 */
export async function readAccessOf(
  repoUuid: string,
  prId: number,
  workspace?: string | undefined,
): Promise<PullRequestAccess> {
  const repository: RepositoryRef =
    workspace === undefined ? { uuid: repoUuid } : { uuid: repoUuid, workspace };
  const access = await canReadPullRequest(repository, prId);
  if (access.ok) {
    return 'allowed';
  }
  if (access.failure.code === 'forbidden' || access.failure.code === 'not_found') {
    // One sentence for both causes: an answer that named the cause would
    // tell the caller whether a pull request they cannot see exists.
    //
    // The address decides what the refusal is about. Under an address the
    // platform knows, the refusal is a verdict about the person; under an
    // address the platform does not know, it is a verdict about the app, and
    // the app says that it could not check rather than that the person may
    // not read.
    return workspace === undefined ? 'unverified' : 'refused';
  }
  // The check itself could not be carried out. It is not a refusal: a
  // platform that did not answer has said nothing about this person's
  // permission.
  return 'unverified';
}

/**
 * The workspace the context of the platform names.
 *
 * The context of a panel carries the workspace under `workspaceId` — the uuid
 * of the workspace, spelled with the braces the platform spells it with
 * (measured on the development site on 2026-12-01) — and the context of a
 * trigger carries the same id under `cloudId`, without the braces. The
 * extension may carry the workspace as an object of its own.
 *
 * The name is **canonicalised** before it is handed back: a uuid that lost
 * its braces is put back into them, because the platform answers a path under
 * the slug of a workspace and under the uuid of one under two different
 * paths, and a uuid that is read as a slug is a path of a repository that is
 * not there.
 *
 * A context that names no workspace names none: a caller that has no address
 * asks the platform under an address it does not know, and the answer it
 * gets back is not a verdict about the person.
 *
 * @param context the context the platform delivered
 * @returns the workspace, or `undefined` when the context names none
 */
export function workspaceOfContext(context: unknown): string | undefined {
  const root = recordOf(context);
  if (root === null) {
    return undefined;
  }
  const extension = recordOf(root['extension']);
  const candidates: unknown[] = [
    root['workspaceId'],
    root['cloudId'],
    extension === null ? undefined : extension['workspace'],
    root['workspace'],
  ];
  for (const candidate of candidates) {
    const named = namedWorkspace(candidate);
    if (named !== null) {
      return named;
    }
  }
  return undefined;
}

/**
 * The workspace a value names, in the spelling the platform answers a path
 * under.
 *
 * @param value the value that may name a workspace
 * @returns the workspace, or `null` when the value names none
 */
function namedWorkspace(value: unknown): string | null {
  if (typeof value === 'string') {
    return canonicalWorkspace(value);
  }
  const record = recordOf(value);
  if (record === null) {
    return null;
  }
  const uuid = record['uuid'];
  return typeof uuid === 'string' ? canonicalWorkspace(uuid) : null;
}

/**
 * The workspace, in the spelling the platform answers a path under.
 *
 * A uuid is spelled with the braces the platform spells it with, and a slug
 * is left alone.
 *
 * @param workspace the name of the workspace
 * @returns the name in the spelling a path is written from, or `null` when
 *   the name is empty
 */
function canonicalWorkspace(workspace: string): string | null {
  const trimmed = workspace.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  if (UUID_SHAPE.test(trimmed)) {
    return `{${trimmed}}`;
  }
  return trimmed;
}

/**
 * A value as an object, when it is one.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not an object
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}
