/**
 * The Confluence side of the boundary.
 *
 * Every read here runs **as the user** (`api.asUser()`): the page is read for
 * a panel a person is looking at, and it is read with their own permissions.
 *
 * The app's own grant is used by nothing here, and that is deliberate. The
 * checks run in the pull request app — which may not read Confluence at all —
 * so no trigger of this app reads a page, and a read made with the app's own
 * grant would answer for everybody and guard nothing.
 *
 * The page is read in the **storage** format, which is the format the
 * decisions are written in. The version-2 endpoint answers with the body in
 * the format that is asked for, and the format is asked for: a page read in
 * the wrong format has no headings, and a page without headings cannot be
 * sliced into the decisions it holds.
 */

import api, { route } from '@forge/api';

import type { ConfluencePagePayload } from '../../../../src/core/contextSlice';
import { isRecord, readJson, readRecord, readString } from '../../../../src/api/http';
import type { ApiResult } from '../../../../src/api/http';

/**
 * Reads one page.
 *
 * A page without a body is refused: the body is what the decision was
 * written in, and a page that came without one is a read that did not
 * happen — the caller cannot tell it from a page that says nothing, and one
 * of the two is a page the check cannot use.
 *
 * @param pageId the id of the page
 * @returns the page, or the reason there is no answer
 */
export async function readConfluencePage(pageId: string): Promise<ApiResult<ConfluencePagePayload>> {
  if (!/^\d+$/.test(pageId)) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  const body = await readJson(
    () =>
      api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`),
    isRecord,
  );
  if (!body.ok) return body;

  const record = readRecord(body.value);
  const storage = readRecord(readRecord(record?.['body'])?.['storage']);
  const value = readString(storage?.['value']);
  if (value === null) {
    return { ok: false, failure: { code: 'unreadable', status: body.status } };
  }

  const page: ConfluencePagePayload = { body: { storage: { value } } };
  const id = readString(record?.['id']);
  if (id !== null) page.id = id;
  const title = readString(record?.['title']);
  if (title !== null) page.title = title;

  return { ok: true, value: page, status: body.status };
}
