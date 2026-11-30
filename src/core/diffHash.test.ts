import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { auditKey, canonicalJson, contextDigest, diffHash } from './diffHash';
import { filterCleanDiff } from './filterCleanDiff';
import { sliceExternalContext, slicedContextText } from './contextSlice';
import type { JiraIssuePayload } from './contextSlice';

/** The diff of the demo repository, as one commit carried it. */
const diffOfMain = readFileSync(new URL('./__fixtures__/demo-changes.diff', import.meta.url), 'utf8');

/** The same change set, as another commit carried it, with a churned lockfile. */
const diffOfAlt = readFileSync(
  new URL('./__fixtures__/demo-changes-alt-commit.diff', import.meta.url),
  'utf8',
);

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

  it('is the digest of the bytes it was given', () => {
    // The published SHA-256 of "abc", so that the encoding is checked and
    // not only the shape of the answer.
    expect(diffHash('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('does not change with the commit the diff arrived in', () => {
    // The two diffs are not the same bytes: the second commit churned the
    // lockfile. What the filter leaves of them is the same, and so is the key.
    expect(diffOfMain).not.toBe(diffOfAlt);
    expect(filterCleanDiff(diffOfMain).diff).toBe(filterCleanDiff(diffOfAlt).diff);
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
  /** The same issue, read from the fixture a second time. */
  const secondSlice = sliceExternalContext({
    jiraIssue: JSON.parse(
      readFileSync(new URL('./__fixtures__/jira-issue.json', import.meta.url), 'utf8'),
    ) as JiraIssuePayload,
    prCreatedAt: '2026-11-23T10:00:00.000Z',
  });

  it('is a SHA-256 digest', () => {
    expect(contextDigest(slicedContextText(slice))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the same for the same context, read twice', () => {
    expect(contextDigest(slicedContextText(secondSlice))).toBe(
      contextDigest(slicedContextText(slice)),
    );
  });

  it('changes when an acceptance criterion changes', () => {
    expect(contextDigest(slicedContextText(changedSlice))).not.toBe(
      contextDigest(slicedContextText(slice)),
    );
  });

  it('does not follow the diff', () => {
    const otherDiff = filterCleanDiff(
      `${diffOfMain}diff --git a/src/other.js b/src/other.js\n@@ -1 +1 @@\n-a\n+b\n`,
    );

    expect(diffHash(otherDiff.diff)).not.toBe(diffHash(filterCleanDiff(diffOfMain).diff));
    expect(contextDigest(slicedContextText(secondSlice))).toBe(
      contextDigest(slicedContextText(slice)),
    );
  });
});

describe('auditKey', () => {
  it('joins the two hashes in the format the store expects', () => {
    expect(auditKey('abc', 'def')).toBe('audit:abc:def');
  });

  it('holds the hashes of the diff and of the context', () => {
    const key = auditKey('diff-hash', 'context-digest');
    expect(key.split(':')).toEqual(['audit', 'diff-hash', 'context-digest']);
  });

  it('changes when either hash changes', () => {
    expect(auditKey('one', 'two')).not.toBe(auditKey('one', 'three'));
    expect(auditKey('one', 'two')).not.toBe(auditKey('four', 'two'));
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
