import { describe, expect, it } from 'vitest';
import {
  buildAuditPrompt,
  clampMaxOutputTokens,
  clampPromptChars,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_PROMPT_CHARS,
  FALLBACK_MODEL,
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_CHARS,
  MIN_PROMPT_CHARS,
  parseModelList,
  selectModel,
  SYSTEM_PROMPT,
} from './prompt';

const ACTIVE = {
  haiku: { model: FALLBACK_MODEL, status: 'active', class: 'haiku', pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 10 } },
  sonnet: { model: 'claude-sonnet-4-6', status: 'active', class: 'sonnet', pricing: { inputCreditsPerMillionTokens: 30, outputCreditsPerMillionTokens: 30 } },
  retired: { model: 'claude-sonnet-4-5-20250929', status: 'deprecated', class: 'sonnet', pricing: { inputCreditsPerMillionTokens: 30, outputCreditsPerMillionTokens: 30 } },
};

describe('buildAuditPrompt', () => {
  it('reaches the requested size without running more than one line past it', () => {
    const { user } = buildAuditPrompt(7_000);

    expect(user.length).toBeGreaterThanOrEqual(7_000);
    expect(user.length).toBeLessThan(7_000 + 120);
  });

  it('is identical for the same size on every run', () => {
    expect(buildAuditPrompt(7_000)).toEqual(buildAuditPrompt(7_000));
  });

  it('grows with the requested size', () => {
    expect(buildAuditPrompt(7_000).user).not.toBe(buildAuditPrompt(7_100).user);
    expect(buildAuditPrompt(7_100).user.length).toBeGreaterThan(buildAuditPrompt(7_000).user.length);
  });

  it('contains only synthetic content and ends on a complete line', () => {
    const { system, user } = buildAuditPrompt(2_000);
    const lastLine = user.split('\n').at(-1) ?? '';

    expect(system).toBe(SYSTEM_PROMPT);
    expect(user.startsWith('Ticket PROJ-1:')).toBe(true);
    expect(user).not.toMatch(/import\s|https?:\/\//);
    expect(lastLine).toMatch(/^(--- a\/|\+\+\+ b\/|[+-]\s)/);
  });

  it('still emits the ticket when the size is already met by the header', () => {
    const { user } = buildAuditPrompt(1);

    expect(user.split('\n')).toHaveLength(6);
  });
});

describe('size limits', () => {
  it('keeps the prompt inside the range the probe will pay for', () => {
    expect(clampPromptChars(undefined)).toBe(DEFAULT_PROMPT_CHARS);
    expect(clampPromptChars('abc')).toBe(DEFAULT_PROMPT_CHARS);
    expect(clampPromptChars(100)).toBe(MIN_PROMPT_CHARS);
    expect(clampPromptChars(999_999)).toBe(MAX_PROMPT_CHARS);
    expect(clampPromptChars('8500')).toBe(8_500);
    expect(clampPromptChars(7_777.9)).toBe(7_777);
  });

  it('keeps the output cap between one token and the ceiling', () => {
    expect(clampMaxOutputTokens(undefined)).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
    expect(clampMaxOutputTokens(0)).toBe(1);
    expect(clampMaxOutputTokens(5_000)).toBe(MAX_OUTPUT_TOKENS);
    expect(clampMaxOutputTokens('64')).toBe(64);
  });
});

describe('selectModel', () => {
  const models = Object.values(ACTIVE);

  it('uses the requested model when it is active', () => {
    expect(selectModel(models, 'claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
    expect(selectModel(models, ' claude-sonnet-4-6 ')).toBe('claude-sonnet-4-6');
  });

  it('refuses a model that is unknown or no longer active', () => {
    expect(selectModel(models, 'claude-opus-9')).toBeUndefined();
    expect(selectModel(models, ACTIVE.retired.model)).toBeUndefined();
  });

  it('falls back to the first active Haiku', () => {
    expect(selectModel(models, undefined)).toBe(ACTIVE.haiku.model);
    expect(selectModel([ACTIVE.sonnet], undefined)).toBeUndefined();
    expect(selectModel([], undefined)).toBeUndefined();
  });
});

describe('parseModelList', () => {
  it('reads well-formed entries and drops malformed ones', () => {
    const parsed = parseModelList({
      models: [
        ACTIVE.haiku,
        { model: 'no-status', class: 'haiku', pricing: { inputCreditsPerMillionTokens: 1, outputCreditsPerMillionTokens: 1 } },
        { model: 'no-pricing', status: 'active', class: 'haiku' },
        { model: 'bad-pricing', status: 'active', class: 'haiku', pricing: { inputCreditsPerMillionTokens: '1' } },
        'not-an-object',
      ],
    });

    expect(parsed).toEqual([ACTIVE.haiku]);
  });

  it('returns an empty list for a body of the wrong shape', () => {
    expect(parseModelList(undefined)).toEqual([]);
    expect(parseModelList({ models: 'claude' })).toEqual([]);
    expect(parseModelList([])).toEqual([]);
  });
});
