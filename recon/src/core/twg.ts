import { isRecord, parseCloudId, parseJson, truncate } from './guards';
import type { ProbeError, TwgResult } from './types';

/** Operation names carry the `pranata_` prefix, as the recon issue asks. */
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

/** What the backend observed of the graph's HTTP answer, passed in as plain data. */
export interface GraphResponseFacts {
  status: number;
  /** Whether the HTTP status was a success status. */
  ok: boolean;
  bodyText: string;
  elapsedMs: number;
}

/**
 * Reads the graph's answer into a result. A direct object query returns the
 * object, or `null` "if the object is not found or you do not have permission
 * to view it": that arrives as a successful status whose data holds a null
 * object. It is reported as a failure with that name. A permission denial
 * presented as a success is the one wrong answer this probe must never give,
 * and Rovo relays whatever it is handed.
 */
export function readWorkItemResponse(
  response: GraphResponseFacts,
  siteIdSource: SiteIdSource,
): TwgResult {
  const body = parseJson(response.bodyText);
  const graphErrors = isRecord(body) ? (body.errors ?? null) : null;
  const hasGraphErrors = graphErrors !== null && (!Array.isArray(graphErrors) || graphErrors.length > 0);
  const data = isRecord(body) ? (body.data ?? null) : null;
  const workItem = isRecord(data) ? data.jiraWorkItem : undefined;
  const error: ProbeError | undefined =
    !response.ok
      ? { name: 'HttpError', message: `HTTP ${response.status}.` }
      : hasGraphErrors
        ? { name: 'GraphQLErrors', message: 'The graph answered with an errors array.' }
        : !isRecord(data)
          ? { name: 'UnexpectedBody', message: 'The graph answer has no data object.' }
          : workItem === null
            ? {
                name: 'NotFoundOrNoPermission',
                message:
                  'The graph returned no work item: it does not exist, or the current user may not view it.',
              }
            : !isRecord(workItem)
              ? { name: 'UnexpectedBody', message: 'The work item in the graph answer is not an object.' }
              : undefined;
  return {
    ok: error === undefined,
    stage: 'query',
    operationName: TWG_OPERATION_NAME,
    siteIdSource,
    status: response.status,
    elapsedMs: response.elapsedMs,
    graphErrors,
    data,
    sample: truncate(response.bodyText),
    ...(error === undefined ? {} : { error }),
  };
}
