import api from '@forge/api';
import {
  assignedWorkItemsQuery,
  parsePositiveInt,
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
 * It is the site half's probe (../recon/src/backend/twg.ts) with one
 * difference. There, Jira REST as the current user turns an issue key into the
 * numeric issue id the direct fetch needs. This app declares no Jira scope and
 * makes no Jira call, so the direct fetch takes the numeric issue id itself,
 * as the page supplies it, and reports that it was not run when there is none.
 *
 * @param issueIdInput the numeric Jira issue id, such as 10001, as typed on the page.
 * @param pageCloudId the `cloudId` the page saw, used when the invocation context carries none.
 */
export async function queryWorkItem(
  issueIdInput: unknown,
  invocationContext: unknown,
  pageCloudId: unknown,
): Promise<TwgProbeOutcome> {
  const { siteId, source } = pickSiteId(readSiteId(invocationContext), pageCloudId);
  const accountId = readAccountId(invocationContext);
  // The direct fetch needs the numeric issue id its ARI is built from; it is read as digits, never as a guess.
  const issueIdNumber = parsePositiveInt(issueIdInput);
  const issueId = issueIdNumber === undefined ? undefined : String(issueIdNumber);
  const [direct, assignedWorkItems] = await Promise.all([
    queryDirectWorkItem(issueId, siteId, source),
    queryAssignedWorkItems(accountId, source),
  ]);
  return { ok: direct.ok || assignedWorkItems.ok, direct, assignedWorkItems };
}

/**
 * The documented `jiraWorkItem` fetch, by the numeric issue id its ARI is
 * built from. This app has no Jira scope to look that id up from an issue key.
 */
async function queryDirectWorkItem(
  issueId: string | undefined,
  siteId: string | undefined,
  source: SiteIdSource,
): Promise<TwgResult> {
  if (issueId === undefined || siteId === undefined) {
    return failure('input', source, TWG_OPERATION_NAME, {
      name: 'InvalidInput',
      message:
        'The direct query needs a numeric Jira issue id, such as 10001, and a site id. This app declares no Jira scope, so it cannot look the id up from an issue key.',
    });
  }

  const startedAt = Date.now();
  try {
    const response = await api
      .asUser()
      .requestTeamworkGraph(workItemQuery(siteId, issueId), undefined, TWG_OPERATION_NAME);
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
