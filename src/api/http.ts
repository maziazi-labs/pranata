/**
 * The boundary every external read in `src/api/` goes through.
 *
 * An external read has two kinds of failure, and a caller has to tell them
 * apart: the platform answered and the answer says no (403, 404), or the
 * answer never arrived (the network, the platform, a body that cannot be
 * read). The first is a fact about the site; the second is a fact about the
 * moment. Both are reported as a **code**, never as a sentence: the sentences
 * the product says are written down once, in `src/llm/reasons.ts` and in the
 * module that owns the check, and the caller picks the one that fits.
 *
 * Nothing here throws. A read that fails is a value, and a value the caller
 * has to handle — an error that escapes a boundary is a stack trace in a
 * panel.
 */

import type { APIResponse } from '@forge/api';

/** What a read of an external API ended in. */
export type ApiFailureCode =
  /** The platform answered 404: there is no such thing here. */
  | 'not_found'
  /** The platform answered 403: the app may not read this. */
  | 'forbidden'
  /** The platform answered 5xx: the platform had a bad day. */
  | 'server'
  /** The call never arrived, or the answer could not be fetched at all. */
  | 'unreachable'
  /** The answer arrived in a shape this client cannot read. */
  | 'unreadable';

/** Why a read of an external API did not produce a value. */
export interface ApiFailure {
  /** What happened, in a shape a caller can branch on. */
  code: ApiFailureCode;
  /** The status the platform answered with, when it answered at all. */
  status: number | null;
}

/** What a read of an external API produced. */
export type ApiResult<T> =
  /** The read worked and the value is the answer. */
  | { ok: true; value: T }
  /** The read did not work, and the failure says why. */
  | { ok: false; failure: ApiFailure };

/**
 * Reads a body of text.
 *
 * The body is read as text and never as parsed JSON here: a body that is not
 * JSON is a body that cannot be read, and the client that asked for JSON
 * wants to say so itself.
 *
 * @param call the call to make
 * @returns the body, or the reason there is none
 */
export async function readText(call: () => Promise<APIResponse>): Promise<ApiResult<string>> {
  let response: APIResponse;
  try {
    response = await call();
  } catch {
    // The call never arrived. The platform said nothing, so there is no
    // status to report.
    return { ok: false, failure: { code: 'unreachable', status: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: failureOfStatus(response.status) };
  }

  try {
    return { ok: true, value: await response.text() };
  } catch {
    // The status was fine but the body could not be fetched: the answer is
    // there and unreadable, which is not the same as no answer.
    return { ok: false, failure: { code: 'unreadable', status: response.status } };
  }
}

/**
 * Reads a body of JSON.
 *
 * The body is parsed from the text, and the result is `unknown` rather than
 * `any`: the shape of the answer is the client's business, not the reader's.
 *
 * @param call the call to make
 * @returns the parsed body, or the reason there is none
 */
export async function readJson(call: () => Promise<APIResponse>): Promise<ApiResult<unknown>> {
  const text = await readText(call);
  if (!text.ok) return text;

  try {
    return { ok: true, value: JSON.parse(text.value) as unknown };
  } catch {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }
}

/**
 * What a status says about a read.
 *
 * @param status the status the platform answered with
 * @returns the failure the status means
 */
export function failureOfStatus(status: number): ApiFailure {
  if (status === 404) return { code: 'not_found', status };
  if (status === 403) return { code: 'forbidden', status };
  if (status >= 500) return { code: 'server', status };
  return { code: 'unreachable', status };
}

/**
 * Whether a value is an object with keys.
 *
 * The boundary readers use it to walk a body without trusting it: an array
 * is an object in JavaScript, and a body that is an array where an object
 * was expected has to be refused rather than read.
 *
 * @param value the value to look at
 * @returns whether the value is a record
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a string out of a body.
 *
 * @param value the value to read
 * @returns the string, or `null` when the value is not one
 */
export function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Reads a number out of a body.
 *
 * @param value the value to read
 * @returns the number, or `null` when the value is not one
 */
export function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Reads a nested object out of a body.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not one
 */
export function readRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/**
 * Reads a list out of a body.
 *
 * @param value the value to read
 * @returns the list, or an empty list when the value is not one
 */
export function readList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Reads a path segment that goes into a URL.
 *
 * `route` writes a parameter into the path as it is, so a segment with a
 * slash in it would change the path that is called. A segment that is not
 * one plain word is refused here rather than sent.
 *
 * @param value the segment to check
 * @returns the segment, or `null` when it cannot go into a path
 */
export function safeSegment(value: string): string | null {
  if (value.length === 0 || value.length > 128) return null;
  if (!/^[A-Za-z0-9._~-]+$/.test(value)) return null;
  // `route` refuses a segment that walks up the path, and it refuses it by
  // throwing — so a segment that walks up the path is refused here, where a
  // refusal is a value and not an exception.
  if (value.includes('..')) return null;
  return value;
}
