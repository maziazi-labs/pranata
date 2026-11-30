import type { ProbeError } from './types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reduces anything a call may throw to plain data the page can display. */
export function toErrorInfo(error: unknown): ProbeError {
  if (error instanceof Error) {
    const info: ProbeError = { name: error.name, message: error.message };
    const context = (error as { context?: unknown }).context;
    if (isRecord(context) && typeof context.responseText === 'string') {
      info.responseText = truncate(context.responseText);
    }
    return info;
  }
  if (typeof error === 'string') {
    return { name: 'string', message: error };
  }
  return { name: 'unknown', message: safeStringify(error) };
}

/** JSON text for any value; something that cannot be serialised degrades to its string form instead of throwing. */
export function safeStringify(value: unknown, space = 0): string {
  try {
    return JSON.stringify(value, null, space) ?? String(value);
  } catch {
    return String(value);
  }
}

export function truncate(text: string, max = 1500): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [+${text.length - max} chars]`;
}

/** Top-level keys of a JSON body, so a payload's shape can be recorded without keeping its content. */
export function topLevelKeys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value).sort() : [];
}

/** Parses a response body; a body that is not JSON reads as null rather than throwing. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const POSITIVE_INT = /^\d+$/;

/** Accepts a positive integer given as a number or as digits; anything else, including `12abc`, is rejected. */
export function parsePositiveInt(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && POSITIVE_INT.test(value.trim())
        ? Number(value)
        : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * The site id used inside an ARI. It is inserted into GraphQL query text, so only
 * a conservative character set is accepted; anything else fails closed.
 */
const CLOUD_ID_PATTERN = /^[a-zA-Z0-9-]{8,64}$/;

export function parseCloudId(value: unknown): string | undefined {
  return typeof value === 'string' && CLOUD_ID_PATTERN.test(value) ? value : undefined;
}

/**
 * One path segment of a Bitbucket route: a workspace or a repository slug. The
 * `route` template inserts a path parameter without encoding it, so only this
 * conservative character set is accepted. A segment that URL normalisation
 * would remove (`.` or `..`) is refused outright, and a UUID in the curly
 * braces Bitbucket wraps them in does not match, so it reads as absent.
 */
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

export function parseRepoSegment(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '.' || trimmed === '..') return undefined;
  return REPO_SEGMENT_PATTERN.test(trimmed) ? trimmed : undefined;
}
