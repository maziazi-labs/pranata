import type { CreditTotals, ModelPricing, TokenUsage } from './types';

/**
 * Credit billing rates as published on the Forge LLMs pricing page (read 2026-11-30).
 * Input and output credits are priced differently, so they are never summed before conversion.
 */
export const PUBLISHED_USD_PER_CREDIT: { input: number; output: number } = { input: 0.1, output: 0.5 };

/** Tokens to credits, using the per-model rate the platform returns from `list()`. */
export function creditsFor(usage: TokenUsage, pricing: ModelPricing): CreditTotals {
  const inputCredits = (usage.inputTokens / 1_000_000) * pricing.inputCreditsPerMillionTokens;
  const outputCredits = (usage.outputTokens / 1_000_000) * pricing.outputCreditsPerMillionTokens;
  return { inputCredits, outputCredits, totalCredits: inputCredits + outputCredits };
}

/** A conversion of credits at the published rates. It is arithmetic, not a measurement. */
export function usdFor(
  credits: CreditTotals,
  rates: { input: number; output: number } = PUBLISHED_USD_PER_CREDIT,
): number {
  return credits.inputCredits * rates.input + credits.outputCredits * rates.output;
}
