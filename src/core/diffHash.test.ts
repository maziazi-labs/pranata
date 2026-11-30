import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { auditKey, canonicalJson, contextDigest, diffHash } from './diffHash';
import { filterCleanDiff } from './filterCleanDiff';
import { sliceExternalContext, slicedContextText } from './contextSlice';
import type { JiraIssuePayload } from './contextSlice';

/** The diff of the demo repository, as one commit carried it. */
const diffOfMain = readFileSync(new URL('./__fixtures__/demo-changes.diff', import.meta.url), 'utf8');

/** The same change set, as another commit carried it. */
const diffOfAlt = readFileSync(
  new URL('./__fixtures__/demo-changes-alt-commit.diff', import.meta.url),
  'utf8',
);

/** The commits the two diffs were taken from. */
const commits = JSON.parse(
  readFileSync(new URL('./__fixtures__/demo-commits.json', import.meta.url), 'utf8'),
) as { shaMain: string; shaAlt: string };

/** The Jira issue the pull request belongs to. */
const issue = JSON.parse(
  readFileSync(new URL('./__fixtures__/jira-issue.json', import.meta.url), 'utf8'),
) as JiraIssuePayload;

/** The same issue, with one acceptance criterion changed. */
const changedIssue = JSON.parse(
  readFileSync(new URL('./__fixtures__/jira-issue-changed-criterion.json', import.meta.url), 'utf8'),
) as JiraIssuePayload;

describe('diffHash', () => {
  it('is a SHA-256 digest', () => {
    expect(diffHash('a diff')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the same for the same filtered diff', () => {
    expect(diffHash(filterCleanDiff(diffOfMain).diff)).toBe(
      diffHash(filterCleanDiff(diffOfMain).diff),
    );
  });

  it('does not change with the commit the diff arrived in', () => {
    expect(commits.shaMain).not.toBe(commits.shaAlt);
    expect(diffHash(filterCleanDiff(diffOfMain).diff)).toBe(diffHash(filterCleanDiff(diffOfAlt).diff));
  });

  it('changes with the diff itself', () => {
    expect(diffHash('one diff')).not.toBe(diffHash('another diff'));
  });

  it('ignores what the filter removed', () => {
    const withLockfile = filterCleanDiff(
      `${diffOfMain}diff --git a/package-lock.json b/package-lock.json\n@@ -1 +1 @@\n-a\n+b\n`,
    );
    expect(withLockfile.diff).toBe(filterCleanDiff(diffOfMain).diff);
    expect(diffHash(withLockfile.diff)).toBe(diffHash(filterCleanDiff(diffOfMain).diff));
  });
});

describe('contextDigest', () => {
  const slice = sliceExternalContext({ jiraIssue: issue, prCreatedAt: '2026-11-23T10:00:00.000Z' });
  const changedSlice = sliceExternalContext({
    jiraIssue: changedIssue,
    prCreatedAt: '2026-11-23T10:00:00.000Z',
  });

  it('is a SHA-256 digest', () => {
    expect(contextDigest(slicedContextText(slice))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the same for the same context', () => {
    expect(contextDigest(slicedContextText(slice))).toBe(contextDigest(slicedContextText(slice)));
  });

  it('changes when an acceptance criterion changes', () => {
    expect(contextDigest(slicedContextText(changedSlice))).not.toBe(
      contextDigest(slicedContextText(slice)),
    );
  });

  it('does not follow the diff', () => {
    const otherDiff = filterCleanDiff(`${diffOfMain}diff --git a/src/other.js b/src/other.js\n@@ -1 +1 @@\n-a\n+b\n`);
    expect(diffHash(otherDiff.diff)).not.toBe(diffHash(filterCleanDiff(diffOfMain).diff));
    expect(contextDigest(slicedContextText(slice))).toBe(contextDigest(slicedContextText(slice)));
  });
});

describe('auditKey', () => {
  it('joins the two hashes in the format the store expects', () => {
    expect(auditKey('abc', 'def')).toBe('audit:abc:def');
  });

  it('holds the hashes of the diff and of the context', () => {
    const filtered = filterCleanDiff(diffOfMain);
    const key = auditKey(
      diffHash(filtered.diff),
      contextDigest(slicedContextText(sliceExternalContext({ jiraIssue: issue }))),
    );

    expect(key).toBe(`audit:${diffHash(filtered.diff)}:${contextDigest(slicedContextText(sliceExternalContext({ jiraIssue: issue })))}`);
  });
});

describe('canonicalJson', () => {
  it('does not depend on the order of the keys', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
  });

  it('keeps the order of a list', () => {
    expect(canonicalJson(['b', 'a'])).not.toBe(canonicalJson(['a', 'b']));
  });

  it('writes no whitespace', () => {
    expect(canonicalJson({ a: [1, 2], b: { c: true } })).toBe('{"a":[1,2],"b":{"c":true}}');
  });
});
