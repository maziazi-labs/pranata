import { parseCloudId } from './guards';

/** Operation names carry the `pranata_` prefix so the calls can be identified in graph logs. */
export const TWG_OPERATION_NAME = 'pranata_recon_jiraWorkItem';

export type SiteIdSource = 'invocationContext' | 'pageContext' | 'missing';

/** Prefers the backend invocation context and falls back to what the page saw. */
export function pickSiteId(
  invocationCloudId: unknown,
  pageCloudId: unknown,
): { siteId: string | undefined; source: SiteIdSource } {
  const fromInvocation = parseCloudId(invocationCloudId);
  if (fromInvocation !== undefined) return { siteId: fromInvocation, source: 'invocationContext' };
  const fromPage = parseCloudId(pageCloudId);
  if (fromPage !== undefined) return { siteId: fromPage, source: 'pageContext' };
  return { siteId: undefined, source: 'missing' };
}

export function isJiraIssueId(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value);
}

/**
 * A direct object query, which needs no registered Cypher key. The ARI is
 * written into the query text rather than passed as a variable because the
 * argument's scalar type is not documented. It is assembled only from a
 * validated site id and a numeric issue id, and the function refuses anything
 * else, so no untrusted text can reach the query.
 */
export function workItemQuery(siteId: string, issueId: string): string {
  if (parseCloudId(siteId) === undefined || !isJiraIssueId(issueId)) {
    throw new Error('refusing to build a query from an unvalidated site or issue id');
  }
  return `query ${TWG_OPERATION_NAME} { jiraWorkItem(id: "ari:cloud:jira:${siteId}:issue/${issueId}") { id key summary } }`;
}
