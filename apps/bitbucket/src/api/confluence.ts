/**
 * The Confluence client of the pull request app — a client that reads nothing.
 *
 * The platform does not let one app hold a pull request scope and a site
 * scope at the same time, so this app may not read Confluence at all. The
 * page a ticket is checked against is read by the site app, and this client
 * says so instead of asking.
 *
 * The caller reports `unknown` with the reason the failure carries: a page
 * this app may not read is not a ticket that links to no page.
 */

import type { ConfluencePagePayload } from '../../../../src/core/contextSlice';
import type { ApiResult } from '../../../../src/api/http';

/**
 * Reads one Confluence page.
 *
 * @param pageId the id of the page
 * @returns the failure this app always ends in
 */
export async function readConfluencePage(
  pageId: string,
): Promise<ApiResult<ConfluencePagePayload>> {
  void pageId;
  return { ok: false, failure: { code: 'forbidden', status: null } };
}
