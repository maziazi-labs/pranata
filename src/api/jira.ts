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
 *
 * The fields of a ticket are written in the **Atlassian Document Format**,
 * and the text of them is flattened here, at the boundary — see
 * `src/api/adf.ts`. Everything above the boundary reads text.
 */

import api, { route } from '@forge/api';

import type { JiraCommentPayload, JiraIssueFields, JiraIssuePayload } from '../core/contextSlice';
import { isRecord, readArray, readJson, readNumber, readRecord, readString } from './http';
import type { ApiResult } from './http';
import { readTextField } from './adf';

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

/** A link from a ticket to something outside Jira. */
export interface JiraRemoteLink {
  /** The address of the thing the link points at. */
  url: string;
  /** Its title, when the platform gave one. */
  title?: string;
}

/**
 * Reads one issue.
 *
 * A site that does not have the acceptance-criteria field answers a 400 to a
 * request that asks for it. The read is then made again without that field,
 * so a ticket without criteria is a ticket without criteria and not a ticket
 * that could not be read.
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

  const wanted = [...ISSUE_FIELDS, ...criteriaFields];
  let body = await readIssue(key, wanted);
  if (!body.ok && body.failure.code === 'refused' && criteriaFields.length > 0) {
    body = await readIssue(key, [...ISSUE_FIELDS]);
  }
  if (!body.ok) return body;

  const record = readRecord(body.value);
  const issueFields = readRecord(record?.['fields']);
  if (record === null || issueFields === null) {
    return { ok: false, failure: { code: 'unreadable', status: body.status } };
  }

  // The fields of a ticket are a bag of whatever the site keeps on it, and
  // the slice in `src/core/contextSlice.ts` reads the ones it knows. The
  // fields that carry text are read as text here, and the rest is carried as
  // it is.
  const fields: JiraIssueFields = {};
  const summary = readString(issueFields['summary']);
  if (summary !== null) fields.summary = summary;
  const description = readTextField(issueFields['description']);
  if (description !== null) fields.description = description;
  for (const candidate of criteriaFields) {
    const text = readTextField(issueFields[candidate]);
    if (text !== null) fields[candidate] = text;
  }
  for (const [name, value] of Object.entries(issueFields)) {
    if (name in fields) continue;
    fields[name] = value;
  }

  const payload: JiraIssuePayload = { fields };
  const issueKeyValue = readString(record['key']);
  if (issueKeyValue !== null) payload.key = issueKeyValue;
  const numericId = readString(record['id']);
  if (numericId !== null) payload.id = numericId;

  return { ok: true, value: payload, status: body.status };
}

/**
 * Reads the issue with the fields that were asked for.
 *
 * @param key the key of the issue
 * @param fields the fields to ask for
 * @returns the body of the answer, or the reason there is none
 */
async function readIssue(
  key: string,
  fields: readonly string[],
): Promise<ApiResult<unknown>> {
  const query = new URLSearchParams({ fields: fields.join(',') });
  return readJson(
    () => api.asApp().requestJira(route`/rest/api/3/issue/${key}?${query}`),
    isRecord,
  );
}

/**
 * Reads the comments of one issue.
 *
 * The comments are read in pages. The platform answers with a page of
 * entries under `comments`; a body that is a plain list of comments is read
 * as well, because the shape of the answer is not something this client may
 * assume.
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
  let complete = true;
  let startAt = 0;

  for (let round = 0; round < MAX_COMMENT_PAGES; round += 1) {
    const query = new URLSearchParams({
      maxResults: String(COMMENT_PAGE_SIZE),
      startAt: String(startAt),
    });
    const body = await readJson(
      () => api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment?${query}`),
      isCommentPage,
    );
    if (!body.ok) {
      return round === 0 ? body : { ok: false, failure: body.failure };
    }

    const envelope = readRecord(body.value);
    const values = readCommentValues(body.value);
    for (const value of values) {
      const comment = readComment(value);
      if (comment === null) {
        // A comment that cannot be read is a comment that is not known to be
        // there: the list is a part of one.
        complete = false;
        continue;
      }
      comments.push(comment);
    }

    const next = nextStartAt(envelope, startAt, values.length);
    if (next === null) {
      return { ok: true, value: { comments, complete }, status: body.status };
    }
    startAt = next;
  }

  return { ok: true, value: { comments, complete: false }, status: 200 };
}

/**
 * Reads the links of an issue that point outside Jira.
 *
 * A Confluence page is attached to a ticket as a **remote link**, not as an
 * issue link: the issue link is a relation between two tickets. This is the
 * read that finds the page a ticket is checked against.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @returns the links, or the reason there is no answer
 */
