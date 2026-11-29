import { describe, expect, it } from 'vitest';
import { DEFAULT_MERGE_CHECK_CONFIG, MAX_DELAY_MS, parseMergeCheckConfig } from './mergeCheckConfig';

describe('parseMergeCheckConfig', () => {
  it('is inert by default and for anything unreadable', () => {
    expect(DEFAULT_MERGE_CHECK_CONFIG).toEqual({ delayMs: 0, block: false });
    expect(parseMergeCheckConfig(undefined)).toEqual(DEFAULT_MERGE_CHECK_CONFIG);
    expect(parseMergeCheckConfig('block')).toEqual(DEFAULT_MERGE_CHECK_CONFIG);
    expect(parseMergeCheckConfig({ delayMs: '5000', block: 'yes' })).toEqual({
      delayMs: 0,
      block: false,
    });
  });

  it('reads a stored configuration', () => {
    expect(parseMergeCheckConfig({ delayMs: 5_000, block: true })).toEqual({
      delayMs: 5_000,
      block: true,
    });
  });

  it('never sleeps past the merge check deadline', () => {
    expect(MAX_DELAY_MS).toBeLessThan(25_000);
    expect(parseMergeCheckConfig({ delayMs: 600_000 }).delayMs).toBe(MAX_DELAY_MS);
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
