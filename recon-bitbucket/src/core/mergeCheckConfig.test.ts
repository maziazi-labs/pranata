import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MERGE_CHECK_CONFIG,
  isStorableDelayInput,
  MAX_DELAY_MS,
  mergeCheckFormPayload,
  parseMergeCheckConfig,
} from './mergeCheckConfig';

describe('parseMergeCheckConfig', () => {
  it('is inert by default and for anything unreadable', () => {
    expect(DEFAULT_MERGE_CHECK_CONFIG).toEqual({ delayMs: 0, block: false });
    expect(parseMergeCheckConfig(undefined)).toEqual(DEFAULT_MERGE_CHECK_CONFIG);
    expect(parseMergeCheckConfig('block')).toEqual(DEFAULT_MERGE_CHECK_CONFIG);
    expect(parseMergeCheckConfig({ delayMs: 'later', block: 'yes' })).toEqual({
      delayMs: 0,
      block: false,
    });
  });

  it('reads a delay given as a number or as typed digits', () => {
    expect(parseMergeCheckConfig({ delayMs: 5_000, block: true })).toEqual({
      delayMs: 5_000,
      block: true,
    });
    expect(parseMergeCheckConfig({ delayMs: '15000' }).delayMs).toBe(15_000);
    expect(parseMergeCheckConfig({ delayMs: ' 20000 ' }).delayMs).toBe(20_000);
    expect(parseMergeCheckConfig({ delayMs: '15s' }).delayMs).toBe(0);
  });

  it('never sleeps past the merge check deadline', () => {
    expect(MAX_DELAY_MS).toBeLessThan(25_000);
    expect(parseMergeCheckConfig({ delayMs: 600_000 }).delayMs).toBe(MAX_DELAY_MS);
    expect(parseMergeCheckConfig({ delayMs: '600000' }).delayMs).toBe(MAX_DELAY_MS);
    expect(parseMergeCheckConfig({ delayMs: -5 }).delayMs).toBe(0);
    expect(parseMergeCheckConfig({ delayMs: 4_999.9 }).delayMs).toBe(4_999);
    expect(parseMergeCheckConfig({ delayMs: Number.POSITIVE_INFINITY }).delayMs).toBe(0);
  });

  it('blocks only on an explicit true', () => {
    expect(parseMergeCheckConfig({ block: true }).block).toBe(true);
    expect(parseMergeCheckConfig({ block: 1 }).block).toBe(false);
    expect(parseMergeCheckConfig({ block: 'true' }).block).toBe(false);
  });
});

describe('mergeCheckFormPayload', () => {
  // The page sends what this builds; the backend stores what the parser reads.
  it('makes the stored form actually delay', () => {
    expect(parseMergeCheckConfig(mergeCheckFormPayload('15000', false))).toEqual({
      delayMs: 15_000,
      block: false,
    });
    expect(parseMergeCheckConfig(mergeCheckFormPayload(' 20000 ', true))).toEqual({
      delayMs: 20_000,
      block: true,
    });
  });

  it('stores no delay, and each block state, as typed', () => {
    expect(parseMergeCheckConfig(mergeCheckFormPayload('0', false))).toEqual({
      delayMs: 0,
      block: false,
    });
    expect(parseMergeCheckConfig(mergeCheckFormPayload('0', true))).toEqual({
      delayMs: 0,
      block: true,
    });
  });
});

describe('isStorableDelayInput', () => {
  // The page refuses to store a delay unless this holds.
  it('accepts a whole number of milliseconds from none up to the longest sleep', () => {
    expect(isStorableDelayInput('0')).toBe(true);
    expect(isStorableDelayInput('5000')).toBe(true);
    expect(isStorableDelayInput(' 24000 ')).toBe(true);
  });

  it('rejects a blank, mistyped or oversized field', () => {
    expect(isStorableDelayInput('')).toBe(false);
    expect(isStorableDelayInput('5s')).toBe(false);
    expect(isStorableDelayInput('-5')).toBe(false);
    expect(isStorableDelayInput('1.5')).toBe(false);
    expect(isStorableDelayInput('24001')).toBe(false);
  });
});
