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
 * trigger does not. When the caller does know them, they are used, because
 * that form is the one the Day-0 recon measured.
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
import type { ApiResult } from './http';

/** How many files one page of a list holds. */
const PAGE_SIZE = 100;

/** How many pages of one list are read before the read is called incomplete. */
const MAX_PAGES = 20;

/** How many directories of one level of the repository tree are read. */
const MAX_DIRECTORIES = 16;

/** How many levels of the repository tree are read. */
const MAX_TREE_ROUNDS = 3;

/**
 * The repository a read is about.
 *
 * The UUID is the one thing every caller has. The two slugs are used when
 * they are known, and the UUID is the fallback.
 */
export interface RepositoryRef {
  /** The repository's UUID, unwrapped — no braces. */
  uuid: string;
  /** The workspace slug, when the caller knows it. */
  workspace?: string;
  /** The repository slug, when the caller knows it. */
  slug?: string;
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
  const target = pullRequestTarget(repository, prId);
  if (target === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const body = await readJson(
    () => api.asApp().requestBitbucket(route`${target.root}/pullrequests/${target.prId}`),
    isRecord,
  );
  if (!body.ok) return body;

  return readSummary(body.value, body.status);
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
  const target = pullRequestTarget(repository, prId);
  if (target === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  return readText(() =>
    api.asApp().requestBitbucket(route`${target.root}/pullrequests/${target.prId}/diff`),
  );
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
  const target = pullRequestTarget(repository, prId);
  if (target === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const files: DiffstatFile[] = [];
  let complete = true;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await readJson(
      () =>
        api.asApp().requestBitbucket(
          route`${target.root}/pullrequests/${target.prId}/diffstat?${pageOf(page)}`,
        ),
      isPagedList,
    );
    if (!body.ok) {
      // A page that could not be read makes the whole list a part of one,
      // which is a list nobody may draw a conclusion from.
      return page === 1 ? body : { ok: false, failure: body.failure };
    }

    const envelope = readRecord(body.value);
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

    if (!hasNextPage(envelope)) return { ok: true, value: { files, complete }, status: body.status };
  }

  // The last page that was read still had a page after it: the list was cut
  // off, and the caller has to know that.
  return { ok: true, value: { files, complete: false }, status: 200 };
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
  const target = pullRequestTarget(repository, prId);
  if (target === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const commits: CommitSummary[] = [];
  let complete = true;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await readJson(
      () =>
        api.asApp().requestBitbucket(
          route`${target.root}/pullrequests/${target.prId}/commits?${pageOf(page)}`,
        ),
      isPagedList,
    );
    if (!body.ok) {
      return page === 1 ? body : { ok: false, failure: body.failure };
    }

    const envelope = readRecord(body.value);
    for (const entry of readArray(envelope?.['values']) ?? []) {
      const commit = readCommitEntry(entry);
      if (commit === null) {
        complete = false;
        continue;
      }
      commits.push(commit);
    }

    if (!hasNextPage(envelope)) return { ok: true, value: { commits, complete }, status: body.status };
  }

  return { ok: true, value: { commits, complete: false }, status: 200 };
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
  const root = repositoryPath(repository);
  const segment = safeSegment(ref);
  if (root === null || segment === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const paths: string[] = [];
  let directories: string[][] = [[]];
  let complete = true;

  for (let round = 0; round < MAX_TREE_ROUNDS && directories.length > 0; round += 1) {
    const listed = await Promise.all(
      directories.map((directory) => readDirectory(root, segment, directory)),
    );
    const failed = listed.find((entry) => !entry.ok);
    if (failed !== undefined && !failed.ok) return failed;

    const next: string[][] = [];
    for (const entry of listed) {
      if (!entry.ok) continue;
      if (!entry.value.complete) complete = false;
      for (const file of entry.value.files) paths.push(file);
      for (const directory of entry.value.directories) next.push(directory);
    }

    if (next.length > MAX_DIRECTORIES) {
      // More directories than one round may read: the tree is bigger than
      // the bounds, and the listing is a part of the tree.
      complete = false;
      directories = [];
      break;
    }
    directories = next;
  }

  if (directories.length > 0) complete = false;

  return { ok: true, value: { paths, complete }, status: 200 };
}

/** What one directory of the repository holds. */
interface DirectoryListing {
  /** The paths of the files in the directory, from the root of the repository. */
  files: string[];
  /** The directories in it, as the segments of their paths. */
  directories: string[][];
  /** Whether every page of the directory was read. */
  complete: boolean;
}

/**
 * Reads one directory of the repository.
 *
 * The directory is read page by page: a folder with more than a page of
 * entries in it is a folder whose rest was never listed, and a listing that
 * stopped at the first page would say the tree was whole.
 *
 * @param root the path of the repository
 * @param ref the commit the listing is made at
 * @param segments the segments of the directory, empty for the root
 * @returns what the directory holds, or the reason there is no answer
 */
async function readDirectory(
  root: Route,
  ref: string,
  segments: readonly string[],
): Promise<ApiResult<DirectoryListing>> {
  const prefix = route`${root}/src/${ref}`;
  const files: string[] = [];
  const directories: string[][] = [];
  let complete = true;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = routeOfSegments(prefix, segments);
    const body = await readJson(
      () => api.asApp().requestBitbucket(route`${path}?${pageOf(page)}`),
      isPagedList,
    );
    if (!body.ok) {
      return page === 1 ? body : { ok: false, failure: body.failure };
    }

    const envelope = readRecord(body.value);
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
      } else {
        files.push([...segments, name].join('/'));
      }
    }

    if (!hasNextPage(envelope)) {
      return { ok: true, value: { files, directories, complete }, status: body.status };
    }
  }

  return { ok: true, value: { files, directories, complete: false }, status: 200 };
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
  if (id === null) {
    return { ok: false, failure: { code: 'unreadable', status } };
  }

  const source = readRecord(record?.['source']);
  const destination = readRecord(record?.['destination']);

  return {
    ok: true,
    value: {
      id,
      title: readString(record?.['title']) ?? '',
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
 * The path of the repository.
 *
 * @param repository the repository to address
 * @returns the path, or `null` when the caller gave a path that cannot be used
 */
function repositoryPath(repository: RepositoryRef): Route | null {
  const workspace = repository.workspace === undefined ? null : safeSegment(repository.workspace);
  const slug = repository.slug === undefined ? null : safeSegment(repository.slug);

  if (workspace !== null && slug !== null) {
    return route`/2.0/repositories/${workspace}/${slug}`;
  }

  const uuid = safeSegment(repository.uuid);
  if (uuid === null) return null;
  return route`/2.0/repositories/${uuid}`;
}

/**
 * The repository and the pull request a read is about.
 *
 * @param repository the repository the pull request is in
 * @param prId the pull request's number
 * @returns the root of the repository and the number, or `null` when either cannot be used
 */
function pullRequestTarget(
  repository: RepositoryRef,
  prId: number,
): { root: Route; prId: number } | null {
  const root = repositoryPath(repository);
  if (root === null) return null;
  if (!Number.isSafeInteger(prId) || prId <= 0) return null;
  return { root, prId };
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
