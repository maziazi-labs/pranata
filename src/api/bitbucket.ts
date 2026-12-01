/**
 * The Bitbucket side of the boundary.
 *
 * Every read here runs **as the app** (`api.asApp()`), because a trigger has
 * no user to run as: the checks run on the pull request event, and the event
 * is the app's own work.
 *
 * The repository is addressed by its **UUID**. The pull request event carries
 * the repository's UUID and no slug, and the slug form of the path
 * (`/2.0/repositories/{workspace}/{slug}`) is only usable when the caller
 * knows both halves of it — the panel knows them from the page's URL, a
 * trigger does not. The platform spells its uuid in more than one way, and
 * the spellings are tried in turn: a spelling the platform does not know
 * answers that there is no such thing, and the read goes on with the next
 * one.
 *
 * Every path is built with `route`, and every segment that goes into one is
 * checked first: `route` refuses a segment that would change the path by
 * throwing, and a read that throws is a read that never happened.
 *
 * Nothing here throws. A read that fails is a value with a code, and the
 * caller turns it into `unknown` or `skipped` — never into a pass.
 */

import api, { route } from '@forge/api';
import type { Route } from '@forge/api';

import { toChangedFileStatus } from '../core/guards';
import { unwrapUuid } from '../core/uuid';
import type { ChangedFileStatus } from '../core/types';
import {
  isPathName,
  isRecord,
  readArray,
  readJson,
  readNumber,
  readRecord,
  readString,
  readText,
  safeSegment,
} from './http';
import type { ApiFailure, ApiResult } from './http';

/** How many files one page of a list holds. */
const PAGE_SIZE = 100;

/** How many pages of one list are read before the read is called incomplete. */
const MAX_PAGES = 20;

/** How many directories of one level of the repository tree are read. */
const MAX_DIRECTORIES = 16;

/** How many levels of the repository tree are read. */
const MAX_TREE_ROUNDS = 3;

/**
 * How many calls one listing of the tree may make.
 *
 * The tree is read a directory at a time, and every directory is read a page
 * at a time: the bounds of the tree multiply, and a walk that outruns the
 * time of the function is a walk that never answers at all. The listing stops
 * when the calls are spent and says that it is a part of the tree.
 */
const MAX_TREE_CALLS = 40;

/**
 * The repository a read is about.
 *
 * The UUID is the one thing every caller has. The two slugs are used when
 * they are known, and the UUID is the fallback.
 */
export interface RepositoryRef {
  /** The repository's UUID — with or without the braces the platform spells it with. */
  uuid: string;
  /** The workspace slug, when the caller knows it. */
  workspace?: string;
  /** The repository slug, when the caller knows it. */
  slug?: string;
  /**
   * The spelling of the repository's path, when the caller knows it.
   *
   * A caller that reads more than one thing of the same repository resolves
   * the spelling once — `resolveRepository()` — and carries it here, so that
   * the other reads do not ask again for a spelling the platform has already
   * refused.
   */
  root?: Route;
}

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
}

/** How many calls a listing of the tree has spent. */
interface CallBudget {
  /** The calls that were made. */
  used: number;
}

/**
 * The spellings of the path of a repository, and the one that answered.
 *
 * The spelling is resolved **once** for a listing: a site that knows the
 * repository under its uuid alone answers every directory of the tree with a
 * 404 under the other spellings, and a listing that asked again for every
 * directory would spend half of its calls on answers it already knows.
 */
interface RepositorySpellings {
  /** The spellings, in the order they are tried. */
  readonly roots: readonly Route[];
  /** The spelling that answered, once one has. */
  root: Route | undefined;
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
  const roots = repositoryRoots(repository);
  if (roots.length === 0) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const answer = await firstAnswering(roots, (root) =>
    readJson(() => api.asApp().requestBitbucket(route`${root}`), isRecord),
  );
  if (!answer.answer.ok) return answer.answer;

