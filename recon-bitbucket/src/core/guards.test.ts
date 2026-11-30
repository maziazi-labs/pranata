import { describe, expect, it } from 'vitest';
import {
  isRecord,
  parseCloudId,
  parsePositiveInt,
  parseRepoSegment,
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

  it('keeps the response text a Forge error carries in its context, truncated', () => {
    const error = Object.assign(new Error('refused'), {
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

describe('parseRepoSegment', () => {
  it('accepts a workspace or repository slug made of letters, digits, dots, underscores and hyphens', () => {
    expect(parseRepoSegment('my-team')).toBe('my-team');
    expect(parseRepoSegment('repo.slug_1')).toBe('repo.slug_1');
    expect(parseRepoSegment('  padded  ')).toBe('padded');
  });

  it('refuses anything that could change the route, and never throws', () => {
    expect(parseRepoSegment('a/b')).toBeUndefined();
    expect(parseRepoSegment('a b')).toBeUndefined();
    expect(parseRepoSegment('x?y=1')).toBeUndefined();
    expect(parseRepoSegment('x#y')).toBeUndefined();
    expect(parseRepoSegment('%2e%2e')).toBeUndefined();
    expect(parseRepoSegment('../x')).toBeUndefined();
    expect(parseRepoSegment('..')).toBeUndefined();
    expect(parseRepoSegment('.')).toBeUndefined();
    expect(parseRepoSegment('')).toBeUndefined();
    expect(parseRepoSegment(12)).toBeUndefined();
    expect(parseRepoSegment(null)).toBeUndefined();
  });

  it('reads a wrapped UUID, which the panel context carries, as absent rather than as a slug', () => {
    expect(parseRepoSegment('{15a31549-1cff-45dc-9d0d-310114c5038b}')).toBeUndefined();
  });
});
