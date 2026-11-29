import { describe, expect, it } from 'vitest';
import {
  isRecord,
  parseCloudId,
  parseIssueKey,
  parsePositiveInt,
  parseRepoFullName,
  safeStringify,
  toErrorInfo,
  topLevelKeys,
  truncate,
} from './guards';

describe('isRecord', () => {
  it('accepts plain objects only', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });
});

describe('toErrorInfo', () => {
  it('keeps the name and message of an Error', () => {
    expect(toErrorInfo(new TypeError('boom'))).toEqual({ name: 'TypeError', message: 'boom' });
  });

  it('keeps the response text the Forge LLM error carries in its context, truncated', () => {
    const error = Object.assign(new Error('quota'), {
      context: { responseText: `x`.repeat(2_000) },
    });

    expect(toErrorInfo(error).name).toBe('Error');
    expect(toErrorInfo(error).responseText).toBe(truncate('x'.repeat(2_000)));
  });

  it('reduces anything else to a string without throwing', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(toErrorInfo('plain')).toEqual({ name: 'string', message: 'plain' });
    expect(toErrorInfo({ code: 7 })).toEqual({ name: 'unknown', message: '{"code":7}' });
    expect(toErrorInfo(cyclic)).toEqual({ name: 'unknown', message: safeStringify(cyclic) });
    expect(toErrorInfo(undefined).message).toBe(String(undefined));
  });
});

describe('truncate and topLevelKeys', () => {
  it('leaves short text alone and marks what was cut', () => {
    expect(truncate('abc', 3)).toBe('abc');
    expect(truncate('abcd', 3)).toBe('abc… [+1 chars]');
  });

  it('lists top-level keys in a stable order and nothing for non-objects', () => {
    expect(topLevelKeys({ b: 1, a: 2 })).toEqual(['a', 'b']);
    expect(topLevelKeys([1, 2])).toEqual([]);
    expect(topLevelKeys(null)).toEqual([]);
  });
});

describe('input guards', () => {
  it('accepts only well-formed Jira issue keys', () => {
    expect(parseIssueKey('PROJ-1')).toBe('PROJ-1');
    expect(parseIssueKey('A_1-42')).toBe('A_1-42');
    expect(parseIssueKey('proj-1')).toBeUndefined();
    expect(parseIssueKey('PROJ-')).toBeUndefined();
    expect(parseIssueKey('PROJ-1/../../x')).toBeUndefined();
    expect(parseIssueKey(1)).toBeUndefined();
  });

  it('accepts only workspace/repo-slug pairs', () => {
    expect(parseRepoFullName('my-team/repo.slug-1')).toEqual({
      workspace: 'my-team',
      repoSlug: 'repo.slug-1',
    });
    expect(parseRepoFullName('a/b/c')).toBeUndefined();
    expect(parseRepoFullName('../x')).toBeUndefined();
    expect(parseRepoFullName('a/..')).toBeUndefined();
    expect(parseRepoFullName('a/b c')).toBeUndefined();
    expect(parseRepoFullName('/b')).toBeUndefined();
    expect(parseRepoFullName('-team/repo')).toBeUndefined();
    expect(parseRepoFullName(12)).toBeUndefined();
  });

  it('accepts only positive integers', () => {
    expect(parsePositiveInt(12)).toBe(12);
    expect(parsePositiveInt('12')).toBe(12);
    expect(parsePositiveInt(0)).toBeUndefined();
    expect(parsePositiveInt(-1)).toBeUndefined();
    expect(parsePositiveInt(1.5)).toBeUndefined();
    expect(parsePositiveInt('12abc')).toBeUndefined();
    expect(parsePositiveInt(undefined)).toBeUndefined();
  });

  it('accepts only site ids made of a conservative character set', () => {
    expect(parseCloudId('0123abcd-4567-89ef-abcd-ef0123456789')).toBe(
      '0123abcd-4567-89ef-abcd-ef0123456789',
    );
    expect(parseCloudId('abc def')).toBeUndefined();
    expect(parseCloudId('abc");}')).toBeUndefined();
    expect(parseCloudId('ab')).toBeUndefined();
    expect(parseCloudId(undefined)).toBeUndefined();
  });
});