  return {
    ok: true,
    value: { ...repository, root: answer.root },
    status: answer.answer.status,
  };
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
  const roots = repositoryRoots(repository);
  const target = pullRequestId(prId);
  if (roots.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(roots, (root) =>
    readJson(
      () => api.asApp().requestBitbucket(route`${root}/pullrequests/${target}`),
      isRecord,
    ),
  );
  if (!first.answer.ok) return first.answer;

  return readSummary(first.answer.value, first.answer.status);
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
  const roots = repositoryRoots(repository);
  const target = pullRequestId(prId);
  if (roots.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const first = await firstAnswering(roots, (root) =>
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
  const roots = repositoryRoots(repository);
  const target = pullRequestId(prId);
  if (roots.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const files: DiffstatFile[] = [];
  let complete = true;
  let status = 200;
  let root: Route | undefined;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api.asApp().requestBitbucket(
            route`${candidate}/pullrequests/${target}/diffstat?${pageOf(page)}`,
          ),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (root === undefined) {
      const first = await firstAnswering(roots, read);
      root = first.root;
      answer = first.answer;
    } else {
      answer = await read(root);
    }
    if (!answer.ok) {
      // A page that could not be read makes the whole list a part of one,
      // which is a list nobody may draw a conclusion from.
      return { ok: false, failure: answer.failure };
    }
    status = answer.status;

    const envelope = readRecord(answer.value);
    for (const entry of readArray(envelope?.['values']) ?? []) {
      const file = readDiffstatEntry(entry);
      if (file === null) {
        // An entry this client cannot read is a file whose churn is
        // unknown: the list is a part of one.
        complete = false;
        continue;
      }
      files.push(file);
    }

    if (!hasNextPage(envelope)) return { ok: true, value: { files, complete }, status };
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
  const roots = repositoryRoots(repository);
  const target = pullRequestId(prId);
  if (roots.length === 0 || target === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const commits: CommitSummary[] = [];
  let complete = true;
  let status = 200;
  let root: Route | undefined;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = (candidate: Route): Promise<ApiResult<unknown>> =>
      readJson(
        () =>
          api.asApp().requestBitbucket(
            route`${candidate}/pullrequests/${target}/commits?${pageOf(page)}`,
          ),
        isPagedList,
      );

    let answer: ApiResult<unknown>;
    if (root === undefined) {
      const first = await firstAnswering(roots, read);
      root = first.root;
      answer = first.answer;
    } else {
      answer = await read(root);
    }
    if (!answer.ok) return { ok: false, failure: answer.failure };
    status = answer.status;

    const envelope = readRecord(answer.value);
    for (const entry of readArray(envelope?.['values']) ?? []) {
      const commit = readCommitEntry(entry);
      if (commit === null) {
        complete = false;
        continue;
      }
      commits.push(commit);
    }

    if (!hasNextPage(envelope)) return { ok: true, value: { commits, complete }, status };
  }

  return { ok: true, value: { commits, complete: false }, status };
}

/**
 * Lists the files of the repository at a commit.
 *
 * The platform has no "every file of the repository" endpoint: the source
 * endpoint lists one directory at a time. The tree is therefore walked, one
 * level per round, and the rounds are bounded — a repository bigger than the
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
  const spellings: RepositorySpellings = { roots: repositoryRoots(repository), root: undefined };
  const segment = safeSegment(ref);
  if (spellings.roots.length === 0 || segment === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const paths: string[] = [];
  let level: string[][] = [[]];
  let complete = true;
  let status: number | null = null;
  const budget: CallBudget = { used: 0 };

  for (let round = 0; round < MAX_TREE_ROUNDS && level.length > 0; round += 1) {
    const listed = await Promise.all(
      level.map((directory) => readDirectory(spellings, segment, directory, budget)),
    );

    const next: string[][] = [];
    for (const entry of listed) {
      if (entry.failure !== null) {
        // A directory that could not be read makes the whole listing a part of
        // one, which is a listing nobody may draw a conclusion from.
        return { ok: false, failure: entry.failure };
      }
      if (!entry.complete) complete = false;
      if (entry.status !== null) status = entry.status;
      for (const file of entry.files) paths.push(file);
      for (const directory of entry.directories) next.push(directory);
    }

    if (next.length > MAX_DIRECTORIES) {
      // More directories than one round may read: the tree is bigger than
      // the bounds, and the listing is a part of the tree.
      complete = false;
      level = [];
      break;
    }
    level = next;
  }

  if (level.length > 0) complete = false;

  if (status === null) {
    // Nothing was ever read: there is no listing to answer with.
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }
  return { ok: true, value: { paths, complete }, status };
}

/** What one directory of the repository holds. */
interface DirectoryOutcome {
  /** The paths of the files in the directory, from the root of the repository. */
  files: string[];
  /** The directories in it, as the segments of their paths. */
  directories: string[][];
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
 * @returns what the directory holds, and the reason there is none
 */
async function readDirectory(
  spellings: RepositorySpellings,
  ref: string,
  segments: readonly string[],
  budget: CallBudget,
): Promise<DirectoryOutcome> {
  const files: string[] = [];
  const directories: string[][] = [];
  let complete = true;
  let status: number | null = null;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = async (candidate: Route): Promise<TreeRead> => {
      if (budget.used >= MAX_TREE_CALLS) return { kind: 'spent' };

      let path: Route;
      try {
        path = routeOfSegments(route`${candidate}/src/${ref}`, segments);
      } catch {
        // A name that cannot be written into a path is a directory this
        // client does not read: the tree is not whole.
        return { kind: 'refused' };
      }

      // The call is counted before the answer is waited for, so that
      // directories that are read at the same time cannot spend more than
      // the listing may spend.
      budget.used += 1;

      const result = await readJson(
        () => api.asApp().requestBitbucket(route`${path}?${pageOf(page)}`),
        isPagedList,
      );
      return { kind: 'answer', result };
    };

    let outcome: TreeRead;
    if (spellings.root === undefined) {
      const first = await firstAnsweringTree(spellings.roots, read);
      spellings.root = first.root;
      outcome = first.outcome;
    } else {
      outcome = await read(spellings.root);
    }

    if (outcome.kind === 'spent' || outcome.kind === 'refused') {
      // The calls are spent, or the path could not be written: the directory
      // is a part of one, and the listing says that it is.
      return { files, directories, complete: false, status, failure: null };
    }
    if (!outcome.result.ok) {
      // The platform answered and the answer cannot be read: the listing
      // fails like the other lists of this client.
      return {
        files,
        directories,
        complete: false,
        status,
        failure: outcome.result.failure,
      };
    }
    status = outcome.result.status;

    const envelope = readRecord(outcome.result.value);
    for (const entry of readArray(envelope?.['values']) ?? []) {
      const record = readRecord(entry);
      const name = readString(record?.['path']);
      if (name === null) {
        complete = false;
        continue;
      }
      const type = readString(record?.['type']);
      if (type === 'commit_directory') {
        // A name that cannot go into a path is a directory this client does
        // not read; the tree is not whole, and the caller has to know that.
        if (!isPathName(name)) {
          complete = false;
          continue;
        }
        directories.push([...segments, name]);
      } else if (name.includes('/')) {
        // The platform named a path from the root where a name in this
        // directory was expected. The path is taken as it is given, and the
        // listing says that it is a part of the tree.
        complete = false;
        files.push(name);
      } else {
        files.push([...segments, name].join('/'));
      }
    }

    if (!hasNextPage(envelope)) {
      return { files, directories, complete, status, failure: null };
    }
  }

  return { files, directories, complete: false, status, failure: null };
}

/**
 * Reads what the platform says about a pull request.
 *
 * A pull request without a description is a pull request with no
 * description, not a pull request that cannot be read: the platform spells
 * it as `null`, and a whole check must not go unknown over an empty field.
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

  return {
    ok: true,
    value: {
      id,
      title,
      description: readString(record?.['description']) ?? '',
      sourceBranch: readString(readRecord(source?.['branch'])?.['name']) ?? '',
      destinationBranch: readString(readRecord(destination?.['branch'])?.['name']) ?? '',
      headCommit: readString(readRecord(source?.['commit'])?.['hash']) ?? '',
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
 * Whether the page that was read is the last one.
 *
 * @param envelope the page of the answer
 * @returns whether another page follows
 */
function hasNextPage(envelope: Record<string, unknown> | null): boolean {
  if (envelope === null) return false;
  const next = readString(envelope['next']);
  return next !== null && next.length > 0;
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
 * The spellings of the path of a repository, in the order they are tried.
 *
 * The platform knows a repository under its slugs and under its uuid, and it
 * spells the uuid with braces. A spelling the platform does not know answers
 * that there is no such thing, so the spellings are tried in turn and the
 * one that answers is the one the read goes on with.
 *
 * @param repository the repository to address
 * @returns the paths of the repository
 */
function repositoryRoots(repository: RepositoryRef): Route[] {
  // A spelling the caller already knows is the only one that is tried.
  if (repository.root !== undefined) return [repository.root];

  const roots: Route[] = [];

  const workspace = repository.workspace === undefined ? null : safeSegment(repository.workspace);
  const slug = repository.slug === undefined ? null : safeSegment(repository.slug);
  if (workspace !== null && slug !== null) {
    roots.push(route`/2.0/repositories/${workspace}/${slug}`);
  }

  const uuid = safeSegment(unwrapUuid(repository.uuid));
  if (uuid !== null) {
    roots.push(route`/2.0/repositories/${uuid}`);
    // The braces of the uuid are written into the path encoded: the path
    // holds them, and a path may not hold them raw.
    roots.push(route`/2.0/repositories/${encodeURIComponent(`{${uuid}}`)}`);
  }

  return roots;
}

/**
 * Reads through the spellings of the repository's path.
 *
 * @param roots the paths of the repository, in the order they are tried
 * @param read the read to make, with the path to use
 * @returns the root that answered, and its answer
 */
async function firstAnswering<T>(
  roots: readonly Route[],
  read: (root: Route) => Promise<ApiResult<T>>,
): Promise<{ root: Route; answer: ApiResult<T> }> {
  const first = roots[0] as Route;
  let root = first;
  let answer = await read(root);

  for (let index = 1; index < roots.length; index += 1) {
    if (answer.ok || answer.failure.code !== 'not_found') break;
    root = roots[index] as Route;
    answer = await read(root);
  }

  return { root, answer };
}

/**
 * Reads through the spellings of the repository's path, for the tree.
 *
 * The tree answers the same way the other reads do, but the marks that are
 * not an answer — the calls being spent, a path that could not be written —
 * stop the trying: another spelling would answer the same way.
 *
 * @param roots the paths of the repository, in the order they are tried
 * @param read the read to make, with the path to use
 * @returns the root that was tried last, and what it answered
 */
async function firstAnsweringTree(
  roots: readonly Route[],
  read: (root: Route) => Promise<TreeRead>,
): Promise<{ root: Route; outcome: TreeRead }> {
  const first = roots[0] as Route;
  let root = first;
  let outcome = await read(root);

  for (let index = 1; index < roots.length; index += 1) {
    if (outcome.kind !== 'answer') break;
    if (outcome.result.ok || outcome.result.failure.code !== 'not_found') break;
    root = roots[index] as Route;
    outcome = await read(root);
  }

  return { root, outcome };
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
 * @returns the path
 */
function routeOfSegments(prefix: Route, segments: readonly string[]): Route {
  const fragments: string[] = [''];
  for (let index = 0; index < segments.length; index += 1) fragments.push('/');
  fragments.push('');

  // `route` reads the template as an array of fragments and a list of
  // parameters, so a template built here is the same thing a written one is.
  const template = fragments as unknown as TemplateStringsArray;
  return route(template, prefix, ...segments.map((segment) => encodeURIComponent(segment)));
}
