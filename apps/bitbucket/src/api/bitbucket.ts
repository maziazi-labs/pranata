/**
 * The Bitbucket side of the boundary.
 *
 * Almost every read here runs **as the app** (`api.asApp()`), because a
 * trigger has no user to run as: the checks run on the pull request event, and
 * the event is the app's own work.
 *
 * The two exceptions are `canReadPullRequest()` and `readForgetRights()`,
 * which run `asUser()` on purpose. Each asks about **this person** — whether
 * they may see the pull request, whether they administer its workspace — and
 * an app read cannot answer either: the app holds the site's own permission
 * and would say yes to everybody.
 *
 * The **writes** of a person are the third place `asUser()` is used: the
 * approval and the comment of a Lead run under the name of the person who
 * confirmed them, because a Lead's decision is a person's decision
 * (ECOHELP-195876). The grant of a call is named by its caller — see
 * {@link BitbucketGrant} — and a trigger, which has no person behind it,
 * keeps the app's own.
 *
 * The repository is addressed by its **path**. The pull request event carries
 * the repository's UUID and slug, and the workspace's UUID, so the path
 * `/2.0/repositories/{workspace}/{slug}` is the one that is tried first
 * (measured 2026-12-09 against the Bitbucket Cloud API). The platform spells
 * its uuid in more than one way, and the spellings are tried in turn: a
 * spelling the platform does not know answers that there is no such thing,
 * and the read goes on with the next one.
 *
 * Every path is built with `route`, and every segment that goes into one is
 * checked first: `route` refuses a segment that would change the path by
 * throwing, and a read that throws is a read that never happened.
 *
 * Nothing here throws. A read that fails is a value with a code, and the
 * caller turns it into `unknown` or `skipped` — never into a pass.
 */

import api, { route } from '@forge/api';
import type { APIResponse, Route } from '@forge/api';

import { toChangedFileStatus } from '../../../../src/core/guards';
import type { ForgetAuthority } from '../../../../src/core/forgetSurface';
import { isUuidShape, unwrapUuid } from '../../../../src/core/uuid';
import type { ChangedFileStatus } from '../../../../src/core/types';
import {
  failureOfStatus,
  isPathName,
  isRecord,
  readArray,
  readJson,
  readNumber,
  readRecord,
  readString,
  readText,
  safeSegment,
} from '../../../../src/api/http';
import type { ApiFailure, ApiResult } from '../../../../src/api/http';
import type { RepositoryRef } from './repositoryRef';

export type { RepositoryRef } from './repositoryRef';
export { repositoryRefOfEvent } from './repositoryRef';

/**
 * The grant a call to Bitbucket runs under.
 *
 * - `user` — the call runs **as the person who asked**. The platform answers
 *   with that person's own permissions, refuses what they may not see, and
 *   attributes the write to them. A Lead action is a person's action, and it
 *   is carried out under their name.
 * - `app` — the call runs **as the app**. It is the only grant a trigger
 *   has: a trigger has no person behind it, and `asUser()` is not available
 *   there. The writes of the triggers — the trail, the overlap radar, the
 *   stale sweep — are the app's own work.
 *
 * The grant is **named by the caller** and never guessed: a write that a
 * person asked for is made under that person, and a write the app made on its
 * own is made under the app.
 */
export type BitbucketGrant = 'app' | 'user';

/**
 * The Bitbucket caller of one grant.
 *
 * It is the one method a grant needs, so that the two grants answer with the
 * same type and a caller of this file may hold either of them.
 */
type BitbucketCaller = Pick<ReturnType<typeof api.asUser>, 'requestBitbucket'>;

/**
 * The caller of one grant.
 *
 * @param grant the grant the call runs under
 * @returns the Bitbucket caller of that grant
 */
function clientOf(grant: BitbucketGrant): BitbucketCaller {
  return grant === 'user' ? api.asUser() : api.asApp();
}

/** How many files one page of a list holds. */
const PAGE_SIZE = 100;

/** How many pages of one list are read before the read is called incomplete. */
const MAX_PAGES = 20;

/** How many directories of one round of the walk of the tree are read. */
const MAX_DIRECTORIES = 16;

/**
 * How many rounds the walk of the repository tree is bound to.
 *
 * A round reads one level of the tree, so the bound is the **depth** the
 * walk reaches. Three levels were not enough: a repository whose sources
 * live under `apps/bitbucket/src/modules/...` is deeper than that, and a
 * walk that stopped at the third level left the test-evidence check
 * without the files it has to look at — a tree that was not whole, and a
 * check that concluded `unknown` where it had to conclude `missing`.
 *
 * Ten levels is the depth of the deepest repository this app knows of, and
 * the calls of the listing (`MAX_TREE_CALLS`) are what stops a walk that
 * outruns the time of the function.
 */
const MAX_TREE_ROUNDS = 10;

/**
 * How many calls one listing of the tree may make.
 *
 * The tree is read a directory at a time, and every directory is read a page
 * at a time: the bounds of the tree multiply, and a walk that outruns the
 * time of the function is a walk that never answers at all. The listing stops
 * when the calls are spent and says that it is a part of the tree.
 */
const MAX_TREE_CALLS = 40;

/** What the platform says about a pull request, as the checks need it. */
export interface PullRequestSummary {
  /** The pull request's number. */
  id: number;
  /** Its title. */
  title: string;
  /** Its description, as the platform spells it. */
  description: string;
  /** The branch the changes come from. */
  sourceBranch: string;
  /** The branch the changes go to. */
  destinationBranch: string;
  /** The commit the pull request is at. */
  headCommit: string;
  /**
   * When the pull request was created, as the platform spells it.
   *
   * `null` when the platform did not say: a pull request without a creation
   * time is still a pull request, and the caller that needs the moment
   * (the comments of the ticket are cut at it) has to do without it.
   */
  createdOn: string | null;
}

/** One file of the diffstat: what happened to it, and how much of it changed. */
export interface DiffstatFile {
  /** The path of the file, relative to the root of the repository. */
  path: string;
  /** What happened to it. */
  status: ChangedFileStatus;
  /** How many lines the change added. */
  linesAdded: number;
  /** How many lines the change removed. */
  linesRemoved: number;
}

/** One commit of the pull request. */
export interface CommitSummary {
  /** The commit's hash. */
  hash: string;
  /** The first line of its message. */
  title: string;
}

/** The files of the diffstat, and whether every page of it was read. */
export interface DiffstatListing {
  /** The files that were read. */
  files: DiffstatFile[];
  /**
   * Whether every page of the diffstat was read.
   *
   * `false` means the list was cut off by the bounds of this client, or that
   * an entry of it could not be read, so the churn of the pull request is
   * understated and nothing may be concluded from it.
   */
  complete: boolean;
}

/** The commits of the pull request, and whether every page of them was read. */
export interface CommitListing {
  /** The commits that were read. */
  commits: CommitSummary[];
  /** Whether every page of the commits was read. */
  complete: boolean;
}

/** The files of the repository, and whether the listing saw all of them. */
export interface RepositoryListing {
  /** The paths of the files that were found. */
  paths: string[];
  /**
   * Whether the listing saw the whole tree.
   *
   * `false` means the tree was larger than the bounds of this client, or that
   * a directory of it could not be read, so the list is a part of the
   * repository and not the repository. A caller that needs the whole tree —
   * the test-evidence check does — must not conclude anything from a part of
   * it.
   */
  complete: boolean;
  /**
   * The directories of the tree that were not read.
   *
   * The tree is the one listing that reads more than one thing at a time, so
   * it is also the one listing that has to say **which** of its directories
   * were left out. A directory the walk never reached, a directory whose
   * calls were spent, a directory whose name could not go into a path, a
   * directory whose pages ran out, an entry whose type could not be read, a
   * path that names a directory outside the one that was read and a
   * directory that a listing named by implication and that the walk never
   * read are seven different things, and all seven are named here.
   *
   * An entry of a listing whose **path** could not be read is the eighth:
   * it is named by what it carries, because it is the one thing of a listing
   * that cannot be named by a path.
   */
  unreadDirectories: string[];
}

/** How many calls a listing of the tree has spent. */
interface CallBudget {
  /** The calls that were made. */
  used: number;
}

/**
 * The directories that the listings of the tree named by implication.
 *
 * The answer of a listing holds the direct contents of the directory that was
 * read, so an entry that is deeper than a direct child names a directory in
 * between that the listing did not enumerate. Whether that directory was
 * read is a question the walk answers at its end, and not the listing: the
 * walk may reach it under another path.
 */
interface ImpliedDirectories {
  /** The names of the directories that were named by implication. */
  names: string[];
}

/**
 * One spelling of the path of a repository.
 *
 * The spelling is kept as **text** next to the path it makes: the text is
 * what a caller may carry — through JSON, through a log, through the
 * storage of this app — and the path is written from the text here, where it
 * is checked.
 */
interface RepositorySpelling {
  /** The spelling, as text under `/2.0/repositories`. */
  readonly text: string;
  /** The path of the repository under that spelling. */
  readonly route: Route;
}

