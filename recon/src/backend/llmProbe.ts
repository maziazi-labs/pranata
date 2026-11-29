import type Resolver from '@forge/resolver';
import { chat, list } from '@forge/llm';
import {
  buildAuditPrompt,
  clampMaxOutputTokens,
  clampPromptChars,
  FALLBACK_MODEL,
  parseModelList,
  readChatOutcome,
  selectModel,
  toErrorInfo,
} from '../core';
import type { ChatOutcome, ModelListOutcome, ProbeRequest } from '../core';
import type { LlmProbeResult } from '../core';
import type { ProbeInput } from './probeInput';

/**
 * The only definition that spends credits. It is defined on the admin page's
 * own resolver function and on nothing else, so the pull request panel, which
 * everyone who can see the pull request can open, has no way to reach it.
 *
 * It deliberately skips the cache lookup the product's rule R4 requires,
 * because measuring one real call is its whole purpose.
 */
export function defineLlmProbe(resolver: Resolver): void {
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
      return { ok: false, list: listOutcome, requested, error: unavailableModel(payload?.model) };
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
}

function unavailableModel(requested: unknown) {
  const id = typeof requested === 'string' ? requested.trim() : '';
  return {
    name: 'ModelUnavailable',
    message:
      id === ''
        ? 'list() reports no active Haiku model, and no model id was supplied.'
        : `list() does not report "${id}" as active.`,
  };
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
