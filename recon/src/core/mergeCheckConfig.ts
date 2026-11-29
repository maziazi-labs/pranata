import type { MergeCheckConfig } from './types';
import { isRecord } from './guards';

export const DEFAULT_MERGE_CHECK_CONFIG: MergeCheckConfig = { delayMs: 0, block: false };

/**
 * The longest sleep the probe performs. A merge check function may not exceed
 * 25 seconds (the limit `forge lint` enforces for every module except consumer
 * and scheduledTrigger), so the probe always answers just before that deadline
 * and what times out, if anything, is observable on the Bitbucket side.
 */
export const MAX_DELAY_MS = 24_000;

/** Reads stored or submitted configuration. Anything unreadable falls back to the inert default. */
export function parseMergeCheckConfig(value: unknown): MergeCheckConfig {
  if (!isRecord(value)) return DEFAULT_MERGE_CHECK_CONFIG;
  return {
    delayMs: parseDelayMs(value.delayMs),
    block: value.block === true,
  };
}

function parseDelayMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(Math.max(Math.trunc(value), 0), MAX_DELAY_MS);
}
