import { describe, expect, it } from 'vitest';
import { isJiraIssueId, pickSiteId, TWG_OPERATION_NAME, workItemQuery } from './twg';

const SITE = '0123abcd-4567-89ef-abcd-ef0123456789';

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
