import { isRecord, parseCloudId } from './guards';

/** Operation names carry the `pranata_` prefix so the calls can be identified in graph logs. */
export const TWG_OPERATION_NAME = 'pranata_recon_jiraWorkItem';

export type SiteIdSource = 'invocationContext' | 'pageContext' | 'missing';

/**
 * Reads the site id from a Forge function's invocation context. The documented
 * context has no top-level cloud id: it lives in `installation.contexts`, one
 * entry per product the app is installed into, and the Bitbucket entry carries
 * a `workspaceId` rather than a `cloudId`. A top-level `cloudId` is also
 * accepted, in case a surface supplies one.
 */
export function readSiteId(context: unknown): string | undefined {
  if (!isRecord(context)) return undefined;
  const topLevel = parseCloudId(context.cloudId);
  if (topLevel !== undefined) return topLevel;
  const installation = context.installation;
  if (!isRecord(installation) || !Array.isArray(installation.contexts)) return undefined;
  for (const entry of installation.contexts) {
    if (!isRecord(entry)) continue;
    const cloudId = parseCloudId(entry.cloudId);
    if (cloudId !== undefined) return cloudId;
  }
  return undefined;
}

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
