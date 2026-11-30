import api, { route } from '@forge/api';
import {
  assignedWorkItemsQuery,
  isJiraIssueId,
  isRecord,
  parseIssueKey,
  pickSiteId,
  readAccountId,
  readAssignedWorkItemsResponse,
  readSiteId,
  readWorkItemResponse,
  toErrorInfo,
  TWG_ASSIGNED_OPERATION_NAME,
  TWG_OPERATION_NAME,
  workItemQuery,
} from '../core';
import type { ProbeError, SiteIdSource, TwgProbeOutcome, TwgResult } from '../core';

/**
 * Runs both graph queries the schema could answer, as the current user, and
 * reports exactly what happened to each. It never throws: every way a call can
 * fail, including the permission error reported inside Rovo actions, is
 * returned as data so the exact text can be recorded. The first query is the
 * documented direct object fetch; the second is the relationship query the
 * live schema exposes in its place, so one invocation measures both shapes.
 * The site id is taken from the invocation context or, failing that, from what
 * the page saw, and the results say which one it was.
 *
 * @param pageCloudId the `cloudId` the page saw, used when the invocation context carries none.
 */
export async function queryWorkItem(
  issueKeyInput: unknown,
  invocationContext: unknown,
  pageCloudId: unknown,
): Promise<TwgProbeOutcome> {
  const { siteId, source } = pickSiteId(readSiteId(invocationContext), pageCloudId);
  const accountId = readAccountId(invocationContext);
  const issueKey = parseIssueKey(issueKeyInput);
  const [direct, assignedWorkItems] = await Promise.all([
    queryDirectWorkItem(issueKey, siteId, source),
    queryAssignedWorkItems(accountId, source),
  ]);
  return { ok: direct.ok || assignedWorkItems.ok, direct, assignedWorkItems };
}

/**
 * The documented `jiraWorkItem` fetch. The graph needs the numeric issue id
 * that the ARI is built from; Jira REST supplies it as the current user.
 */
async function queryDirectWorkItem(
  issueKey: string | undefined,
  siteId: string | undefined,
  source: SiteIdSource,
): Promise<TwgResult> {
  if (issueKey === undefined || siteId === undefined) {
    return failure('input', source, TWG_OPERATION_NAME, {
      name: 'InvalidInput',
      message: 'A Jira issue key such as PROJ-1 and a site id are required.',
    });
  }

  const resolved = await resolveIssueId(issueKey);
  if (!resolved.ok) {
    return failure('resolveIssue', source, TWG_OPERATION_NAME, resolved.error, resolved.status);
  }

  const startedAt = Date.now();
  try {
    const response = await api
      .asUser()
      .requestTeamworkGraph(workItemQuery(siteId, resolved.issueId), undefined, TWG_OPERATION_NAME);
    const bodyText = await response.text();
    return readWorkItemResponse(
      { status: response.status, ok: response.ok, bodyText, elapsedMs: Date.now() - startedAt },
      source,
    );
  } catch (error) {
    return failure('query', source, TWG_OPERATION_NAME, toErrorInfo(error));
  }
}

/** The relationship query over the user's assigned work items, which the live schema answers in place of the direct fetch. */
async function queryAssignedWorkItems(
  accountId: string | undefined,
  source: SiteIdSource,
): Promise<TwgResult> {
  if (accountId === undefined) {
    return failure('input', source, TWG_ASSIGNED_OPERATION_NAME, {
      name: 'InvalidInput',
      message: 'The invocation context carries no account id, so the assigned work items query cannot run.',
    });
  }

  const startedAt = Date.now();
  try {
    const response = await api
      .asUser()
      .requestTeamworkGraph(assignedWorkItemsQuery(accountId), undefined, TWG_ASSIGNED_OPERATION_NAME);
    const bodyText = await response.text();
    return readAssignedWorkItemsResponse(
      { status: response.status, ok: response.ok, bodyText, elapsedMs: Date.now() - startedAt },
      source,
    );
  } catch (error) {
    return failure('query', source, TWG_ASSIGNED_OPERATION_NAME, toErrorInfo(error));
  }
}

/** The graph needs the numeric issue id that the ARI is built from; Jira REST supplies it as the current user. */
async function resolveIssueId(
  issueKey: string,
): Promise<{ ok: true; issueId: string } | { ok: false; status: number | null; error: ProbeError }> {
  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: { name: 'JiraRejected', message: `Jira answered ${response.status} for ${issueKey}.` },
      };
    }
    const body: unknown = await response.json();
    const issueId = isRecord(body) ? body.id : undefined;
    if (!isJiraIssueId(issueId)) {
      return {
        ok: false,
        status: response.status,
        error: { name: 'UnexpectedBody', message: `Jira returned no numeric issue id for ${issueKey}.` },
      };
    }
    return { ok: true, issueId };
  } catch (error) {
    return { ok: false, status: null, error: toErrorInfo(error) };
  }
}

function failure(
  stage: TwgResult['stage'],
  siteIdSource: SiteIdSource,
  operationName: string,
  error: ProbeError,
  status: number | null = null,
): TwgResult {
  return {
    ok: false,
    stage,
    operationName,
    siteIdSource,
    status,
    elapsedMs: 0,
    graphErrors: null,
    data: null,
    sample: '',
    error,
  };
}
