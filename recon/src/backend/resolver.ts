import type Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';
import { parseIssueKey, parseJson, parsePositiveInt, toErrorInfo, topLevelKeys, truncate } from '../core';
import type { CrossProductResult, RestProbeResult, TwgProbeOutcome } from '../core';
import type { ProbeInput } from './probeInput';
import { queryWorkItem } from './twg';

/**
 * The probes that cost nothing and change nothing. The one definition that
 * spends credits, `llmProbe`, lives in `./llmProbe` and is defined only on the
 * admin page's resolver, next to these.
 *
 * This is the site half of the recon. The Bitbucket half (the pull request
 * panel and its resolver, the merge check and the pull request trigger) lives
 * in `../recon-bitbucket`, because the platform rejects a manifest that
 * declares Bitbucket scopes together with site scopes ("Workspace scopes can
 * not be used with site scopes", `forge lint`, 2026-11-30). Each Forge app
 * bundles only its own directory, so nothing here can import it.
 */
export function defineSharedProbes(resolver: Resolver): void {
  resolver.define<ProbeInput, CrossProductResult>('crossProductProbe', async ({ payload }) => {
    const issueKey = parseIssueKey(payload?.issueKey);
    const pageId = parsePositiveInt(payload?.pageId);

    // Two independent reads, issued together. A product that is missing or
    // refused must show up on its own rather than hide the other.
    const [jira, confluence] = await Promise.all([
      issueKey === undefined
        ? skipped('No Jira issue key supplied.')
        : timed(() =>
            api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`),
          ),
      pageId === undefined
        ? skipped('No Confluence page id supplied.')
        : timed(() => api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`)),
    ]);
    return { jira, confluence };
  });

  resolver.define<ProbeInput, TwgProbeOutcome>('twgProbe', async ({ payload, context }) =>
    queryWorkItem(payload?.issueKey, context, payload?.cloudId),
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

function skipped(message: string): RestProbeResult {
  return {
    ok: false,
    status: null,
    elapsedMs: 0,
    chars: null,
    keys: [],
    sample: '',
    error: { name: 'Skipped', message },
  };
}
