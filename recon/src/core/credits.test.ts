import { describe, expect, it } from 'vitest';
import { creditsFor, PUBLISHED_USD_PER_CREDIT, usdFor } from './credits';

describe('creditsFor', () => {
  // Rates as published on the Forge LLMs pricing page: Haiku 4.5 uses 10 credits per 1M tokens.
  const haiku = { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 10 };

  it('converts tokens to credits at the per-million rate', () => {
    const credits = creditsFor({ inputTokens: 2_000_000, outputTokens: 1_000_000 }, haiku);

    expect(credits.inputCredits).toBeCloseTo(20, 10);
    expect(credits.outputCredits).toBeCloseTo(10, 10);
    expect(credits.totalCredits).toBeCloseTo(30, 10);
  });

  it('keeps a ~2k-token Haiku call in the thousandths of a credit', () => {
    const credits = creditsFor({ inputTokens: 2_000, outputTokens: 200 }, haiku);

    expect(credits.inputCredits).toBeCloseTo(0.02, 12);
    expect(credits.outputCredits).toBeCloseTo(0.002, 12);
    expect(credits.totalCredits).toBeCloseTo(0.022, 12);
  });

  it('bills input and output at their own rates when they differ', () => {
    const credits = creditsFor(
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 50 },
    );

    expect(credits.inputCredits).toBeCloseTo(10, 10);
    expect(credits.outputCredits).toBeCloseTo(50, 10);
  });
});

describe('usdFor', () => {
  it('applies the published input and output billing rates separately', () => {
    const usd = usdFor({ inputCredits: 75, outputCredits: 20, totalCredits: 95 });

    expect(PUBLISHED_USD_PER_CREDIT).toEqual({ input: 0.1, output: 0.5 });
    expect(usd).toBeCloseTo(17.5, 10);
  });

  it('accepts other billing rates', () => {
    const usd = usdFor({ inputCredits: 1, outputCredits: 1, totalCredits: 2 }, { input: 1, output: 2 });

    expect(usd).toBeCloseTo(3, 10);
  });
});
