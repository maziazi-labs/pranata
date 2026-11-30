import { describe, expect, it } from 'vitest';
import {
  assignedWorkItemsQuery,
  isJiraIssueId,
  parseAccountId,
  pickSiteId,
  readAccountId,
  readAssignedWorkItemsResponse,
  readSiteId,
  readWorkItemResponse,
  TWG_ASSIGNED_OPERATION_NAME,
  TWG_OPERATION_NAME,
  workItemQuery,
} from './twg';

const SITE = '0123abcd-4567-89ef-abcd-ef0123456789';

describe('readWorkItemResponse', () => {
  const answer = (status: number, body: unknown) => {
    // JSON.stringify returns undefined, not a string, for undefined input.
    const text = JSON.stringify(body) ?? '';
    return readWorkItemResponse({ status, ok: status >= 200 && status < 300, bodyText: text, elapsedMs: 12 }, 'pageContext');
  };

  it('is ok only when the graph returns the work item', () => {
    const result = answer(200, { data: { jiraWorkItem: { id: 'ari:cloud:jira:x:issue/1', key: 'PROJ-1', summary: 's' } } });

    expect(result).toMatchObject({
      ok: true,
      stage: 'query',
      status: 200,
      elapsedMs: 12,
      siteIdSource: 'pageContext',
      operationName: TWG_OPERATION_NAME,
    });
    expect(result.error).toBeUndefined();
  });

  it('reports a null object as the failure it is: not found, or no permission', () => {
    const result = answer(200, { data: { jiraWorkItem: null } });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(200);
    expect(result.error?.name).toBe('NotFoundOrNoPermission');
  });

  it('reports an errors array even when the status is a success', () => {
    const result = answer(200, { errors: [{ message: 'User is not permitted to query this organization' }], data: null });

    expect(result.ok).toBe(false);
    expect(result.error?.name).toBe('GraphQLErrors');
    expect(result.graphErrors).toEqual([{ message: 'User is not permitted to query this organization' }]);
  });

  it('reports a refused request, and a body that carries no data object, without naming a cause the body does not support', () => {
    expect(answer(403, { message: 'forbidden' }).error?.name).toBe('HttpError');
    expect(answer(200, undefined).error?.name).toBe('UnexpectedBody');
    expect(answer(200, { data: null }).error?.name).toBe('UnexpectedBody');
    expect(answer(200, { data: { jiraWorkItem: 'text' } }).error?.name).toBe('UnexpectedBody');
  });

  it('names not found or no permission only when the data object holds a null work item', () => {
    const result = answer(200, { data: { jiraWorkItem: null } });

    expect(result.ok).toBe(false);
    expect(result.error?.name).toBe('NotFoundOrNoPermission');
  });

  it('treats an empty errors array as no error', () => {
    expect(answer(200, { errors: [], data: { jiraWorkItem: { id: 'a' } } }).ok).toBe(true);
  });
});