export async function readJiraRemoteLinks(
  issueKey: string,
): Promise<ApiResult<JiraRemoteLink[]>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const body = await readJson(
    () => api.asApp().requestJira(route`/rest/api/3/issue/${key}/remotelink`),
    isList,
  );
  if (!body.ok) return body;

  const links: JiraRemoteLink[] = [];
  for (const entry of body.value as unknown[]) {
    const object = readRecord(readRecord(entry)?.['object']);
    const url = readString(object?.['url']);
    if (url === null) continue;
    const title = readString(object?.['title']);
    links.push({ url, ...(title === null ? {} : { title }) });
  }

  return { ok: true, value: links, status: body.status };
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
 * The links read here are the **issue links** — the relation between two
 * tickets, which carried a Confluence page in the older shape of the API.
 * The remote links of the ticket are read by `readJiraRemoteLinks()`, and
 * the page is found in them by `findConfluencePageIdInRemoteLinks()`.
 *
 * @param issue the issue that was read
 * @returns the id of the page, or `null` when the issue links to no page
 */
export function findLinkedConfluencePageId(issue: JiraIssuePayload): string | null {
  const links = issue.fields?.['issuelinks'];
  for (const entry of readArray(links) ?? []) {
    const link = readRecord(readRecord(entry)?.['link']);
    const url = readString(link?.['url']) ?? readString(link?.['href']);
    if (url === null) continue;
    const id = pageIdOf(url);
    if (id !== null) return id;
  }
  return null;
}

/**
 * Finds the Confluence page among the remote links of a ticket.
 *
 * @param links the links the ticket carries
 * @returns the id of the page, or `null` when no link names one
 */
export function findConfluencePageIdInRemoteLinks(
  links: readonly JiraRemoteLink[],
): string | null {
  for (const link of links) {
    const id = pageIdOf(link.url);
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
 * Where the next page of comments starts.
 *
 * The platform says how many comments there are in all, and where the next
 * page begins. A page that says no more comments are left is the last page;
 * a page that holds fewer entries than were asked for is the last page as
 * well. Neither is guessed from the size of the page that was asked for.
 *
 * @param envelope the page of the answer
 * @param startAt where this page started
 * @param count how many entries the page held
 * @returns where the next page starts, or `null` when there is no next page
 */
function nextStartAt(
  envelope: Record<string, unknown> | null,
  startAt: number,
  count: number,
): number | null {
  if (envelope === null) return null;

  const isLast = envelope['isLast'];
  if (isLast === true) return null;

  const total = readNumber(envelope['total']);
  if (total !== null && startAt + count >= total) return null;

  const maxResults = readNumber(envelope['maxResults']);
  if (maxResults !== null && count < maxResults) return null;

  const nextPage = readRecord(envelope['nextPage']);
  const nextStart = readNumber(nextPage?.['startAt']);
  if (nextStart !== null) return nextStart;

  if (count < COMMENT_PAGE_SIZE) return null;
  return startAt + count;
}

/**
 * The comments of one page of the answer.
 *
 * @param body the body of the answer
 * @returns the entries of the page
 */
function readCommentValues(body: unknown): unknown[] {
  const values = readArray(readRecord(body)?.['comments']);
  if (values !== null) return values;
  const alternative = readArray(readRecord(body)?.['values']);
  if (alternative !== null) return alternative;
  return readArray(body) ?? [];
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
  const body = readTextField(record['body']);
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
 * Whether a body is a page of comments.
 *
 * @param value the body of the answer
 * @returns whether the body carries a list of comments
 */
function isCommentPage(value: unknown): boolean {
  if (readArray(value) !== null) return true;
  const envelope = readRecord(value);
  if (envelope === null) return false;
  return readArray(envelope['comments']) !== null || readArray(envelope['values']) !== null;
}

/**
 * Whether a body is a list.
 *
 * @param value the body of the answer
 * @returns whether the body carries a list
 */
function isList(value: unknown): boolean {
  return readArray(value) !== null;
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