/**
 * The spellings of the path of a repository, and the one that answered.
 *
 * The spelling is resolved **once** for a listing: a site that knows the
 * repository under its uuid alone answers every directory of the tree with a
 * 404 under the other spellings, and a listing that asked again for every
 * directory would spend half of its calls on answers it already knows.
 */
/** The shape of the path of a directory: with a slash at its end, or without one. */
type DirectoryShape = 'slash' | 'plain';

interface RepositorySpellings {
  /** The spellings, in the order they are tried. */
  readonly spellings: readonly RepositorySpelling[];
  /** The spelling that answered, once one has. */
  settled: RepositorySpelling | undefined;
  /** The shape of the path of a directory that answered, once one has. */
  shape: DirectoryShape | undefined;
}

/**
 * Resolves the spelling of the repository's path.
 *
 * The platform spells a repository under more than one path, and a spelling
 * it does not know answers that there is no such thing. A caller that reads
 * more than one thing of the same repository resolves the spelling once, here,
 * and carries it in the `root` of the repository it passes on: the other
 * reads then ask only for the spelling that answers.
 *
 * @param repository the repository to address
 * @returns the repository with the spelling that answered, or the reason there is none
 */
export async function resolveRepository(
  repository: RepositoryRef,
): Promise<ApiResult<RepositoryRef>> {
  const spellings = repositorySpellings(repository);
  if (spellings.length === 0) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const answer = await firstAnswering(spellings, (root) =>
    readJson(() => api.asApp().requestBitbucket(route`${root}`), isRecord),
  );
  if (!answer.answer.ok) return answer.answer;

  const body = readRecord(answer.answer.value);
  return {
    ok: true,
    value: {
      ...repository,
      ...(body === null ? {} : addressOf(body)),
      root: answer.spelling.text,
    },
    status: answer.answer.status,
  };
}

/**
 * The address the platform answers with.
 *
 * The answer of a repository carries its own address: the slug of the
 * repository, and the slug and the uuid of the workspace it is in. Keeping
 * them means a later read of the same repository does not have to be
 * discovered again, and does not depend on the event that named it.
 *
 * @param answer the body the platform answered with
 * @returns the address it carried, and nothing when it carried none
 */
function addressOf(answer: Record<string, unknown>): Partial<RepositoryRef> {
  const address: Partial<RepositoryRef> = {};

  const workspace = readRecord(answer.workspace);
  if (workspace !== null) {
    const slug = readString(workspace.slug);
    if (slug !== null && slug.length > 0) {
      address.workspace = slug;
    } else {
      const uuid = readString(workspace.uuid);
      if (uuid !== null && uuid.length > 0) address.workspace = uuid;
    }
  }

  const slug = readString(answer.slug);
  if (slug !== null && slug.length > 0) address.slug = slug;

  return address;
}

/**
 * Whether the **person** the app is acting for may read one pull request.
 *
 * The read is `asUser()` on purpose: the platform answers with the person's
 * own permissions, so a pull request that person may not see comes back 403
 * or 404 — the two answers this function refuses. A read that the platform
 * refuses is the only proof of permission there is, and it is proof of
 * exactly the thing that matters: whether this person may see this pull
 * request.
 *
 * It is deliberately **not** the app's own read. `asApp()` passes every time,
 * because the app holds `read:pullrequest:bitbucket` for the whole site — a
 * guard built on it would answer "yes" to everybody and guard nothing.
 *
 * Every spelling of the path is read, so that the number of requests does not
 * depend on the answer: a read that stopped early would spend fewer requests
 * on a refusal than on a pull request that is not there, and the difference
 * would be a clock the caller can read.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns `true` when the person may read it, or the reason it is not known
 */
export async function canReadPullRequest(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<true>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  // Every spelling is read, every time, and the answers are combined by
  // precedence instead of by the first one that is not a 404.
  //
  // The constant number of reads is the point. A read that stopped at the
  // first non-404 would spend one request on a pull request the person may not
  // see (403) and two on one that is not there (404), and the number of round
  // trips would tell the caller which of the two it was — the exact thing the
  // one shared sentence exists to hide. Reading them together also means the
  // count is paid in parallel, so the wall clock does not move either.
  const answers = await Promise.all(
    spellings.map((spelling) =>
      readJson(
        () => api.asUser().requestBitbucket(route`${spelling.route}/pullrequests/${target}`),
        isRecord,
      ),
    ),
  );

  // One pass: any answer that allowed the read wins, and a refusal is kept in
  // case none did. The first failure is the fallback, so an answer set that
  // holds nothing (`spellings` is never empty, but the type does not say so)
  // is `unreadable` rather than a thrown error.
  let refusal: ApiFailure | null = null;
  let firstFailure: ApiFailure | null = null;
  for (const answer of answers) {
    if (answer.ok) return { ok: true, value: true, status: answer.status };
    firstFailure ??= answer.failure;
    // A refusal under one spelling is a refusal: the platform only says
    // `forbidden` about a path it knows.
    if (answer.failure.code === 'forbidden') refusal = answer.failure;
  }

  return { ok: false, failure: refusal ?? firstFailure ?? { code: 'unreadable', status: null } };
}

/**
 * What the app could learn about the person who is asking.
 *
 * The read is `asUser()` on purpose, for the same reason `canReadPullRequest`
 * is: the question is about **this person**, and the app's own read would
 * answer "yes" to everybody.
 *
 * The endpoint is one the platform reserves for the administrators of a
 * workspace: the platform answers it to an administrator and refuses it to
 * everybody else. The refusal is therefore the answer — a caller that is not
 * an administrator gets `403`, and a caller that is one gets `200`. A read that
 * did not answer at all says nothing about the caller, and is reported as
 * such: the caller is not turned into an administrator by a store that fell
 * over.
 *
 * The repository is resolved first, because the endpoint is addressed by the
 * path of the workspace, and that path is the app's own read: it says where
 * the repository is, not who may do what with it.
 *
 * @param repository the repository the panel is on
 * @returns what the app could learn about the caller, or the reason it could
 *   learn nothing
 */
export async function readForgetRights(
  repository: RepositoryRef,
): Promise<ApiResult<ForgetAuthority>> {
  const resolved = await resolveRepository(repository);
  if (!resolved.ok) return resolved;

  const workspace = resolved.value.workspace;
  if (workspace === undefined) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }
  const segment = safeSegment(workspace);
  if (segment === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const answer = await readText(() =>
    api.asUser().requestBitbucket(route`/2.0/workspaces/${segment}/permissions/repositories`),
  );

  if (answer.ok) {
    return { ok: true, value: { administrator: 'yes' }, status: answer.status };
  }
  if (answer.failure.code === 'forbidden' && answer.failure.status === 403) {
    // The platform knows the path and refuses it: the caller is not an
    // administrator of the workspace. The 403 alone says that — `forbidden`
    // is the code of a 401 as well, and a call that was not let in says
    // nothing about the caller.
    return { ok: true, value: { administrator: 'no' }, status: answer.failure.status };
  }
  // The read did not answer, so nothing is known about the caller.
  return { ok: false, failure: answer.failure };
}

/**
 * Reads one pull request.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns what the pull request is, or the reason there is no answer
 */
export async function readPullRequest(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestSummary>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(spellings, (root) =>
    readJson(
      () => api.asApp().requestBitbucket(route`${root}/pullrequests/${target}`),
      isRecord,
    ),
  );
  if (!first.answer.ok) return first.answer;

  return readSummary(first.answer.value, first.answer.status);
}

/**
 * Approves one pull request.
 *
 * The approval is the platform's own: the app approves the pull request, and
 * the platform records it. The body of the answer is not read — for a write,
 * the **status** is the fact, and a body that cannot be parsed does not
 * unwrite what the platform already did.
 *
 * The approval runs **as the person who confirmed it**: an approval is a
 * person's decision, and the platform attributes it to them and refuses it
 * when they may not approve. An approval made as the app would be an
 * approval nobody made (AMS-80761, ECOHELP-195876).
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param grant the grant the approval runs under
 * @returns whether the pull request was approved, and the reason it was not
 */
export async function approvePullRequest(
  repository: RepositoryRef,
  prId: number,
  grant: BitbucketGrant,
): Promise<ApiResult<null>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const client = clientOf(grant);
  const first = await firstAnswering(spellings, (root) =>
    writeBitbucket(() =>
      client.requestBitbucket(route`${root}/pullrequests/${target}/approve`, { method: 'POST' }),
    ),
  );
  return first.answer;
}

/**
 * Posts a comment on one pull request.
 *
 * The body is the comment in the shape the platform documents it: the text
 * under `content.raw`. The body of the answer is not read — for a write, the
 * **status** is the fact.
 *
 * The comment runs under the grant the caller names: the comment of a Lead
 * is the Lead's own comment (`user`), and the reminder of the stale sweep is
 * the app's own comment (`app`) — a trigger has no person behind it.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param body the text of the comment
 * @param grant the grant the comment runs under
 * @returns whether the comment was posted, and the reason it was not
 */