describe('readSiteId', () => {
  it("reads the cloud id from the installation's contexts, where the documented context keeps it", () => {
    const context = {
      installContext: 'ari:cloud:ecosystem::extension::site/1',
      installation: { ari: { installationId: '1' }, contexts: [{ cloudId: SITE }] },
    };

    expect(readSiteId(context)).toBe(SITE);
  });

  it('skips the entries of products that carry a workspace id instead', () => {
    const context = {
      installation: {
        contexts: [{ workspaceId: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}' }, { cloudId: SITE }],
      },
    };

    expect(readSiteId(context)).toBe(SITE);
  });

  it('accepts a top-level cloud id when a surface supplies one', () => {
    expect(readSiteId({ cloudId: SITE })).toBe(SITE);
  });

  it('returns undefined, and never a guess, when no valid cloud id is present', () => {
    expect(readSiteId(undefined)).toBeUndefined();
    expect(readSiteId({})).toBeUndefined();
    expect(readSiteId({ installContext: 'site', workspaceId: 'w' })).toBeUndefined();
    expect(readSiteId({ installation: { contexts: [{ workspaceId: 'w' }] } })).toBeUndefined();
    expect(readSiteId({ installation: { contexts: 'not-a-list' } })).toBeUndefined();
    expect(readSiteId({ installation: { contexts: [{ cloudId: 'abc");} #' }] } })).toBeUndefined();
  });
});

describe('pickSiteId', () => {
  it('prefers the invocation context over the page', () => {
    expect(pickSiteId(SITE, 'another-valid-id-1234')).toEqual({
      siteId: SITE,
      source: 'invocationContext',
    });
  });

  it('falls back to the page when the context has no usable id', () => {
    expect(pickSiteId(undefined, SITE)).toEqual({ siteId: SITE, source: 'pageContext' });
    expect(pickSiteId('not a site id', SITE)).toEqual({ siteId: SITE, source: 'pageContext' });
  });

  it('reports a missing id instead of guessing one', () => {
    expect(pickSiteId(undefined, undefined)).toEqual({ siteId: undefined, source: 'missing' });
    expect(pickSiteId('', null)).toEqual({ siteId: undefined, source: 'missing' });
  });
});

describe('workItemQuery', () => {
  it('names the operation with the pranata_ prefix and inlines the ARI', () => {
    expect(workItemQuery(SITE, '10001')).toBe(
      `query ${TWG_OPERATION_NAME} { jiraWorkItem(id: "ari:cloud:jira:${SITE}:issue/10001") { id key summary } }`,
    );
  });

  it('refuses ids that were not validated', () => {
    expect(() => workItemQuery(`${SITE}") { x } #`, '1')).toThrow('unvalidated');
    expect(() => workItemQuery(SITE, '1") { x }')).toThrow('unvalidated');
    expect(() => workItemQuery(SITE, '')).toThrow('unvalidated');
  });
});

describe('isJiraIssueId', () => {
  it('accepts digit strings only', () => {
    expect(isJiraIssueId('10001')).toBe(true);
    expect(isJiraIssueId('10001a')).toBe(false);
    expect(isJiraIssueId(10001)).toBe(false);
  });
});

describe('assignedWorkItemsQuery', () => {
  const ACCOUNT = '712020:47f88e01-3411-409d-91b4-14d959902ca2';

  it('names the operation with the pranata_ prefix and inlines the validated user ARI', () => {
    expect(assignedWorkItemsQuery(ACCOUNT)).toBe(
      `query ${TWG_ASSIGNED_OPERATION_NAME} { atlassianUserAssignedJiraWorkItems(userId: "ari:cloud:identity::user/${ACCOUNT}", first: 5) { edges { node { ... on JiraWorkItem { id key summary webUrl } } } pageInfo { hasNextPage endCursor } } }`,
    );
  });

  it('refuses an account id that was not validated', () => {
    expect(() => assignedWorkItemsQuery('712020:x") { x } #')).toThrow('unvalidated');
    expect(() => assignedWorkItemsQuery('')).toThrow('unvalidated');
  });
});

describe('readAssignedWorkItemsResponse', () => {
  const answer = (status: number, body: unknown) => {
    // JSON.stringify returns undefined, not a string, for undefined input.
    const text = JSON.stringify(body) ?? '';
    return readAssignedWorkItemsResponse(
      { status, ok: status >= 200 && status < 300, bodyText: text, elapsedMs: 12 },
      'invocationContext',
    );
  };

  it('is ok when the relationship query returns its object, even with no items', () => {
    const result = answer(200, { data: { atlassianUserAssignedJiraWorkItems: { edges: [] } } });

    expect(result.ok).toBe(true);
    expect(result.operationName).toBe(TWG_ASSIGNED_OPERATION_NAME);
    expect(result.error).toBeUndefined();
  });

  it('reports the same failure shapes as the direct fetch', () => {
    expect(answer(200, { errors: [{ message: 'nope' }], data: null }).error?.name).toBe('GraphQLErrors');
    expect(
      answer(200, { data: { atlassianUserAssignedJiraWorkItems: null } }).error?.name,
    ).toBe('NotFoundOrNoPermission');
    expect(answer(200, { data: { atlassianUserAssignedJiraWorkItems: 'text' } }).error?.name).toBe(
      'UnexpectedBody',
    );
    expect(answer(403, { message: 'forbidden' }).error?.name).toBe('HttpError');
  });
});

describe('parseAccountId and readAccountId', () => {
  const ACCOUNT = '712020:47f88e01-3411-409d-91b4-14d959902ca2';

  it('accepts the cloud account id shape only', () => {
    expect(parseAccountId(ACCOUNT)).toBe(ACCOUNT);
    expect(parseAccountId('x:47f88e01-3411-409d-91b4-14d959902ca2')).toBeUndefined();
    expect(parseAccountId('712020:47f88e01')).toBeUndefined();
    expect(parseAccountId(712020)).toBeUndefined();
  });

  it('reads the account id from the invocation context top level, and never a guess', () => {
    expect(readAccountId({ accountId: ACCOUNT })).toBe(ACCOUNT);
    expect(readAccountId({ accountId: 'junk' })).toBeUndefined();
    expect(readAccountId({})).toBeUndefined();
    expect(readAccountId(undefined)).toBeUndefined();
  });
});
