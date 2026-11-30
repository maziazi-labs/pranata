import { describe, expect, it } from 'vitest';
import { readChatOutcome } from './chatOutcome';
import type { LlmModelInfo } from './types';

const HAIKU: LlmModelInfo = {
  model: 'claude-haiku-4-5-20251001',
  status: 'active',
  class: 'haiku',
  pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 10 },
};

describe('readChatOutcome', () => {
  it('turns a usage report into credits at the model rate', () => {
    const outcome = readChatOutcome(
      {
        choices: [{ finish_reason: 'end_turn', message: { role: 'assistant', content: '{"coversTicket":true}' } }],
        usage: { input_tokens: 1_980, output_tokens: 12, total_tokens: 1_992 },
      },
      HAIKU.model,
      [HAIKU],
      1_234,
    );

    expect(outcome).toMatchObject({
      ok: true,
      model: HAIKU.model,
      usage: { inputTokens: 1_980, outputTokens: 12 },
      pricing: HAIKU.pricing,
      finishReason: 'end_turn',
      elapsedMs: 1_234,
      outputText: '{"coversTicket":true}',
    });
    expect(outcome.ok && outcome.credits?.totalCredits).toBeCloseTo(0.01992, 12);
    expect(outcome.ok && outcome.derivedUsd).toBeCloseTo(1_980 / 1e6 * 10 * 0.1 + 12 / 1e6 * 10 * 0.5, 15);
  });

  it('reports nulls, never estimates, when the platform sends no usage', () => {
    const outcome = readChatOutcome({ choices: [] }, HAIKU.model, [HAIKU], 5);

    expect(outcome).toEqual({
      ok: true,
      model: HAIKU.model,
      usage: null,
      pricing: HAIKU.pricing,
      credits: null,
      derivedUsd: null,
      finishReason: null,
      elapsedMs: 5,
      outputText: '',
    });
  });

  it('reports null credits when the model is missing from the list', () => {
    const outcome = readChatOutcome(
      { usage: { input_tokens: 10, output_tokens: 10 } },
      'claude-model-not-listed',
      [HAIKU],
      1,
    );

    expect(outcome.ok && outcome.usage).toEqual({ inputTokens: 10, outputTokens: 10 });
    expect(outcome.ok && outcome.pricing).toBeNull();
    expect(outcome.ok && outcome.credits).toBeNull();
  });

  it('reads content split into parts and truncates long output', () => {
    const outcome = readChatOutcome(
      {
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: 'a'.repeat(600) },
                { type: 'text', text: 'b' },
              ],
            },
          },
        ],
      },
      HAIKU.model,
      [HAIKU],
      0,
    );

    expect(outcome.ok && outcome.outputText.startsWith('a'.repeat(500))).toBe(true);
    expect(outcome.ok && outcome.outputText.endsWith('chars]')).toBe(true);
  });

  it('ignores a malformed usage object rather than inventing numbers', () => {
    const outcome = readChatOutcome(
      { usage: { input_tokens: '1980' }, choices: 'not-a-list' },
      HAIKU.model,
      [HAIKU],
      1,
    );

    expect(outcome.ok && outcome.usage).toBeNull();
    expect(outcome.ok && outcome.finishReason).toBeNull();
  });
});