export async function postPullRequestComment(
  repository: RepositoryRef,
  prId: number,
  body: string,
  grant: BitbucketGrant,
): Promise<ApiResult<null>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const client = clientOf(grant);
  const first = await firstAnswering(spellings, (root) =>
    writeBitbucket(() =>
      client.requestBitbucket(route`${root}/pullrequests/${target}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: { raw: body } }),
      }),
    ),
  );
  return first.answer;
}

/**
 * Writes the one comment a module keeps on a pull request, and answers its id.
 *
 * The two cases are one call because they are one intent: **one pull request
 * holds one comment from this module.** When the caller knows the comment it
 * posted before, the call updates that comment; when it does not, the call
 * posts one. A caller that updates must not post a second one, and a caller
 * that posts must learn the id so that the next run can update.
 *
 * Unlike `postPullRequestComment()`, this call **does** read the body of an
 * answer: the id is in it, and the id is the whole point — it is what makes
 * the next run an update rather than a second comment.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param body the text of the comment
 * @param existingId the id of the comment to update, or `null` to post one
 * @returns the id of the comment that now holds the text — `null` when the write was taken and the id could not be read — and the reason the write did not happen
 */
export async function upsertPullRequestComment(
  repository: RepositoryRef,
  prId: number,
  body: string,
  existingId: number | null,
): Promise<ApiResult<number | null>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const payload = JSON.stringify({ content: { raw: body } });
  const first = await firstAnswering(spellings, (root) =>
    readJson(
      () =>
        existingId === null
          ? api.asApp().requestBitbucket(route`${root}/pullrequests/${target}/comments`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: payload,
            })
          : api.asApp().requestBitbucket(
              route`${root}/pullrequests/${target}/comments/${existingId}`,
              {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
              },
            ),
      isRecord,
    ),
  );

  if (!first.answer.ok) return first.answer;
  // A comment that was written and whose id cannot be read is a comment the
  // next run cannot update — but it **was** written, so the answer is `ok`
  // with no id rather than a failure. The caller is the one that can say
  // what it costs, and a failure here would report a comment that exists as
  // one that does not.
  //
  // The id becomes a path segment on the next run, so only a positive safe
  // integer is one: a fraction, a zero or a number past the safe range would
  // build a path the platform does not have, and the update would be a 404 at
  // best. The null test is not decoration: `Number.isSafeInteger` answers for
  // `unknown` and so does not narrow, and the comparison below needs a number.
  const read = readNumber(readRecord(first.answer.value)?.['id']);
  const id = read !== null && Number.isSafeInteger(read) && read > 0 ? read : null;
  return { ok: true, value: id, status: first.answer.status };
}

/**
 * One comment on a pull request.
 */
export interface PullRequestComment {
  /** The id of the comment. */
  id: number;
  /** The text of the comment. */
  body: string;
}

/**
 * Reads the comments of one pull request.
 *
 * The comments are read so that a module that keeps **one** comment on a
 * pull request can find the one it kept: the comment of this module is
 * found by what it says, and it is updated in its place rather than a second
 * one being written beside it.
 *
 * Every page is read: a pull request may hold more comments than one page
 * holds, and the comment of this module is the one that was written last.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the comments of the pull request, or the reason there are none
 */
export async function readPullRequestComments(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestComment[]>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const comments: PullRequestComment[] = [];
  let status = 200;
  let settled: RepositorySpelling | undefined;

  for (let number = 1; number <= MAX_PAGES; number += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api.asApp().requestBitbucket(
            route`${candidate}/pullrequests/${target}/comments?${pageOf(number)}`,
          ),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (settled === undefined) {
      const first = await firstAnswering(spellings, read);
      settled = first.spelling;
      answer = first.answer;
    } else {
      answer = await read(settled.route);
    }
    if (!answer.ok) {
      // A page that could not be read fails the whole list: the comments of
      // a pull request are read to find one of them, and a list that is a
      // part of one may not answer for the one that is looked for.
      return { ok: false, failure: answer.failure };
    }
    status = answer.status;

    const envelope = readRecord(answer.value);
    const entries = readArray(envelope?.['values']) ?? [];
    for (const entry of entries) {
      const comment = readCommentEntry(entry);
      if (comment !== null) comments.push(comment);
    }

    const page = readPage(envelope, entries.length);
    if (!page.next) return { ok: true, value: comments, status };
  }

  return { ok: true, value: comments, status };
}

/**
 * Reads one comment of a pull request.
 *
 * A comment whose id cannot be read is a comment that cannot be updated,
 * and a comment whose text cannot be read is a comment that cannot be
 * recognised: both are left out of the list.
 *
 * @param entry the entry of the answer
 * @returns the comment, or `null` when the entry cannot be read
 */
function readCommentEntry(entry: unknown): PullRequestComment | null {
  const record = readRecord(entry);
  if (record === null) return null;
  const id = readNumber(record['id']);
  if (id === null || !Number.isSafeInteger(id) || id <= 0) return null;
  const body = readString(readRecord(record['content'])?.['raw']);
  if (body === null) return null;
  return { id, body };
}

/**
 * One task on a pull request.
 */
export interface PullRequestTask {
  /** The id of the task. */
  id: number;
  /** Whether the task is still open. */
  state: 'RESOLVED' | 'UNRESOLVED';
  /** The text of the task. */
  body: string;
}

/**
 * Reads the tasks of one pull request.
 *
 * The tasks are read so that a module that keeps tasks on a pull request can
 * find the ones it kept: a task of this module is found by what it says, and
 * it is resolved in its place rather than a second one being written beside
 * it.
 *
 * Every page is read: a pull request may hold more tasks than one page holds,
 * and a task of this module may be on the last page.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the tasks of the pull request, or the reason there are none
 */
export async function readPullRequestTasks(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestTask[]>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const tasks: PullRequestTask[] = [];
  let status = 200;
  let settled: RepositorySpelling | undefined;

  for (let number = 1; number <= MAX_PAGES; number += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api
            .asApp()
            .requestBitbucket(route`${candidate}/pullrequests/${target}/tasks?${pageOf(number)}`),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (settled === undefined) {
      const first = await firstAnswering(spellings, read);
      settled = first.spelling;
      answer = first.answer;
    } else {
      answer = await read(settled.route);
    }
    if (!answer.ok) {
      // A page that could not be read fails the whole list: the tasks of a
      // pull request are read to find one of them, and a list that is a part
      // of one may not answer for the one that is looked for.
      return { ok: false, failure: answer.failure };
    }
    status = answer.status;

    const envelope = readRecord(answer.value);
    const entries = readArray(envelope?.['values']) ?? [];
    for (const entry of entries) {
      const task = readTaskEntry(entry);
      if (task !== null) tasks.push(task);
    }

    const page = readPage(envelope, entries.length);
    if (!page.next) return { ok: true, value: tasks, status };
  }

  return { ok: true, value: tasks, status };
}

/**
 * Creates one task on a pull request.
 *
 * The body of the answer is read — the id is in it, and the id is what makes
 * the task findable later.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param body the text of the task
 * @returns the id of the task that was created, and the reason it was not
 */
export async function createPullRequestTask(
  repository: RepositoryRef,
  prId: number,
  body: string,
): Promise<ApiResult<number | null>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const payload = JSON.stringify({ content: { raw: body } });
  const first = await firstAnswering(spellings, (root) =>
    readJson(
      () =>
        api.asApp().requestBitbucket(route`${root}/pullrequests/${target}/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        }),
      isRecord,
    ),
  );

  if (!first.answer.ok) return first.answer;
  const read = readNumber(readRecord(first.answer.value)?.['id']);
  const id = read !== null && Number.isSafeInteger(read) && read > 0 ? read : null;
  return { ok: true, value: id, status: first.answer.status };
}

/**
 * Sets the state of one task of a pull request.
 *
 * The body of the answer is not read: for a write, the **status** is the
 * fact, and a body that cannot be parsed does not unwrite what the platform
 * already did.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @param taskId the id of the task
 * @param state the state the task is put in
 * @returns whether the task was written, and the reason it was not
 */
