import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';
import { parseJson, summarizeArrayPayload, toErrorInfo, topLevelKeys, truncate } from '../core';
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
 * Reads the diff of one pull request as the app. The endpoint answers with an
 * array of per-file entries, so what is recorded is that array's shape: how
 * many entries it holds, which keys an entry carries, and the first entry as
 * text. The patch text itself is not kept — it is measured in kilobytes, and
 * the plan needs the fields a client reads, not the content.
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
    arrayShape,
  );
}

/** Reads the diffstat of one pull request as the app; an array of per-file counters. */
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
    arrayShape,
  );
}

/** How a body is read: its top-level keys and a truncated sample of the text. */
function objectShape(text: string): BodyShape {
  return { keys: topLevelKeys(parseJson(text)), sample: truncate(text) };
}

/** How an array-shaped body is read: how many entries, which keys, and the first entry. */
function arrayShape(text: string): BodyShape {
  const shape = summarizeArrayPayload(parseJson(text));
  return { keys: shape.keys, sample: shape.sample, entries: shape.entries };
}

/** What a body contributes to the recorded outcome. */
interface BodyShape {
  keys: string[];
  sample: string;
  /** Present only when the body was an array. */
  entries?: number;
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
    const base = {
      status: response.status,
      elapsedMs: Date.now() - startedAt,
      chars: text.length,
      keys: shape.keys,
      sample: shape.sample,
      ...(shape.entries === undefined ? {} : { entries: shape.entries }),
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
      keys: [],
      sample: '',
      error: toErrorInfo(error),
    };
  }
}
