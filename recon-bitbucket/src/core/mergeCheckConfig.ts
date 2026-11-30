import type { MergeCheckConfig } from './types';
import { isRecord } from './guards';

export const DEFAULT_MERGE_CHECK_CONFIG: MergeCheckConfig = { delayMs: 0, block: false };

/**
 * The largest sleep the sweep tries. It was once expected to always answer
 * just before a 25-second deadline; the live sweep of 2026-11-30 found even
 * this 24 s exceeding the real budget ("Did not pass — The Forge function
 * encountered an error"; pass <= 20.5 s, fail >= 24.7 s of handler wall
 * time), which is the point of the sweep's last step. An earlier reading of
 * `forge lint`'s rule source put the most a merge check function may declare
 * there; a measurement the same day found `forge lint` rejecting any
 * `timeoutSeconds` on a merge check function at all, so the check runs for
 * the platform's own default. Either way, whatever cuts the sleep off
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

/**
 * The payload the page stores for its delay field and its block switch. It is
 * kept here, next to the parser that reads it, so tests can feed one to the
 * other: a form that the parser silently reads as "no delay" is how a delay
 * sweep would measure nothing while appearing to work.
 */
export function mergeCheckFormPayload(delayMsInput: string, block: boolean): Record<string, unknown> {
  return { delayMs: delayMsInput, block };
}

/**
 * Whether the page may store the delay typed in its field. A blank or mistyped
 * field would otherwise be stored as a delay of 0, and the sweep would record
 * "returns immediately" for a step that never waited. Zero is accepted: it is
 * how the check is returned to answering at once. Anything above the longest
 * sleep is refused as well, so a value the parser would silently cut down is
 * never stored as if it had been honoured.
 */
export function isStorableDelayInput(value: string): boolean {
  const trimmed = value.trim();
  return DIGITS.test(trimmed) && Number(trimmed) <= MAX_DELAY_MS;
}
