import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  parseCapturedPrEvent,
  parseIssueKey,
  parseJson,
  parseMergeCheckConfig,
  parsePositiveInt,
  parseRepoFullName,
  toErrorInfo,
  topLevelKeys,
  truncate,
} from '../core';
import type {
  CapturedPrEvent,
  CrossProductResult,
  MergeCheckConfig,
  RestProbeResult,
  TwgResult,
} from '../core';
import { LAST_PR_EVENT_KEY, MERGE_CHECK_CONFIG_KEY } from './keys';
import type { ProbeInput } from './probeInput';
import { queryWorkItem } from './twg';

/**
 * The probes that cost nothing and change nothing outside two KVS keys. They
 * are defined on both resolver functions. The one definition that spends
 * credits, `llmProbe`, lives in `./llmProbe` and is defined only on the admin
 * page's resolver, so the pull request panel cannot reach it.
 */
export function defineSharedProbes(resolver: Resolver): void {
  resolver.define<ProbeInput, CrossProductResult>('crossProductProbe', async ({ payload }) => {
    const issueKey = parseIssueKey(payload?.issueKey);
    const repo = parseRepoFullName(payload?.repoFullName);
    const prId = parsePositiveInt(payload?.prId);
    const pageId = parsePositiveInt(payload?.pageId);

    // Three independent reads, issued together. A product that is missing or
    // refused must show up on its own rather than hide the other two.
    const [jira, bitbucket, confluence] = await Promise.all([
      issueKey === undefined
        ? skipped('No Jira issue key supplied.')
        : timed(() =>
            api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`),
          ),
      repo === undefined || prId === undefined
        ? skipped('No repository (workspace/repo-slug) or pull request id supplied.')
        : timed(() =>
            api
              .asApp()
              .requestBitbucket(
                route`/2.0/repositories/${repo.workspace}/${repo.repoSlug}/pullrequests/${prId}/diffstat`,
              ),
          ),
      pageId === undefined
        ? skipped('No Confluence page id supplied.')
        : timed(() => api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`)),
    ]);
    return { jira, bitbucket, confluence };
  });

  resolver.define<ProbeInput, TwgResult>('twgProbe', async ({ payload, context }) =>
    queryWorkItem(payload?.issueKey, context, payload?.cloudId),
  );

  resolver.define<undefined, MergeCheckConfig>('getMergeCheckConfig', async () =>
    parseMergeCheckConfig(await kvs.get(MERGE_CHECK_CONFIG_KEY)),
  );

  resolver.define<ProbeInput, MergeCheckConfig>('setMergeCheckConfig', async ({ payload }) => {
    const config = parseMergeCheckConfig({ delayMs: payload?.delayMs, block: payload?.block });
    await kvs.set(MERGE_CHECK_CONFIG_KEY, config);
    return config;
  });

  resolver.define<undefined, CapturedPrEvent | null>('getCapturedPrEvent', async () =>
    parseCapturedPrEvent(await kvs.get(LAST_PR_EVENT_KEY)),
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

/** The resolver of the pull request panel. It has no definition that spends credits. */
const resolver = new Resolver();
defineSharedProbes(resolver);
export const handler = resolver.getDefinitions();
