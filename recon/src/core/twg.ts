import { isRecord, parseCloudId, parseJson, truncate } from './guards';
import type { ProbeError, TwgResult } from './types';

/** Operation names carry the `pranata_` prefix, as the recon issue asks. */
export const TWG_OPERATION_NAME = 'pranata_recon_jiraWorkItem';
/** The relationship query runs under its own name, so each answer records which query produced it. */
export const TWG_ASSIGNED_OPERATION_NAME = 'pranata_recon_assignedWorkItems';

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

/** Cloud account ids arrive as `<id>:<uuid>`; anything else is refused, so the ARI is built from validated text. */
export function parseAccountId(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^[0-9]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined;
}

/** The assigned work items query runs as the user whose account id the invocation context supplies. */
export function readAccountId(context: unknown): string | undefined {
  return isRecord(context) ? parseAccountId(context.accountId) : undefined;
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

/**
 * The relationship field the live schema answers in place of the direct fetch:
 * the first probe run answered `FieldUndefined` for `jiraWorkItem` at the
 * query root (2026-11-30). The user ARI is inlined only after the account id
 * was validated, like the site and issue ids in `workItemQuery`.
 */
export function assignedWorkItemsQuery(accountId: string): string {
  if (parseAccountId(accountId) === undefined) {
    throw new Error('refusing to build a query from an unvalidated account id');
  }
  return `query ${TWG_ASSIGNED_OPERATION_NAME} { atlassianUserAssignedJiraWorkItems(userId: "ari:cloud:identity::user/${accountId}", first: 5) { edges { node { ... on JiraWorkItem { id key summary webUrl } } } pageInfo { hasNextPage endCursor } } }`;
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
 * Reads the graph's answer into a result. An object query returns the object,
 * or `null` "if the object is not found or you do not have permission to view
 * it": that arrives as a successful status whose data holds a null object. It
 * is reported as a failure with that name. A permission denial presented as a
 * success is the one wrong answer this probe must never give, and Rovo relays
 * whatever it is handed.
 */
function readGraphResponse(
  response: GraphResponseFacts,
  siteIdSource: SiteIdSource,
  operationName: string,
  dataField: string,
): TwgResult {
  const body = parseJson(response.bodyText);
  const graphErrors = isRecord(body) ? (body.errors ?? null) : null;
  const hasGraphErrors = graphErrors !== null && (!Array.isArray(graphErrors) || graphErrors.length > 0);
  const data = isRecord(body) ? (body.data ?? null) : null;
  const object = isRecord(data) ? data[dataField] : undefined;
  const error: ProbeError | undefined =
    !response.ok
      ? { name: 'HttpError', message: `HTTP ${response.status}.` }
      : hasGraphErrors
        ? { name: 'GraphQLErrors', message: 'The graph answered with an errors array.' }
        : !isRecord(data)
          ? { name: 'UnexpectedBody', message: 'The graph answer has no data object.' }
          : object === null
            ? {
                name: 'NotFoundOrNoPermission',
                message:
                  'The graph returned no object for the query: it does not exist, or the current user may not view it.',
              }
            : !isRecord(object)
              ? { name: 'UnexpectedBody', message: `The ${dataField} in the graph answer is not an object.` }
              : undefined;
  return {
    ok: error === undefined,
    stage: 'query',
    operationName,
    siteIdSource,
    status: response.status,
    elapsedMs: response.elapsedMs,
    graphErrors,
    data,
    sample: truncate(response.bodyText),
    ...(error === undefined ? {} : { error }),
  };
}

/** Reads the answer of the documented direct object fetch. */
export function readWorkItemResponse(response: GraphResponseFacts, siteIdSource: SiteIdSource): TwgResult {
  return readGraphResponse(response, siteIdSource, TWG_OPERATION_NAME, 'jiraWorkItem');
}

/** Reads the answer of the relationship query over the user's assigned work items. */
export function readAssignedWorkItemsResponse(
  response: GraphResponseFacts,
  siteIdSource: SiteIdSource,
): TwgResult {
  return readGraphResponse(
    response,
    siteIdSource,
    TWG_ASSIGNED_OPERATION_NAME,
    'atlassianUserAssignedJiraWorkItems',
  );
}
