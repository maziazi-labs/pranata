import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { chat, list } from '@forge/llm';
import { kvs } from '@forge/kvs';
import {
  buildAuditPrompt,
  clampMaxOutputTokens,
  clampPromptChars,
  FALLBACK_MODEL,
  parseCapturedPrEvent,
  parseIssueKey,
  parseJson,
  parseMergeCheckConfig,
  parseModelList,
  parsePositiveInt,
  parseRepoFullName,
  readChatOutcome,
  readSiteId,
  selectModel,
  toErrorInfo,
  topLevelKeys,
  truncate,
} from '../core';
import type { APIResponse } from '@forge/api';
import type {
  CapturedPrEvent,
  ChatOutcome,
  CrossProductResult,
  LlmProbeResult,
  MergeCheckConfig,
  ModelListOutcome,
  ProbeRequest,
  RestProbeResult,
  TwgResult,
} from '../core';
import { LAST_PR_EVENT_KEY, MERGE_CHECK_CONFIG_KEY } from './keys';
import { queryWorkItem } from './twg';

/** Every field is untrusted; the interface only documents what the page sends. */
interface ProbeInput {
  issueKey?: unknown;
  cloudId?: unknown;
  repoFullName?: unknown;
  prId?: unknown;
  pageId?: unknown;
  model?: unknown;
  promptChars?: unknown;
  maxOutputTokens?: unknown;
  delayMs?: unknown;
  block?: unknown;
}

const resolver = new Resolver();

resolver.define<ProbeInput, LlmProbeResult>('llmProbe', async ({ payload }) => {
  const requested: ProbeRequest = {
    promptChars: clampPromptChars(payload?.promptChars),
    maxOutputTokens: clampMaxOutputTokens(payload?.maxOutputTokens),
  };

  const listOutcome = await listModels();
  const models = listOutcome.ok ? listOutcome.models : [];

  // When `list()` cannot be read, the documented Haiku id is still tried so the chat() error is on record.
  const model = listOutcome.ok ? selectModel(models, payload?.model) : FALLBACK_MODEL;
  if (model === undefined) {
    return { ok: false, list: listOutcome, requested };
  }

  const prompt = buildAuditPrompt(requested.promptChars);
  const startedAt = Date.now();
  try {
    const response = await chat({
      model,
      max_completion_tokens: requested.maxOutputTokens,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
    });
    const outcome: ChatOutcome = readChatOutcome(response, model, models, Date.now() - startedAt);
    return { ok: true, list: listOutcome, chat: outcome, requested };
  } catch (error) {
    const failed: ChatOutcome = {
      ok: false,
      model,
      elapsedMs: Date.now() - startedAt,
      error: toErrorInfo(error),
    };
    return { ok: false, list: listOutcome, chat: failed, requested };
  }
});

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
  queryWorkItem(payload?.issueKey, readSiteId(context), payload?.cloudId),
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

/**
 * Reads model metadata rather than prompting a model, so it shows whether the
 * llm module works on this site at all. A failure is returned, not thrown, so
 * that a chat() attempt can still be made and its own error recorded.
 */
async function listModels(): Promise<ModelListOutcome> {
  try {
    return { ok: true, models: parseModelList(await list()) };
  } catch (error) {
    return { ok: false, error: toErrorInfo(error) };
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

export const handler = resolver.getDefinitions();
