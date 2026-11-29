import type { MergeCheckConfig } from './types';
import { isRecord } from './guards';

export const DEFAULT_MERGE_CHECK_CONFIG: MergeCheckConfig = { delayMs: 0, block: false };

/**
 * The longest sleep the probe performs. `forge lint` lets a merge check
 * function declare at most 25 seconds (read from its rule source; consumer
 * and scheduledTrigger functions may go higher, and webtrigger up to 55), so
 * the probe always answers just before that deadline and whatever cuts it off
 * earlier is observable on the Bitbucket side.
 */
export const MAX_DELAY_MS = 24_000;

const DIGITS = /^\d+$/;

/** Reads stored or submitted configuration. Anything unreadable falls back to the inert default. */
export function parseMergeCheckConfig(value: unknown): MergeCheckConfig {
  if (!isRecord(value)) return DEFAULT_MERGE_CHECK_CONFIG;
  return {
    delayMs: parseDelayMs(value.delayMs),
    block: value.block === true,
  };
}

/** The delay reaches the backend as typed text from the page, or as a number from storage; both are accepted. */
function parseDelayMs(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && DIGITS.test(value.trim())
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(Math.max(Math.trunc(parsed), 0), MAX_DELAY_MS);
}

export type MergeCheckPreset = 'pass' | 'block' | 'delayed';

/**
 * The payload the page sends for one of its three merge check buttons. It is
 * kept here, next to the parser that reads it, so tests can feed one to the
 * other: a preset that the parser silently reads as "no delay" is how a delay
 * sweep would measure nothing while appearing to work.
 */
export function mergeCheckConfigPayload(
  preset: MergeCheckPreset,
  delayMsInput: string,
): Record<string, unknown> {
  switch (preset) {
    case 'pass':
      return { block: false };
    case 'block':
      return { block: true };
    case 'delayed':
      return { delayMs: delayMsInput, block: false };
  }
}

/**
 * Whether the delayed preset may be sent at all. A blank or mistyped field
 * would otherwise be stored as a delay of 0, and the sweep would record
 * "returns immediately" for a step that never waited.
 */
export function isUsableDelayInput(value: string): boolean {
  const trimmed = value.trim();
  return DIGITS.test(trimmed) && Number(trimmed) > 0 && Number(trimmed) <= MAX_DELAY_MS;
}