export async function setPullRequestTaskState(
  repository: RepositoryRef,
  prId: number,
  taskId: number,
  state: 'RESOLVED' | 'UNRESOLVED',
): Promise<ApiResult<null>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null || !Number.isSafeInteger(taskId) || taskId <= 0) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const payload = JSON.stringify({ state });
  const first = await firstAnswering(spellings, (root) =>
    writeBitbucket(() =>
      api.asApp().requestBitbucket(route`${root}/pullrequests/${target}/tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      }),
    ),
  );
  return first.answer;
}

/**
 * Reads one task of a pull request.
 *
 * A task whose id cannot be read is a task that cannot be resolved, and a
 * task whose text cannot be read is a task that cannot be recognised: both
 * are left out of the list.
 *
 * @param entry the entry of the answer
 * @returns the task, or `null` when the entry cannot be read
 */
function readTaskEntry(entry: unknown): PullRequestTask | null {
  const record = readRecord(entry);
  if (record === null) return null;
  const id = readNumber(record['id']);
  if (id === null || !Number.isSafeInteger(id) || id <= 0) return null;
  const body = readString(readRecord(record['content'])?.['raw']);
  if (body === null) return null;
  const state = readString(record['state']) === 'RESOLVED' ? 'RESOLVED' : 'UNRESOLVED';
  return { id, state, body };
}

/**
 * Makes a write and reads nothing but its status.
 *
 * A write that failed is a value with a code, like every other call of this
 * module — and a write that answered 404 is retried under the next spelling
 * of the repository, because nothing was written under a path the platform
 * does not know.
 *
 * @param call the write to make
 * @returns whether the write happened, and the reason it did not
 */
async function writeBitbucket(call: () => Promise<APIResponse>): Promise<ApiResult<null>> {
  let response: APIResponse;
  try {
    response = await call();
  } catch {
    // The call never arrived. The platform said nothing, so there is no
    // status to report.
    return { ok: false, failure: { code: 'unreachable', status: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: failureOfStatus(response.status) };
  }

  return { ok: true, value: null, status: response.status };
}

/**
 * What the platform says about the people of a pull request.
 *
 * The facts of a merged pull request are read apart from the facts the
 * checks need: a merge is the one moment the ownership of the work is
 * written down, and the checks never look at it.
 */
export interface PullRequestOwnership {
  /** The account that wrote the pull request, when the platform says it. */
  authorId: string | null;
  /** The account that approved the pull request, when there was one. */
  reviewerId: string | null;
  /** The pull request's title — the one line about what it was for. */
  title: string;
  /** The pull request's description, as the platform spells it. */
  description: string;
  /**
   * When the platform last changed the pull request, as it spells it.
   *
   * The platform has no "merged at" of its own: the last change of a merged
   * pull request is the merge, so this is the moment the merge happened as
   * far as the platform is concerned. `null` when the platform says nothing.
   */
  updatedOn: string | null;
}

/**
 * Reads the people of one pull request.
 *
 * The read is the same endpoint the summary is read from, and it is a read
 * of its own because the facts it answers are the facts of a **merge**: the
 * account that wrote the pull request, the account that approved it, and the
 * one line about what it was for. The checks do not need them, so the shape
 * of the summary is left as it is.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns who wrote and approved the pull request, or the reason there is
 *   no answer
 */
export async function readPullRequestOwnership(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestOwnership>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(spellings, (root) =>
    readJson(
      () => api.asApp().requestBitbucket(route`${root}/pullrequests/${target}`),
      isRecord,
    ),
  );
  if (!first.answer.ok) return first.answer;

  return readOwnership(first.answer.value, first.answer.status);
}

/**
 * The author of one pull request, as the platform and Jira name them.
 */
export interface PullRequestAuthor {
  /**
   * The Atlassian account id of the author, when the platform carries one.
   *
   * The account id is how Jira names a person, and the pull request platform
   * carries it beside the uuid of the author. It is not always there: an
   * author of an account that was never linked to an Atlassian account has
   * no account id, and the caller is told so rather than given an empty
   * one.
   */
  accountId: string | null;
  /** The name the platform shows, when it shows one. */
  displayName: string | null;
}

/**
 * Reads the author of one pull request.
 *
 * The read is the same endpoint the ownership is read from, and it is a read
 * of its own because it answers a different question: **who the author is in
 * Jira**. The cached ownership row holds the uuid of the author, and Jira
 * does not know a person by a uuid.
 *
 * The read is made at the moment the panel is shown, and not from the cache:
 * the row that the app remembers is written once, when the pull request
 * lands, and the shape of that row is a contract other modules rely on.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the author of the pull request, or the reason there is no answer
 */
export async function readPullRequestAuthor(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<PullRequestAuthor>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(spellings, (root) =>
    readJson(
      () => api.asApp().requestBitbucket(route`${root}/pullrequests/${target}`),
      isRecord,
    ),
  );
  if (!first.answer.ok) return first.answer;

  return readAuthor(first.answer.value, first.answer.status);
}

/**
 * Reads the author out of the body of a pull request.
 *
 * @param body the body of the answer
 * @param status the status the platform answered with
 * @returns the author, or the reason there is none
 */
function readAuthor(body: unknown, status: number): ApiResult<PullRequestAuthor> {
  const record = readRecord(body);
  const author = readRecord(record?.['author']);
  if (author === null) {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  return {
    ok: true,
    value: {
      accountId: readString(author['account_id']),
      displayName: readString(author['display_name']),
    },
    status,
  };
}

/**
 * Reads the diff of one pull request.
 *
 * The body is a raw git diff, not JSON: the platform answers this endpoint
 * with `text/plain`, and the filter in `src/core/filterCleanDiff.ts` reads
 * that format.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the diff as text, or the reason there is none
 */
export async function readPullRequestDiff(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<string>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(spellings, (root) =>
    readText(() => api.asApp().requestBitbucket(route`${root}/pullrequests/${target}/diff`)),
  );
  if (!first.answer.ok) return first.answer;

  // A body that is not a diff is not a diff. The platform answers this
  // endpoint with a raw diff, and a body without a file in it is a body
  // this client cannot read: it is read as a failure and not as an empty
  // diff.
  const diff = first.answer.value;
  if (diff.length > 0 && !diff.includes('diff --git')) {
    return { ok: false, failure: { code: 'unreadable', status: first.answer.status } };
  }

  return first.answer;
}

/**
 * Reads the diffstat of one pull request.
 *
 * The diffstat is what the risk ranking reads: how much of each file
 * changed. The endpoint answers with a page of entries, and every page is
 * read — a diffstat that stops at the first page would rank a large pull
 * request as a small one.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the files of the diffstat, or the reason there is none
 */
export async function readPullRequestDiffstat(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<DiffstatListing>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const files: DiffstatFile[] = [];
  let complete = true;
  let status = 200;
  let settled: RepositorySpelling | undefined;

  for (let number = 1; number <= MAX_PAGES; number += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api.asApp().requestBitbucket(
            route`${candidate}/pullrequests/${target}/diffstat?${pageOf(number)}`,
          ),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (settled === undefined) {
      const first = await firstAnswering(spellings, read);
      settled = first.spelling;
      answer = first.answer;
    } else {
      answer = await read(settled.route);
    }
    if (!answer.ok) {
      // A page that could not be read fails the diffstat: it is not a list
      // anybody may draw a conclusion from.
      return { ok: false, failure: answer.failure };
    }
    status = answer.status;

    const envelope = readRecord(answer.value);
    const entries = readArray(envelope?.['values']) ?? [];
    for (const entry of entries) {
      const file = readDiffstatEntry(entry);
      if (file === null) {
        // An entry this client cannot read is a file whose churn is
        // unknown: the list is a part of one.
        complete = false;
        continue;
      }
      files.push(file);
    }

    const page = readPage(envelope, entries.length);
    if (page.full && !page.next) complete = false;
    if (!page.next) return { ok: true, value: { files, complete }, status };
  }

  // The last page that was read still had a page after it: the list was cut
  // off, and the caller has to know that.
  return { ok: true, value: { files, complete: false }, status };
}

/**
 * Reads the commits of one pull request.
 *
 * The titles of the commits are what the mixed-intent heuristic reads: a
 * title that carries two conventional-commit prefixes is a title that says
 * the pull request is two things at once.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the commits, or the reason there is none
 */
export async function readPullRequestCommits(
  repository: RepositoryRef,
  prId: number,
): Promise<ApiResult<CommitListing>> {
  const spellings = repositorySpellings(repository);
  const target = pullRequestId(prId);
  if (spellings.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const commits: CommitSummary[] = [];
  let complete = true;
  let status = 200;
  let settled: RepositorySpelling | undefined;
  // The commits of a pull request are addressed by a cursor: the first page
  // is asked for without one, and every page after it carries the cursor the
  // answer of the last one named.
  let cursor: string | null = null;

  for (let round = 1; round <= MAX_PAGES; round += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api.asApp().requestBitbucket(
            route`${candidate}/pullrequests/${target}/commits?${cursorPageOf(cursor)}`,
          ),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (settled === undefined) {
      const first = await firstAnswering(spellings, read);
      settled = first.spelling;
      answer = first.answer;
    } else {
      answer = await read(settled.route);
    }
    if (!answer.ok) return { ok: false, failure: answer.failure };
    status = answer.status;

    const envelope = readRecord(answer.value);
    const entries = readArray(envelope?.['values']) ?? [];
    for (const entry of entries) {
      const commit = readCommitEntry(entry);
      if (commit === null) {
        complete = false;
        continue;
      }
      commits.push(commit);
    }

    const page = readPage(envelope, entries.length);
    if (page.full && !page.next) complete = false;
    if (!page.next) return { ok: true, value: { commits, complete }, status };

    const next = nextCursor(envelope);
    if (next === null || next === cursor) {
      // The answer names a next page and does not say how to ask for it: the
      // commits are a part of the list, and the listing says so.
      complete = false;
      return { ok: true, value: { commits, complete }, status };
    }
    cursor = next;
  }

  return { ok: true, value: { commits, complete: false }, status };
}

/**
 * Lists the files of the repository at a commit.
 *
 * The platform has no "every file of the repository" endpoint: the source
 * endpoint lists one directory at a time. The tree is therefore walked, a
 * round at a time, and the rounds are bounded — a repository bigger than the
 * bounds is reported as **incomplete**, because a part of the tree is not
 * the tree, and the test-evidence check must not conclude that a test does
 * not exist because the walk stopped before it.
 *
 * @param repository the repository to list
 * @param ref the commit the listing is made at
 * @returns the paths that were found, and whether the listing saw all of them
 */
export async function listRepositoryPaths(
  repository: RepositoryRef,
  ref: string,
): Promise<ApiResult<RepositoryListing>> {
  const spellings: RepositorySpellings = {
    spellings: repositorySpellings(repository),
    settled: undefined,
    shape: undefined,
  };
  const commit = readString(ref);
  const segment = commit === null ? null : safeSegment(commit);
  if (spellings.spellings.length === 0 || segment === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const paths: string[] = [];
  const unreadDirectories: string[] = [];
  let frontier: string[][] = [[]];
  let complete = true;
  let status: number | null = null;
  const budget: CallBudget = { used: 0 };
  // The directories that a listing named by implication: a listing holds
  // the direct contents of the directory that was read, so an entry that is
  // deeper than a direct child names a directory in between that the listing
  // did not enumerate.
  const implied: ImpliedDirectories = { names: [] };
  // The directories the walk has been to: a directory that is named twice —
  // once by its name and once by a path from the root — is read once, and
  // its files are listed once.
  const visited = new Set<string>(['']);

  for (let round = 0; round < MAX_TREE_ROUNDS && frontier.length > 0; round += 1) {
    const listed = await Promise.all(
      frontier.map((directory) =>
        readDirectory(spellings, segment, directory, budget, implied),
      ),
    );

    const next: string[][] = [];
    for (const entry of listed) {
      if (entry.failure !== null) {
        // A directory that could not be read fails the listing: it is not a
        // listing nobody may draw a conclusion from.
        return { ok: false, failure: entry.failure };
      }
      if (!entry.complete) complete = false;
      if (entry.status !== null) status = entry.status;
      for (const file of entry.files) paths.push(file);
      for (const directory of entry.directories) {
        const path = directory.join('/');
        if (visited.has(path)) {
          // The platform named this directory twice: it is read once, and the
          // listing says that it is a part of the tree — the two namings may
          // name two different directories, and only one of them was read.
          // The naming that was not read is named as well: a directory the
          // walk never reached is a directory the walk never reached.
          complete = false;
          nameUnread(unreadDirectories, labelOf(directory));
          continue;
        }
        visited.add(path);
        next.push(directory);
      }
      for (const directory of entry.unread) nameUnread(unreadDirectories, directory);
    }

    if (next.length > MAX_DIRECTORIES) {
      // More directories than one round may read: the tree is bigger than
      // the bounds, and the listing is a part of the tree. None of them was
      // read, and all of them are named.
      complete = false;
      for (const directory of next) nameUnread(unreadDirectories, labelOf(directory));
      frontier = [];
      break;
    }
    frontier = next;
  }

  if (frontier.length > 0) {
    // The walk ran out of rounds: the directories of this round were never
    // read, and they are named.
    complete = false;
    for (const directory of frontier) nameUnread(unreadDirectories, labelOf(directory));
  }

  for (const name of implied.names) {
    // A directory that a listing named by implication and that the walk
    // never read was never enumerated: the tree is a part of the tree, and
    // the directory is named. A directory the walk did read is not a
    // directory that was left out, and nothing is said of it.
    if (visited.has(name)) continue;
    complete = false;
    nameUnread(unreadDirectories, name);
  }

  if (status === null) {
    // Nothing was ever read: there is no listing to answer with.
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }
  return { ok: true, value: { paths, complete, unreadDirectories }, status };
}

/**
 * The name of a directory of the tree, as it is carried in the answer.
 *
 * The root of the repository is written as `.`: it is the only directory that
 * has no name of its own.
 *
 * @param segments the segments of the directory
 * @returns the name of the directory
 */
function labelOf(segments: readonly string[]): string {
  return segments.length === 0 ? '.' : segments.join('/');
}

/**
 * Names a directory that was not read.
 *
 * A directory is named once: the same name twice says nothing new, and the
 * list of the directories the walk never reached is a list of names.
 *
 * @param names the names of the directories that were not read
 * @param name the name of the directory that was not read
 */
function nameUnread(names: string[], name: string): void {
  if (names.includes(name)) return;
  names.push(name);
}

/**
 * What an entry of a listing carries, named by the keys it carries.
 *
 * An entry the reader could not read is named by what it carries: the keys
 * say the shape of the entry, and the shape is what a reader of the log needs
 * to tell what the platform wrote.
 *
 * @param record the entry of the listing
 * @returns the keys the entry carries, in the order the platform wrote them
 */
function keysOf(record: Record<string, unknown> | null): string {
  if (record === null) return ' (it carries nothing)';
  const keys = Object.keys(record);
  return keys.length === 0 ? ' (it carries nothing)' : ` (it carries: ${keys.join(', ')})`;
}

/**
 * The segments of a path that the platform spelled from the root.
 *
 * A path is read only when every one of its parts can go into a path on its
 * own: a part that walks up the path, or that is empty, is a path this
 * client does not walk.
 *
 * @param name the path, as the platform spelled it
 * @returns the segments of the path, or `null` when it cannot be walked
 */
function pathParts(name: string): string[] | null {
  const parts = name.split('/');
  const segments: string[] = [];
  for (const part of parts) {
    if (!isPathName(part)) return null;
    segments.push(part);
  }
  return segments;
}

/**
 * Whether a path of the repository lies in a directory of it.
 *
 * @param segments the segments of the path, from the root
 * @param directory the segments of the directory that was read
 * @returns whether the path is in the directory
 */
function liesIn(segments: readonly string[], directory: readonly string[]): boolean {
  if (segments.length <= directory.length) return false;
  return directory.every((part, index) => segments[index] === part);
}

/** What one directory of the repository holds. */
interface DirectoryOutcome {
  /** The paths of the files in the directory, from the root of the repository. */
  files: string[];
  /** The directories in it, as the segments of their paths. */
  directories: string[][];
  /**
   * The directories and the entries of this round that were not read.
   *
   * A directory that was never reached, a directory whose calls were spent,
   * a directory whose name could not go into a path, a directory whose pages
   * ran out, an entry whose type could not be read and a path that names a
   * directory outside the one that was read are six different things, and all
   * six are named.
   *
   * A directory that the listing named **by implication** is not one of
   * them: the listing does not know whether the walk read it, and the walk
   * is the one that answers.
   */
  unread: string[];
  /** Whether every page of the directory was read. */
  complete: boolean;
  /** The status of the last answer that was read, when there was one. */
  status: number | null;
  /**
   * The reason the directory could not be read, when it could not be read.
   *
   * `null` is not the same as a directory that was read whole: the calls of
   * the listing may have been spent, and a path that could not be written
   * leaves the directory a part of one.
   */
  failure: ApiFailure | null;
}

/**
 * What one call of the tree answered.
 *
 * The two marks that are not an answer are kept apart on purpose: the calls
 * of the listing may be spent, and a name may not go into a path — neither is
 * a failure of the platform, and neither is an answer either.
 */
type TreeRead =
  /** The platform answered. */
  | { kind: 'answer'; result: ApiResult<unknown> }
  /** The calls of the listing are spent. */
  | { kind: 'spent' }
  /** The path could not be written. */
  | { kind: 'refused' };

/**
 * Reads one directory of the repository.
 *
 * The directory is read page by page: a folder with more than a page of
 * entries in it is a folder whose rest was never listed, and a listing that
 * stopped at the first page would say the tree was whole.
 *
 * @param spellings the spellings of the repository's path, and the one that answered
 * @param ref the commit the listing is made at
 * @param segments the segments of the directory, empty for the root
 * @param budget the calls the listing may still make
 * @param implied the directories the listings name by implication
 * @returns what the directory holds, and the reason there is none
 */
async function readDirectory(
  spellings: RepositorySpellings,
  ref: string,
  segments: readonly string[],
  budget: CallBudget,
  implied: ImpliedDirectories,
): Promise<DirectoryOutcome> {
  const files: string[] = [];
  const directories: string[][] = [];
  const unread: string[] = [];
  let complete = true;
  let status: number | null = null;
  // The listing of a directory is addressed by a cursor: the first page is
  // asked for without one, and every page after it carries the cursor the
  // answer of the last one named.
  let cursor: string | null = null;
  // How many entries the listing has held so far, over all of its pages: an
  // entry that is named by where it stands is pointed at.
  let seen = 0;

  for (let round = 1; round <= MAX_PAGES; round += 1) {
    const read = async (candidate: Route): Promise<TreeRead> => {
      if (budget.used >= MAX_TREE_CALLS) return { kind: 'spent' };

      let paths: { shape: DirectoryShape; path: Route }[];
      try {
        paths = directoryPaths(route`${candidate}/src/${ref}`, segments, spellings.shape);
      } catch {
        // A name that cannot be written into a path is a directory this
        // client does not read: the tree is not whole.
        return { kind: 'refused' };
      }

      let answer: TreeRead = { kind: 'spent' };
      for (const candidatePath of paths) {
        if (budget.used >= MAX_TREE_CALLS) return { kind: 'spent' };

        // The call is counted before the answer is waited for, so that
        // directories that are read at the same time cannot spend more than
        // the listing may spend.
        budget.used += 1;

        const result = await readJson(
          () => api.asApp().requestBitbucket(route`${candidatePath.path}?${cursorPageOf(cursor)}`),
          isPagedList,
        );
        answer = { kind: 'answer', result };
        if (result.ok) {
          // The shape that answered is the shape the next calls are asked in:
          // a listing that asked every directory in both of its shapes would
          // spend half of its calls on answers it already knows.
          spellings.shape = candidatePath.shape;
          return answer;
        }
        // The path is not there in this shape. The other shape is asked
        // before the directory is given up, because the platform answers a
        // directory of a repository at a path that ends in a slash — and it
        // answers `404` to the same path without one.
        if (result.failure.code !== 'not_found') return answer;
      }
      return answer;
    };

    let outcome: TreeRead;
    if (spellings.settled === undefined) {
      const first = await firstAnsweringTree(spellings.spellings, read);
      spellings.settled = first.spelling;
      outcome = first.outcome;
    } else {
      outcome = await read(spellings.settled.route);
    }

    if (outcome.kind === 'spent' || outcome.kind === 'refused') {
      // The calls are spent, or the path could not be written: the directory
      // is a part of one, and the listing says that it is.
      unread.push(labelOf(segments));
      return { files, directories, unread, complete: false, status, failure: null };
    }
    if (!outcome.result.ok) {
      // The platform answered and the answer cannot be read: the listing
      // fails like the other lists of this client.
      return {
        files,
        directories,
        unread,
        complete: false,
        status,
        failure: outcome.result.failure,
      };
    }
    status = outcome.result.status;

    const envelope = readRecord(outcome.result.value);
    const entries = readArray(envelope?.['values']) ?? [];
    for (const entry of entries) {
      // Where the entry stands in the listing, so that an entry that is named
      // by what it carries can be pointed at.
      const position = seen + 1;
      seen += 1;
      const record = readRecord(entry);
      const name = readString(record?.['path']);
      if (name === null) {
        // The entry does not say where it is: it is left out, and it is
        // named. An entry without a path is the one thing of a listing that
        // cannot be named by a path, so it is named by where it stands and
        // by what it carries.
        complete = false;
        unread.push(
          `the entry ${position} of the listing of ${labelOf(segments)} that carries no path${keysOf(record)}`,
        );
        continue;
      }
      const type = readString(record?.['type']);
      if (type !== 'commit_file' && type !== 'commit_directory') {
        // The entry does not say what it is. Whether it is a file or a
        // directory is not known, so it is left out and named: a subtree
        // that is not walked is a subtree the caller may not call empty.
        complete = false;
        unread.push(name.includes('/') ? name : [...segments, name].join('/'));
        continue;
      }
      // The platform spells the path of every entry of a listing from the
      // root of the repository — in every listing, and not only in the
      // listing of the root: a listing of `tests` answers `tests/test_project`.
      // The answer of a listing holds the direct contents of the directory
      // that was read, so an entry is a direct child of it when its path is
      // exactly one level below the path of that directory.
      //
      // A **directory** is written into the path of a call, so its name has
      // to go into a path and is checked. A **file** is only named: it is
      // never asked for, so its name is taken as the platform spelled it —
      // a file may be called `C#.md` or `release..notes.md`.
      const parts: string[] | null =
        type === 'commit_directory' ? pathParts(name) : name.split('/');
      if (parts === null) {
        // A directory whose name cannot go into a path is a directory this
        // client does not read; the tree is not whole, and it is named.
        complete = false;
        unread.push(
          name.length === 0
            ? `a directory of the listing of ${labelOf(segments)} whose name is empty`
            : name,
        );
        continue;
      }
      // A path that carries no `/` is a name in the directory that was read;
      // a path that carries one is spelled from the root of the repository.
      const child = name.includes('/') ? parts : [...segments, ...parts];
      if (!liesIn(child, segments)) {
        // The path names a thing that is not in the directory that was read:
        // it is not a child of it, it is not walked, and it is named.
        complete = false;
        unread.push(name);
        continue;
      }
      if (child.length > segments.length + 1) {
        // The platform named something deeper than a direct child: a
        // directory in between was named by implication. The entry itself is
        // kept and walked, and the walk answers at its end whether the
        // directory in between was read — the walk may reach it under
        // another path.
        implied.names.push(child.slice(0, -1).join('/'));
      }
      if (type === 'commit_directory') {
        // The directory is pushed as its path from the root: the walk asks
        // for it under that path.
        directories.push(child);
        continue;
      }
      files.push(child.join('/'));
    }

    const page = readPage(envelope, entries.length);
    if (page.full && !page.next) {
      // The page was full and the platform named no next page: the
      // directory may be a part of one, and it is named.
      complete = false;
      unread.push(labelOf(segments));
    }
    if (!page.next) {
      return { files, directories, unread, complete, status, failure: null };
    }

    const next = nextCursor(envelope);
    if (next === null || next === cursor) {
      // The answer names a next page and does not say how to ask for it: the
      // directory is a part of one, and it is named.
      complete = false;
      unread.push(labelOf(segments));
      return { files, directories, unread, complete, status, failure: null };
    }
    cursor = next;
  }

  // The pages of the directory ran out: the directory is a part of one, and
  // it is named.
  unread.push(labelOf(segments));
  return { files, directories, unread, complete: false, status, failure: null };
}

