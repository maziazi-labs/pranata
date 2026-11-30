import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';
import { parseJson, toErrorInfo, topLevelKeys, truncate } from '../core';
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
  return timed(() =>
    api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}/${repoSlug}/pullrequests/${prId}`),
  );
}

/** Runs one REST read and reduces the outcome to status, size, shape and a sample, or to the error. */
async function timed(call: () => Promise<APIResponse>): Promise<RestProbeResult> {
  const startedAt = Date.now();
  try {
    const response = await call();
    const text = await response.text();
    const base = {
      status: response.status,
      elapsedMs: Date.now() - startedAt,
      chars: text.length,
      keys: topLevelKeys(parseJson(text)),
      sample: truncate(text),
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
