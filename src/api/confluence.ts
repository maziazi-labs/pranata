/**
 * The Confluence side of the boundary.
 *
 * Every read here runs **as the app** (`api.asApp()`): the checks run on the
 * pull request event, and a trigger has no user to run as.
 *
 * The page is read in the **storage** format, which is the format the
 * decisions are written in. The version-2 endpoint answers with the body in
 * the format that is asked for, and the format is asked for: a page read in
 * the wrong format has no headings, and a page without headings cannot be
 * sliced into the decisions it holds.
 */

import api, { route } from '@forge/api';

import type { ConfluencePagePayload } from '../core/contextSlice';
import { readJson, readRecord, readString } from './http';
import type { ApiResult } from './http';

/**
 * Reads one page.
 *
 * @param pageId the id of the page
 * @returns the page, or the reason there is no answer
 */
export async function readConfluencePage(pageId: string): Promise<ApiResult<ConfluencePagePayload>> {
  if (!/^\d+$/.test(pageId)) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const body = await readJson(() =>
    api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`),
  );
  if (!body.ok) return body;

  const record = readRecord(body.value);
  if (record === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const storage = readRecord(readRecord(record['body'])?.['storage']);
  const value = readString(storage?.['value']);

  const page: ConfluencePagePayload = {};
  const id = readString(record['id']);
  if (id !== null) page.id = id;
  const title = readString(record['title']);
  if (title !== null) page.title = title;
  if (value !== null) page.body = { storage: { value } };

  return { ok: true, value: page };
}
