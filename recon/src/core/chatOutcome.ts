import { creditsFor, usdFor } from './credits';
import { isRecord, truncate } from './guards';
import type { ChatOutcome, LlmModelInfo, TokenUsage } from './types';

/** The parts of the `chat()` response the probe reads, described structurally so this file stays free of @forge/*. */
export interface ChatResponseShape {
  choices?: unknown;
  usage?: unknown;
}

const OUTPUT_PREVIEW_CHARS = 500;

/**
 * Validates the platform's response into the outcome the page shows. A field
 * the platform did not send becomes null; it is never filled with an estimate.
 */
export function readChatOutcome(
  response: ChatResponseShape,
  model: string,
  models: readonly LlmModelInfo[],
  elapsedMs: number,
): ChatOutcome {
  const usage = readUsage(response.usage);
  const pricing = models.find((entry) => entry.model === model)?.pricing ?? null;
  const credits = usage !== null && pricing !== null ? creditsFor(usage, pricing) : null;
  const choice = Array.isArray(response.choices) ? response.choices[0] : undefined;
  return {
    ok: true,
    model,
    usage,
    pricing,
    credits,
    derivedUsd: credits !== null ? usdFor(credits) : null,
    finishReason: isRecord(choice) && typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    elapsedMs,
    outputText: truncate(readOutputText(choice), OUTPUT_PREVIEW_CHARS),
  };
}

function readUsage(value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null;
  const { input_tokens: input, output_tokens: output } = value;
  if (typeof input !== 'number' || typeof output !== 'number') return null;
  return { inputTokens: input, outputTokens: output };
}

function readOutputText(choice: unknown): string {
  if (!isRecord(choice) || !isRecord(choice.message)) return '';
  const { content } = choice.message;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}
