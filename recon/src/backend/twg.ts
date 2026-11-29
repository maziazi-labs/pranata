import api, { route } from '@forge/api';
import {
  isJiraIssueId,
  isRecord,
  parseIssueKey,
  parseJson,
  pickSiteId,
  toErrorInfo,
  truncate,
  workItemQuery,
  TWG_OPERATION_NAME,
} from '../core';
import type { ProbeError, SiteIdSource, TwgResult } from '../core';

/**
 * Looks up one Jira work item through the Teamwork Graph API, as the current
 * user, and reports exactly what happened. It never throws: every way the call
 * can fail, including the permission error reported inside Rovo actions, is
 * returned as data so the exact text can be recorded. The site id is taken
 * from the invocation context or, failing that, from what the page saw, and the
 * result says which one it was.
 */
export async function queryWorkItem(
  issueKeyInput: unknown,
  invocationCloudId: unknown,
  pageCloudId: unknown,
): Promise<TwgResult> {
  const { siteId, source } = pickSiteId(invocationCloudId, pageCloudId);
  const issueKey = parseIssueKey(issueKeyInput);
  if (issueKey === undefined || siteId === undefined) {
    return failure('input', source, null, {
      name: 'InvalidInput',
      message: 'A Jira issue key such as PROJ-1 and a site id are required.',
    });
  }

  const resolved = await resolveIssueId(issueKey);
  if (!resolved.ok) return failure('resolveIssue', source, resolved.status, resolved.error);

  const startedAt = Date.now();
  try {
    const response = await api
      .asUser()
      .requestTeamworkGraph(workItemQuery(siteId, resolved.issueId), undefined, TWG_OPERATION_NAME);
    const text = await response.text();
    const body = parseJson(text);
    const graphErrors = isRecord(body) ? (body.errors ?? null) : null;
    const data = isRecord(body) ? (body.data ?? null) : null;
    // The graph can answer 200 with an `errors` array, so the body is checked as well as the status.
    const hasGraphErrors = graphErrors !== null && (!Array.isArray(graphErrors) || graphErrors.length > 0);
    return {
      ok: response.ok && !hasGraphErrors && data !== null,
      stage: 'query',
      operationName: TWG_OPERATION_NAME,
      siteIdSource: source,
      status: response.status,
      elapsedMs: Date.now() - startedAt,
      graphErrors,
      data,
      sample: truncate(text),
    };
  } catch (error) {
    return failure('query', source, null, toErrorInfo(error));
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
  status: number | null,
  error: ProbeError,
): TwgResult {
  return {
    ok: false,
    stage,
    operationName: TWG_OPERATION_NAME,
    siteIdSource,
    status,
    elapsedMs: 0,
    graphErrors: null,
    data: null,
    sample: '',
    error,
  };
}
