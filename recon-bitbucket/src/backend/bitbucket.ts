import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';
import { parseJson, summarizePayload, toErrorInfo, topLevelKeys, truncate } from '../core';
import type { RestProbeResult } from '../core';

/**
 * Reads one pull request from the Bitbucket API as the app, and reduces the
 * outcome to the shape the site half's cross-product probe records: status,
 * elapsed time, size, top-level keys and a truncated sample, or the error.
 * It never throws.
 *
 * The three inputs reach this function already validated, because `route`
 * inserts a path parameter without encoding it; the resolver refuses anything
 * else before any call is made.
 */
export async function readPullRequest(
  workspace: string,
  repoSlug: string,
  prId: number,
): Promise<RestProbeResult> {
  return timed(
    () =>
      api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}/${repoSlug}/pullrequests/${prId}`),
    objectShape,
  );
}

/**
 * Reads the diff of one pull request as the app.
 *
 * The published OpenAPI spec documents this endpoint as a 302 redirect to the
 * repository-level diff, whose answer is a raw diff, so what comes back is
 * recorded rather than assumed: the reader reports the shape it meets, whether
 * that is a list, a paginated object, a raw diff or an error body.
 */
export async function readPullRequestDiff(
  workspace: string,
  repoSlug: string,
  prId: number,
): Promise<RestProbeResult> {
  return timed(
    () =>
      api
        .asApp()
        .requestBitbucket(
          route`/2.0/repositories/${workspace}/${repoSlug}/pullrequests/${prId}/diff`,
        ),
    payloadShape,
  );
}

/**
 * Reads the diffstat of one pull request as the app. The spec documents this
 * endpoint as a 302 redirect to the repository-level diffstat, whose answer is
 * a paginated object, so the reader reports whichever shape arrives.
 */
export async function readPullRequestDiffstat(
  workspace: string,
  repoSlug: string,
  prId: number,
): Promise<RestProbeResult> {
  return timed(
    () =>
      api
        .asApp()
        .requestBitbucket(
          route`/2.0/repositories/${workspace}/${repoSlug}/pullrequests/${prId}/diffstat`,
        ),
    payloadShape,
  );
}

/**
 * How the pull request body is read: its top-level keys and a truncated
 * sample of the text, which is what that read has always recorded. The kind
 * is measured by the same reader, so the result says what the body was.
 */
function objectShape(text: string): BodyShape {
  return {
    keys: topLevelKeys(parseJson(text)),
    sample: truncate(text),
    kind: summarizePayload(text).kind,
  };
}

/**
 * How any body is read: what it turned out to be, which keys it carries, and
 * a sample of its structure. The shape is measured, never assumed.
 */
function payloadShape(text: string): BodyShape {
  const summary = summarizePayload(text);
  return {
    keys: summary.keys,
    sample: summary.sample,
    kind: summary.kind,
    ...(summary.envelopeKeys === undefined ? {} : { envelopeKeys: summary.envelopeKeys }),
    ...(summary.envelopeNumbers === undefined ? {} : { envelopeNumbers: summary.envelopeNumbers }),
    ...(summary.envelopeHasNext === undefined ? {} : { envelopeHasNext: summary.envelopeHasNext }),
    ...(summary.entries === undefined ? {} : { entries: summary.entries }),
    ...(summary.entriesFrom === undefined ? {} : { entriesFrom: summary.entriesFrom }),
    ...(summary.entryKeys === undefined ? {} : { entryKeys: summary.entryKeys }),
  };
}

/** What a body contributes to the recorded outcome. */
interface BodyShape {
  keys: string[];
  sample: string;
  /** What the body was; absent only when no body was read at all. */
  kind?: RestProbeResult['kind'];
  /** The top-level keys of the object that carried the list, when there was one. */
  envelopeKeys?: string[];
  /** The numbers the envelope of a paginated body carries. */
  envelopeNumbers?: Record<string, number>;
  /** Whether the envelope carries a link to the next page. */
  envelopeHasNext?: boolean;
  /** How many entries the list held; absent when the body held no list. */
  entries?: number;
  /** Which list the entry count came from. */
  entriesFrom?: RestProbeResult['entriesFrom'];
  /** The key set of each inspected entry. */
  entryKeys?: string[][];
}

/** Runs one REST read and reduces the outcome to status, size, shape and a sample, or to the error. */
async function timed(
  call: () => Promise<APIResponse>,
  read: (text: string) => BodyShape,
): Promise<RestProbeResult> {
  const startedAt = Date.now();
  try {
    const response = await call();
    const text = await response.text();
    const shape = read(text);
    const contentType = response.headers.get('content-type');
    const base = {
      status: response.status,
      elapsedMs: Date.now() - startedAt,
      chars: text.length,
      kind: shape.kind ?? null,
      keys: shape.keys,
      sample: shape.sample,
      ...(contentType === null ? {} : { contentType }),
      ...(shape.envelopeKeys === undefined ? {} : { envelopeKeys: shape.envelopeKeys }),
      ...(shape.envelopeNumbers === undefined ? {} : { envelopeNumbers: shape.envelopeNumbers }),
      ...(shape.envelopeHasNext === undefined ? {} : { envelopeHasNext: shape.envelopeHasNext }),
      ...(shape.entries === undefined ? {} : { entries: shape.entries }),
      ...(shape.entriesFrom === undefined ? {} : { entriesFrom: shape.entriesFrom }),
      ...(shape.entryKeys === undefined ? {} : { entryKeys: shape.entryKeys }),
    };
    return response.ok
      ? { ok: true, ...base }
      : { ok: false, ...base, error: { name: 'HttpError', message: `HTTP ${response.status}` } };
  } catch (error) {
    return {
      ok: false,
      status: null,
      elapsedMs: Date.now() - startedAt,
      chars: null,
      kind: null,
      keys: [],
      sample: '',
      error: toErrorInfo(error),
    };
  }
}
