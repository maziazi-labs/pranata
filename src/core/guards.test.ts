import { describe, expect, it } from 'vitest';
import { isChangedFile, isCheckOutcome, isDegradation, isPrRef } from './guards';

describe('isPrRef', () => {
  it('accepts a repository and a number', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 42 })).toBe(true);
  });

  it('refuses a value that is not an object', () => {
    expect(isPrRef(null)).toBe(false);
    expect(isPrRef(undefined)).toBe(false);
    expect(isPrRef('repo-uuid')).toBe(false);
    expect(isPrRef(42)).toBe(false);
  });

  it('refuses an empty repository UUID', () => {
    expect(isPrRef({ repoUuid: '', prId: 42 })).toBe(false);
  });

  it('refuses a pull request number that is not a positive whole number', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 0 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: -1 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 4.5 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: '42' })).toBe(false);
  });

  it('refuses a value that is missing one half of the reference', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid' })).toBe(false);
    expect(isPrRef({ prId: 42 })).toBe(false);
  });
});

describe('isChangedFile', () => {
  it('accepts a path, a status and two line counts', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: 4, linesRemoved: 1 }),
    ).toBe(true);
  });

  it('accepts the status the app uses for a status it does not model', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'unknown', linesAdded: 0, linesRemoved: 0 }),
    ).toBe(true);
  });

  it('refuses a status that is not one of the words the app knows', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'copied', linesAdded: 1, linesRemoved: 0 }),
    ).toBe(false);
  });

  it('refuses an empty path', () => {
    expect(isChangedFile({ path: '', status: 'modified', linesAdded: 1, linesRemoved: 0 })).toBe(false);
  });

  it('refuses line counts that are not whole numbers', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: 1.5, linesRemoved: 0 }),
    ).toBe(false);
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: -1, linesRemoved: 0 }),
    ).toBe(false);
  });

  it('refuses a value that is not an object', () => {
    expect(isChangedFile(null)).toBe(false);
    expect(isChangedFile('src/summary.js')).toBe(false);
  });
});

describe('isCheckOutcome', () => {
  it('accepts the four outcomes', () => {
    expect(isCheckOutcome('pass')).toBe(true);
    expect(isCheckOutcome('fail')).toBe(true);
    expect(isCheckOutcome('unknown')).toBe(true);
    expect(isCheckOutcome('skipped')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isCheckOutcome('flagged')).toBe(false);
    expect(isCheckOutcome('clean')).toBe(false);
    expect(isCheckOutcome('')).toBe(false);
    expect(isCheckOutcome(undefined)).toBe(false);
  });
});

describe('isDegradation', () => {
  it('accepts a status and a reason', () => {
    expect(isDegradation({ status: 'unknown', reason: 'Rovo is not enabled on this site.' })).toBe(
      true,
    );
    expect(isDegradation({ status: 'skipped', reason: 'There is no Confluence on this site.' })).toBe(
      true,
    );
  });

  it('refuses a degradation without a reason', () => {
    expect(isDegradation({ status: 'unknown', reason: '' })).toBe(false);
    expect(isDegradation({ status: 'unknown', reason: '   ' })).toBe(false);
    expect(isDegradation({ status: 'unknown' })).toBe(false);
  });

  it('refuses a status that is not a degradation', () => {
    expect(isDegradation({ status: 'pass', reason: 'Everything passed.' })).toBe(false);
  });
});
