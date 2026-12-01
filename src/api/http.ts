/**
 * The boundary every external read in `src/api/` goes through.
 *
 * An external read has two kinds of failure, and a caller has to tell them
 * apart: the platform answered and the answer says no (403, 404, 400), or
 * the answer never arrived (the network, the platform, a body that cannot be
 * read). The first is a fact about the site; the second is a fact about the
 * moment. Both are reported as a **code**, never as a sentence: the sentences
 * the product says are written down once, in `src/llm/reasons.ts` and in the
 * module that owns the check, and the caller picks the one that fits.
 *
 * Nothing here throws. A read that fails is a value, and a value the caller
 * has to handle — an error that escapes a boundary is a stack trace in a
 * panel.
 *
 * Every answer carries the **status** the platform answered with, on the
 * success as well as on the failure: a body that arrived and could not be
 * read is a different thing from a body that never arrived, and only the
 * status tells the two apart in the logs.
 */

import type { APIResponse } from '@forge/api';

/** What a read of an external API ended in. */
export type ApiFailureCode =
  /** The platform answered 404: there is no such thing here. */
  | 'not_found'
  /** The platform answered 401 or 403: the app may not read this. */
  | 'forbidden'
  /** The platform answered 400 or 422: it refused the request as it was sent. */
  | 'refused'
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
  | { ok: true; value: T; status: number }
  /** The read did not work, and the failure says why. */
  | { ok: false; failure: ApiFailure };

/** The body of an answer, and the status it came with. */
interface ApiBody {
  /** The body, as text. */
  text: string;
  /** The status the platform answered with. */
  status: number;
}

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
  const body = await readBody(call);
  if (!body.ok) return body;
  return { ok: true, value: body.value.text, status: body.value.status };
}

/**
 * Reads a body of JSON.
 *
 * The body is parsed from the text, and the result is `unknown` rather than
 * `any`: the shape of the answer is the client's business, not the reader's.
 *
 * The **guard** is what the client says the answer has to look like. An
 * answer that does not look like it is refused here — with the status, so
 * the cause is in the logs — rather than handed on as an empty value.
 *
 * @param call the call to make
 * @param guard what the answer has to look like, when the client knows
 * @returns the parsed body, or the reason there is none
 */
export async function readJson(
  call: () => Promise<APIResponse>,
  guard?: (value: unknown) => boolean,
): Promise<ApiResult<unknown>> {
  const body = await readBody(call);
  if (!body.ok) return body;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.value.text) as unknown;
  } catch {
    return { ok: false, failure: { code: 'unreadable', status: body.value.status } };
  }

  if (guard !== undefined && !guard(parsed)) {
    return { ok: false, failure: { code: 'unreadable', status: body.value.status } };
  }

  return { ok: true, value: parsed, status: body.value.status };
}

/**
 * Reads the body of an answer.
 *
 * @param call the call to make
 * @returns the body and the status, or the reason there is none
 */
async function readBody(call: () => Promise<APIResponse>): Promise<ApiResult<ApiBody>> {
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
    return {
      ok: true,
      value: { text: await response.text(), status: response.status },
      status: response.status,
    };
  } catch {
    // The status was fine but the body could not be fetched: the answer is
    // there and unreadable, which is not the same as no answer.
    return { ok: false, failure: { code: 'unreadable', status: response.status } };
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
  if (status === 403 || status === 401) return { code: 'forbidden', status };
  if (status === 400 || status === 422) return { code: 'refused', status };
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
 * A value that is not a list is `null` and not an empty list: a list that
 * could not be read and a list that holds nothing are two different things,
 * and a caller that may not tell them apart draws the wrong conclusion.
 *
 * @param value the value to read
 * @returns the list, or `null` when the value is not one
 */
export function readArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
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

/**
 * Whether a name the platform reported can go into a path.
 *
 * The names of a repository tree come from the site: a folder may be called
 * `my folder`, `@scope` or `a(b)`. Those names are written into the path
 * **encoded**, so they can be asked for. A name that walks up the path or
 * carries a character that ends the path is refused, because `route` refuses
 * it too — by throwing, which is not a thing that happens at a boundary.
 *
 * @param name the name to check
 * @returns whether the name can go into a path
 */
export function isPathName(name: string): boolean {
  if (name.length === 0 || name.length > 128) return false;
  if (name.includes('..')) return false;
  if (/[\\/]/.test(name)) return false;
  if (name.includes('?') || name.includes('#')) return false;
  return true;
}