/**
 * Reads the people of a pull request out of the body of the platform.
 *
 * The account that wrote the pull request is read from the `author` of the
 * pull request, and the account that approved it from the participants that
 * approved it — the person who approved is not always the person who wrote,
 * and a pull request that nobody approved has no reviewer rather than an
 * empty one.
 *
 * A participant that approved and whose account cannot be read is **left
 * out**: the reviewer is then unknown, and an unknown reviewer is not a
 * reason to throw the author away with it.
 *
 * @param body the body of the answer
 * @param status the status the platform answered with
 * @returns the people of the pull request, or the reason the body cannot be
 *   read
 */
function readOwnership(body: unknown, status: number): ApiResult<PullRequestOwnership> {
  const record = readRecord(body);
  const title = readString(record?.['title']);
  if (title === null) {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  const description = record?.['description'];
  if (description !== null && description !== undefined && typeof description !== 'string') {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  const rawUpdatedOn = record?.['updated_on'];
  let updatedOn: string | null = null;
  if (rawUpdatedOn !== undefined && rawUpdatedOn !== null) {
    const read = readString(rawUpdatedOn);
    if (read === null || read.length === 0) {
      return { ok: false, failure: { code: 'unreadable', status } };
    }
    updatedOn = read;
  }

  const rawAuthor = record?.['author'];
  let authorId: string | null = null;
  if (rawAuthor !== undefined && rawAuthor !== null) {
    const account = readString(readRecord(rawAuthor)?.['uuid']);
    if (account === null) {
      return { ok: false, failure: { code: 'unreadable', status } };
    }
    authorId = account;
  }

  const reviewerId = reviewerOf(record?.['participants'], authorId);

  return {
    ok: true,
    value: {
      authorId,
      reviewerId,
      title,
      description: typeof description === 'string' ? description : '',
      updatedOn,
    },
    status,
  };
}

/**
 * The account that approved a pull request.
 *
 * @param rawParticipants the participants of the pull request, as the platform
 *   spells them
 * @param authorId the account that wrote the pull request, when it is known
 * @returns the account that approved it, or `null` when nobody did
 */
function reviewerOf(rawParticipants: unknown, authorId: string | null): string | null {
  const participants = readArray(rawParticipants);
  if (participants === null) return null;
  for (const participant of participants) {
    const record = readRecord(participant);
    if (record === null) continue;
    if (record['approved'] !== true) continue;
    const account = readString(readRecord(record['user'])?.['uuid']);
    if (account === null) continue;
    // The person who wrote the pull request is not the reviewer of it, even
    // when the platform lists them among the participants that approved.
    if (authorId !== null && account === authorId) continue;
    return account;
  }
  return null;
}

/**
 * Reads what the platform says about a pull request.
 *
 * A pull request without a description is a pull request with no
 * description, not a pull request that cannot be read: the platform spells
 * it as `null`, and a whole check must not go unknown over an empty field.
 *
 * A description in any other shape — one the platform carried, or did not
 * carry at all — is a description this client could not read, and a pull
 * request that cannot be read is refused: the title, the branches and the
 * commit are refused the same way, and a caller that is handed an empty
 * description would read a pull request without one where the truth is that
 * it could not be read.
 *
 * A pull request without a **branch** or without its **head commit** is a
 * pull request this client cannot read: the branches and the commit are
 * what the checks are made against, and a pull request that answers with
 * nothing for them is not a pull request with an empty branch.
 *
 * @param body the body of the answer
 * @param status the status the platform answered with
 * @returns the summary, or the reason the body cannot be read
 */
function readSummary(body: unknown, status: number): ApiResult<PullRequestSummary> {
  const record = readRecord(body);
  const id = readNumber(record?.['id']);
  const title = readString(record?.['title']);
  if (id === null || title === null) {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  const source = readRecord(record?.['source']);
  const destination = readRecord(record?.['destination']);
  const sourceBranch = readString(readRecord(source?.['branch'])?.['name']);
  const destinationBranch = readString(readRecord(destination?.['branch'])?.['name']);
  const headCommit = readString(readRecord(source?.['commit'])?.['hash']);
  if (sourceBranch === null || destinationBranch === null || headCommit === null) {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  // The description is a text, or it is null: the platform spells a pull
  // request without one as null, and that is known. Anything else is a
  // description this client could not read.
  const description = record?.['description'];
  if (description !== null && typeof description !== 'string') {
    return { ok: false, failure: { code: 'unreadable', status } };
  }
  // The moment the pull request was created is what cuts the comments of the
  // ticket at the moment the work started. A platform that says nothing about
  // it is known: there is no moment to cut at, and every comment is kept. A
  // platform that says something this client cannot read — a number, an
  // object, an empty text — has said something this client cannot use, and a
  // cut that cannot be made is not a cut: the whole thread would answer for
  // work that had not started yet. The read is refused, the way a
  // description in another shape is refused.
  const rawCreatedOn = record?.['created_on'];
  let createdOn: string | null = null;
  if (rawCreatedOn !== undefined && rawCreatedOn !== null) {
    const read = readString(rawCreatedOn);
    if (read === null || read.length === 0) {
      return { ok: false, failure: { code: 'unreadable', status } };
    }
    createdOn = read;
  }

  return {
    ok: true,
    value: {
      id,
      title,
      description: description ?? '',
      sourceBranch,
      destinationBranch,
      headCommit,
      createdOn,
    },
    status,
  };
}

/**
 * Reads one entry of the diffstat.
 *
 * The path of a file that was removed is its **old** path: a removed file has
 * no new one, and the platform answers with an empty new path for it.
 *
 * An entry without a path, or without the number of lines it changed, is an
 * entry this client cannot read: the file is left out and the caller is told
 * that the list is a part of one.
 *
 * @param entry the entry of the answer
 * @returns the file, or `null` when the entry cannot be read
 */
function readDiffstatEntry(entry: unknown): DiffstatFile | null {
  const record = readRecord(entry);
  if (record === null) return null;

  const oldPath = readString(readRecord(record['old'])?.['path']);
  const newPath = readString(readRecord(record['new'])?.['path']);
  const path = newPath !== null && newPath.length > 0 ? newPath : oldPath;
  if (path === null || path.length === 0) return null;

  const linesAdded = readNumber(record['lines_added']);
  const linesRemoved = readNumber(record['lines_removed']);
  if (linesAdded === null || linesRemoved === null) return null;

  return {
    path,
    status: toChangedFileStatus(readString(record['status']) ?? ''),
    linesAdded,
    linesRemoved,
  };
}

/**
 * Reads one commit of the pull request.
 *
 * The message of a commit arrives as an object with a `raw` text; a commit
 * whose message is only a string is read as well, because the platform has
 * spelled it both ways over the years.
 *
 * @param entry the entry of the answer
 * @returns the commit, or `null` when the entry cannot be read
 */
function readCommitEntry(entry: unknown): CommitSummary | null {
  const record = readRecord(entry);
  if (record === null) return null;

  const hash = readString(record['hash']);
  const message = record['message'];
  const raw = readString(readRecord(message)?.['raw']) ?? readString(message);
  if (hash === null || raw === null) return null;

  return { hash, title: firstLine(raw) };
}

/**
 * The first line of a text.
 *
 * @param text the text to read
 * @returns its first line, without the line break
 */
function firstLine(text: string): string {
  const index = text.indexOf('\n');
  return index === -1 ? text : text.slice(0, index);
}

/**
 * What the platform says about the page that was read.
 *
 * The envelope of a Bitbucket list names the length of the page
 * (`pagelen`), the number of the page (`page`) and the address of the next
 * page (`next`). It carries no count of the whole list: the client cannot
 * tell a page the platform cut short from the last page of a list it read
 * whole.
 *
 * A page that is **full** — a page that holds as many entries as the page
 * may hold — and names no next page is therefore a page the platform may
 * have cut short: the list is reported as a part of one.
 */
interface PageAnswer {
  /** Whether the page was full. */
  readonly full: boolean;
  /** Whether the platform names another page. */
  readonly next: boolean;
}

/**
 * Reads what the platform says about the page that was read.
 *
 * The length of the page is the one the platform answers with, not the one
 * that was asked for: the platform may hold a page of its own length, and
 * only its own length says whether the page it sent was full.
 *
 * A platform that names **no** length leaves the question open, and the
 * length that was asked for answers it: a page that holds as many entries as
 * one page may hold is a page the platform may have cut short.
 *
 * @param envelope the page of the answer
 * @param entries how many entries of the page were read
 * @returns whether the page was full, and whether another page follows
 */
function readPage(envelope: Record<string, unknown> | null, entries: number): PageAnswer {
  if (envelope === null) return { full: false, next: false };

  const next = readString(envelope['next']);
  const length = readNumber(envelope['pagelen']);
  const full = length === null || length <= 0 ? entries >= PAGE_SIZE : length === entries;
  return {
    full,
    next: next !== null && next.length > 0,
  };
}

/**
 * Whether a body is a page of a list.
 *
 * A body that is not a page is refused rather than read as an empty page: a
 * diffstat that could not be read is not a diffstat with no files.
 *
 * @param value the body of the answer
 * @returns whether the body carries a list
 */
function isPagedList(value: unknown): boolean {
  return readArray(readRecord(value)?.['values']) !== null;
}

/**
 * The query of one page of a list.
 *
 * @param page the page to ask for
 * @returns the query, ready to be put into a path
 */
function pageOf(page: number): URLSearchParams {
  return new URLSearchParams({ pagelen: String(PAGE_SIZE), page: String(page) });
}

/**
 * The query of one page of a list that is addressed by a **cursor**.
 *
 * The platform's `page` parameter is not a page number: it is the cursor the
 * answer of the previous page carried, and the platform answers `Invalid
 * page` to a number (measured 2026-12-09: `?pagelen=100&page=1` on the
 * commits of a pull request answers `400`, while `?pagelen=100&page=67Fg`
 * — the cursor of the `next` link — answers `200`). The first page of such a
 * list is therefore asked for without a cursor at all.
 *
 * The endpoints that speak in numbers keep `pageOf()`: the diffstat of a pull
 * request answers `200` to `?pagelen=100&page=1` and names the next page as
 * `page=2` (measured the same day).
 *
 * @param cursor the cursor of the page, when the answer of the last one named it
 * @returns the query, ready to be put into a path
 */
function cursorPageOf(cursor: string | null): URLSearchParams {
  const query = new URLSearchParams({ pagelen: String(PAGE_SIZE) });
  if (cursor !== null) query.set('page', cursor);
  return query;
}

/**
 * The cursor of the next page, as the answer of a list carries it.
 *
 * The answer names its next page as a link, and the cursor is the `page` of
 * that link. A link that names no cursor is a link this client cannot follow.
 *
 * @param envelope the body of the answer
 * @returns the cursor, or `null` when the answer names no next page
 */
function nextCursor(envelope: Record<string, unknown> | null): string | null {
  if (envelope === null) return null;
  const next = readString(envelope['next']);
  if (next === null || next.length === 0) return null;
  try {
    const cursor = new URL(next).searchParams.get('page');
    return cursor === null || cursor.length === 0 ? null : cursor;
  } catch {
    // A link that cannot be read is a link this client cannot follow.
    return null;
  }
}

/**
 * The spellings of the path of a repository, in the order they are tried.
 *
 * The platform knows a repository under its slugs and under its uuid, and it
 * spells the uuid with braces. A spelling the platform does not know answers
 * that there is no such thing, so the spellings are tried in turn and the
 * one that answers is the one the read goes on with.
 *
 * A spelling the caller already knows is the only one that is tried: the
 * caller resolved it, and the other spellings are the ones the platform has
 * already refused. A spelling that cannot be written into a path is not a
 * spelling at all, and the spellings the caller knows by name are used
 * instead.
 *
 * @param repository the repository to address
 * @returns the spellings of the repository
 */
function repositorySpellings(repository: RepositoryRef): RepositorySpelling[] {
  const known = readString(repository.root);
  if (known !== null) {
    const spelling = spellingOf(known);
    if (spelling !== null) return [spelling];
  }

  const spellings: RepositorySpelling[] = [];

  const workspace = readString(repository.workspace);
  const slug = readString(repository.slug);
  // The workspace is known under its slug and under its uuid, and it spells
  // the uuid with braces. The platform answers a repository under the
  // workspace and the repository, and never under the repository alone
  // (measured 2026-12-09 against the Bitbucket Cloud API).
  const workspaceSegment = workspace === null ? null : workspaceOf(workspace);
  const safeSlug = slug === null ? null : safeSegment(slug);
  if (workspaceSegment !== null && safeSlug !== null) {
    spellings.push({
      text: `${workspaceSegment.text}/${safeSlug}`,
      route: route`/2.0/repositories/${workspaceSegment.segment}/${safeSlug}`,
    });
  }

  const uuid = uuidOf(repository.uuid);
  if (uuid !== null) {
    // The workspace is known and the slug is not: the platform answers the
    // repository uuid — spelled with the braces it uses — as the second
    // segment of the path.
    if (workspaceSegment !== null) {
      spellings.push({
        text: `${workspaceSegment.text}/{${uuid}}`,
        route: route`/2.0/repositories/${workspaceSegment.segment}/${encodeURIComponent(`{${uuid}}`)}`,
      });
    }
    spellings.push({ text: uuid, route: route`/2.0/repositories/${uuid}` });
    // The braces of the uuid are written into the path encoded: the path
    // holds them, and a path may not hold them raw.
    spellings.push({
      text: `{${uuid}}`,
      route: route`/2.0/repositories/${encodeURIComponent(`{${uuid}}`)}`,
    });
  }

  return spellings;
}

/**
 * The workspace, as the segments of a path.
 *
 * The platform knows a workspace under its slug and under its uuid, and it
 * spells the uuid with braces — the same spelling the repository uuid has.
 * A workspace that is neither is a workspace this client cannot address,
 * and it is refused here rather than in a call that throws.
 *
 * @param workspace the workspace the caller gave
 * @returns the workspace as text and as the segment of a path, or `null`
 */
function workspaceOf(workspace: string): { text: string; segment: string } | null {
  const slug = safeSegment(workspace);
  // A uuid that lost its braces is a workspace and not a slug: the platform
  // answers a path under the slug of a workspace and under the uuid of one
  // under two different paths, and a uuid that is read as a slug is a path
  // of a repository that is not there.
  if (slug !== null && !isUuidShape(slug)) return { text: slug, segment: slug };
  const uuid = uuidOf(workspace);
  if (uuid === null) return null;
  return { text: `{${uuid}}`, segment: encodeURIComponent(`{${uuid}}`) };
}

/**
 * The uuid of a repository, ready to go into a path.
 *
 * The uuid arrives from the event payload, and the payload is not checked
 * anywhere else: a uuid that is not a text is a repository this client
 * cannot address, and it is refused here rather than in a call that throws.
 *
 * @param uuid the uuid the caller gave
 * @returns the uuid without its braces, or `null` when it cannot go into a path
 */
function uuidOf(uuid: unknown): string | null {
  const value = readString(uuid);
  if (value === null) return null;
  return safeSegment(unwrapUuid(value));
}

/**
 * The spelling of a path the caller carries.
 *
 * The spelling is text, and it is written into the path here — where every
 * segment of it is checked. A spelling that cannot be written is not a
 * spelling: the caller falls back to the spellings it knows by name.
 *
 * The uuid the platform spells with braces is checked like any other
 * segment: what is **inside** the braces is a segment of its own, and a
 * segment that walks up the path is refused here — `route` refuses it by
 * throwing, and a throw is not a thing that happens at a boundary.
 *
 * @param text the spelling, as text under `/2.0/repositories`
 * @returns the spelling, or `null` when it cannot go into a path
 */
function spellingOf(text: string): RepositorySpelling | null {
  const segments = text.split('/');
  if (segments.length < 1 || segments.length > 2) return null;

  for (const segment of segments) {
    if (segment.length === 0 || segment.length > 128) return null;
    if (segment.startsWith('{') || segment.endsWith('}')) {
      // The uuid the platform spells with braces.
      if (!segment.startsWith('{') || !segment.endsWith('}')) return null;
      if (safeSegment(segment.slice(1, -1)) === null) return null;
      continue;
    }
    if (safeSegment(segment) === null) return null;
  }

  try {
    const first = segments[0] as string;
    if (segments.length === 1) {
      return { text, route: route`/2.0/repositories/${encodeURIComponent(first)}` };
    }
    const second = segments[1] as string;
    return {
      text,
      route: route`/2.0/repositories/${encodeURIComponent(first)}/${encodeURIComponent(second)}`,
    };
  } catch {
    // A spelling that cannot even be written is not a spelling.
    return null;
  }
}

/**
 * Reads through the spellings of the repository's path.
 *
 * @param spellings the spellings of the repository, in the order they are tried
 * @param read the read to make, with the path to use
 * @returns the spelling that answered, and its answer
 */
async function firstAnswering<T>(
  spellings: readonly RepositorySpelling[],
  read: (root: Route) => Promise<ApiResult<T>>,
): Promise<{ spelling: RepositorySpelling; answer: ApiResult<T> }> {
  const first = spellings[0] as RepositorySpelling;
  let spelling = first;
  let answer = await read(spelling.route);

  for (let index = 1; index < spellings.length; index += 1) {
    if (answer.ok || answer.failure.code !== 'not_found') break;
    spelling = spellings[index] as RepositorySpelling;
    answer = await read(spelling.route);
  }

  return { spelling, answer };
}

/**
 * Reads through the spellings of the repository's path, for the tree.
 *
 * The tree answers the same way the other reads do, but the marks that are
 * not an answer — the calls being spent, a path that could not be written —
 * stop the trying: another spelling would answer the same way.
 *
 * A spelling that is not there is asked in both of its shapes before the
 * next spelling is tried, so a spelling that answers spends one call more
 * than one that does not.
 *
 * @param spellings the spellings of the repository, in the order they are tried
 * @param read the read to make, with the path to use
 * @returns the spelling that was tried last, and what it answered
 */
async function firstAnsweringTree(
  spellings: readonly RepositorySpelling[],
  read: (root: Route) => Promise<TreeRead>,
): Promise<{ spelling: RepositorySpelling; outcome: TreeRead }> {
  const first = spellings[0] as RepositorySpelling;
  let spelling = first;
  let outcome = await read(spelling.route);

  for (let index = 1; index < spellings.length; index += 1) {
    if (outcome.kind !== 'answer') break;
    if (outcome.result.ok || outcome.result.failure.code !== 'not_found') break;
    spelling = spellings[index] as RepositorySpelling;
    outcome = await read(spelling.route);
  }

  return { spelling, outcome };
}

/**
 * The number of a pull request.
 *
 * @param prId the number the caller gave
 * @returns the number, or `null` when it is not one
 */
function pullRequestId(prId: number): number | null {
  if (!Number.isSafeInteger(prId) || prId <= 0) return null;
  return prId;
}

/**
 * A path of several segments.
 *
 * `route` writes one parameter into one fragment of its template, so a path
 * of a known number of segments is a template. The tree of a repository has a
 * number of segments nobody knows in advance, so the template is built here:
 * one fragment per segment, and one parameter per segment.
 *
 * The segments are the names the platform reported, and they are written into
 * the path **encoded** — a folder may be called `my folder`, and the
 * platform has to be asked for it by the name it has.
 *
 * @param prefix the path the segments are put behind
 * @param segments the segments of the path
 * @param trailingSlash whether the path of a directory ends in a slash
 * @returns the path
 */
function routeOfSegments(
  prefix: Route,
  segments: readonly string[],
  trailingSlash = false,
): Route {
  const fragments: string[] = [''];
  for (let index = 0; index < segments.length; index += 1) fragments.push('/');
  fragments.push(trailingSlash ? '/' : '');

  // `route` reads the template as an array of fragments and a list of
  // parameters, so a template built here is the same thing a written one is.
  const template = fragments as unknown as TemplateStringsArray;
  return route(template, prefix, ...segments.map((segment) => encodeURIComponent(segment)));
}

/**
 * The two shapes of the path of a directory.
 *
 * The platform answers a directory of a repository at a path that ends in a
 * slash, and it answers `404` to the same path without one: the answer of
 * the platform of 2026-12-09 asked for the root of the repository as
 * `/src/main/?pagelen=100` and it answered `200` with the files of the
 * repository, while the same path without the slash is not there.
 *
 * The shape that answered is asked first, and the other one is asked when the
 * first is not there — a platform that spells the path the other way is read
 * as well, and the shape that answered is the one the walk goes on with.
 *
 * @param prefix the path the segments are put behind
 * @param segments the segments of the path
 * @param shape the shape that answered, when one has
 * @returns the two shapes of the path, the one that answered first
 */
function directoryPaths(
  prefix: Route,
  segments: readonly string[],
  shape: DirectoryShape | undefined,
): { shape: DirectoryShape; path: Route }[] {
  const withSlash = {
    shape: 'slash' as const,
    path: routeOfSegments(prefix, segments, true),
  };
  const withoutSlash = {
    shape: 'plain' as const,
    path: routeOfSegments(prefix, segments, false),
  };
  return shape === 'plain' ? [withoutSlash, withSlash] : [withSlash, withoutSlash];
}
