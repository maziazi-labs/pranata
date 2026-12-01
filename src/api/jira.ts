/**
 * The Jira side of the boundary.
 *
 * Every read here runs **as the app** (`api.asApp()`): the checks run on the
 * pull request event, and a trigger has no user to run as. Teamwork Graph
 * cannot be used here for the same reason — it only ever runs as the user.
 *
 * The acceptance criteria are read from whichever field the ticket keeps them
 * in. Jira Cloud's own field is `customfield_10111`; a team that keeps them
 * in a field of its own names that field, and the caller says which fields
 * to ask for.
 */

import api, { route } from '@forge/api';

import type { JiraCommentPayload, JiraIssuePayload } from '../core/contextSlice';
import { readJson, readList, readRecord, readString } from './http';
import type { ApiResult } from './http';

/** How many comments one page holds. */
const COMMENT_PAGE_SIZE = 100;

/** How many pages of comments are read before the read is called incomplete. */
const MAX_COMMENT_PAGES = 20;

/**
 * The fields the acceptance criteria may live in.
 *
 * The first is Jira Cloud's own field; the second is the name this app's
 * fixtures use. A field that is not asked for is not returned, so a site that
 * keeps the criteria somewhere else needs its own id here.
 */
export const ACCEPTANCE_CRITERIA_FIELDS = ['customfield_10111', 'acceptanceCriteria'] as const;

/** The fields every read of an issue asks for. */
const ISSUE_FIELDS = ['summary', 'description', 'labels', 'issuelinks'] as const;

/**
 * Reads one issue.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @param criteriaFields the fields the acceptance criteria may live in
 * @returns the issue, or the reason there is no answer
 */
export async function readJiraIssue(
  issueKey: string,
  criteriaFields: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): Promise<ApiResult<JiraIssuePayload>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const fields = [...ISSUE_FIELDS, ...criteriaFields].join(',');
  const body = await readJson(() =>
    api.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`),
  );
  if (!body.ok) return body;

  const record = readRecord(body.value);
  const issueFields = readRecord(record?.['fields']);
  if (record === null || issueFields === null) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const payload: JiraIssuePayload = {
    // The fields of an issue are a bag of whatever the site keeps on it, and
    // the slice in `src/core/contextSlice.ts` reads every one of them
    // defensively. The cast is at the boundary, and the boundary is where a
    // shape is turned into a type.
    fields: issueFields as unknown as NonNullable<JiraIssuePayload['fields']>,
  };
  const id = readString(record['key']);
  if (id !== null) payload.key = id;
  const numericId = readString(record['id']);
  if (numericId !== null) payload.id = numericId;

  return { ok: true, value: payload };
}

/**
 * Reads the comments of one issue.
 *
 * The comments are read in pages. The endpoint answers with a page of
 * entries; a body that is a plain list of comments is read as well, because
 * the shape of the answer is not something this client may assume.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @returns the comments, and whether every page of them was read
 */
export async function readJiraComments(
  issueKey: string,
): Promise<ApiResult<{ comments: JiraCommentPayload[]; complete: boolean }>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const comments: JiraCommentPayload[] = [];
  for (let startAt = 0; startAt < COMMENT_PAGE_SIZE * MAX_COMMENT_PAGES; startAt += COMMENT_PAGE_SIZE) {
    const query = new URLSearchParams({
      maxResults: String(COMMENT_PAGE_SIZE),
      startAt: String(startAt),
    });
    const body = await readJson(() =>
      api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment?${query}`),
    );
    if (!body.ok) {
      return startAt === 0 ? body : { ok: false, failure: body.failure };
    }

    const values = readCommentValues(body.value);
    for (const value of values) {
      const comment = readComment(value);
      if (comment !== null) comments.push(comment);
    }

    if (values.length < COMMENT_PAGE_SIZE) {
      return { ok: true, value: { comments, complete: true } };
    }
  }

  return { ok: true, value: { comments, complete: false } };
}

/**
 * Picks the field the acceptance criteria of an issue live in.
 *
 * @param issue the issue that was read
 * @param candidates the fields to look at
 * @returns the field that carries criteria, or `null` when none of them does
 */
export function pickAcceptanceCriteriaField(
  issue: JiraIssuePayload,
  candidates: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): string | null {
  const fields = issue.fields;
  if (fields === null || fields === undefined) return null;

  for (const candidate of candidates) {
    const value = fields[candidate];
    if (Array.isArray(value)) {
      if (value.some((entry) => typeof entry === 'string' && entry.trim().length > 0)) {
        return candidate;
      }
    } else if (typeof value === 'string' && value.trim().length > 0) {
      return candidate;
    }
  }

  return null;
}

/**
 * Finds the Confluence page an issue links to.
 *
 * The link is what says which page is about this work: the app does not
 * guess a page by its title. A ticket that links to no page has no written
 * decision to check the diff against, and the caller says so.
 *
 * @param issue the issue that was read
 * @returns the id of the page, or `null` when the issue links to no page
 */
export function findLinkedConfluencePageId(issue: JiraIssuePayload): string | null {
  const links = issue.fields?.['issuelinks'];
  for (const entry of readList(links)) {
    const link = readRecord(readRecord(entry)?.['link']);
    const url = readString(link?.['url']) ?? readString(link?.['href']);
    if (url === null) continue;
    const id = pageIdOf(url);
    if (id !== null) return id;
  }
  return null;
}

/**
 * The page id a Confluence link names.
 *
 * @param url the link the issue carries
 * @returns the id of the page, or `null` when the link names no page
 */
function pageIdOf(url: string): string | null {
  const match = /\/pages\/(\d+)/.exec(url) ?? /\/content\/(\d+)/.exec(url);
  if (match === null) return null;
  const id = match[1];
  return id === undefined ? null : id;
}

/**
 * The comments of one page of the answer.
 *
 * @param body the body of the answer
 * @returns the entries of the page
 */
function readCommentValues(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  return readList(readRecord(body)?.['values']);
}

/**
 * Reads one comment.
 *
 * @param value the entry of the answer
 * @returns the comment, or `null` when the entry cannot be read
 */
function readComment(value: unknown): JiraCommentPayload | null {
  const record = readRecord(value);
  if (record === null) return null;

  const comment: JiraCommentPayload = {};
  const id = readString(record['id']);
  if (id !== null) comment.id = id;
  const created = readString(record['created']);
  if (created !== null) comment.created = created;
  const updated = readString(record['updated']);
  if (updated !== null) comment.updated = updated;
  const body = readString(record['body']);
  if (body !== null) comment.body = body;

  const author = readRecord(record['author']);
  if (author !== null) {
    const displayName = readString(author['displayName']);
    const accountId = readString(author['accountId']);
    comment.author = {
      ...(displayName === null ? {} : { displayName }),
      ...(accountId === null ? {} : { accountId }),
    };
  }
  const authorAccountId = readString(record['authorAccountId']);
  if (authorAccountId !== null) comment.authorAccountId = authorAccountId;

  return comment;
}

/**
 * Whether a text is an issue key.
 *
 * @param issueKey the key to check
 * @returns the key, or `null` when it is not one
 */
function safeIssueKey(issueKey: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(issueKey)) return null;
  return issueKey;
}
