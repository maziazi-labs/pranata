import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AUDIT_TOOL } from './schemas';
import { buildAuditPrompt } from './prompts';
import type { BuiltPrompt } from './prompts';
import { classifyLlmError, runTool, selectModel } from './client';
import type { ModelCatalogue } from './client';
import { REASON_MODEL_BUSY, REASON_UNREADABLE_SHAPE } from './reasons';

/**
 * The stand-ins for the platform.
 *
 * The model is not re-implemented here: the test records the prompts that were
 * sent and answers with the recorded fixtures. The store is not stood in for
 * at all — the client does not touch it, and the cache lives in `audit.ts`.
 *
 * The fixtures under `__fixtures__/` are hand-written in the shape the
 * platform's own types describe; they are not a recording of a live
 * tool-calling call. That is written down in the fixture README, because a
 * test that pretends to be a recording is a test that lies about what was
 * measured.
 */
const fake = vi.hoisted(() => {
  const chatCalls: unknown[] = [];

  return {
    chatCalls,
    /** The answer the next `chat()` gives. */
    response: null as unknown,
    /** The models the next `list()` reports. */
    models: [] as unknown[],
  };
});

vi.mock('@forge/llm', () => ({
  chat: async (prompt: unknown) => {
    fake.chatCalls.push(prompt);
    return fake.response;
  },
  list: async () => {
    return { models: fake.models };
  },
}));

/** Reads a fixture from the folder next to this file. */
function readFixture(name: string): unknown {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'),
  );
  return raw;
}

const CHANGED_FILES = ['src/export/report.ts', 'src/export/timezone.ts'];

/** The prompt the Check pipeline would build for the demo ticket. */
function prompt(): BuiltPrompt {
  return buildAuditPrompt({
    issueKey: 'PROJ-114',
    acceptanceCriteria: [
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
      'The export writes one file per invoice.',
    ],
    writtenRules: [
      { title: 'Payments Architecture', rule: 'Currency conversion stays in the service layer.' },
    ],
    changedFiles: CHANGED_FILES,
    packedDiff:
      '--- a/src/export/report.ts\n+++ b/src/export/report.ts\n@@\n+const file = writeInvoice(invoice);',
    packedNote: null,
  });
}

/**
 * The models the platform reports: two active per class, one deprecated.
 *
 * The two active models of a class cost different amounts, so the choice
 * between them is a rule of the app and not an accident of the order the
 * platform happens to list them in.
 */
function catalogue(): ModelCatalogue {
  return {
    ok: true,
    models: [
      {
        model: 'claude-haiku-4-5-20251001',
        status: 'active',
        class: 'haiku',
        pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 5 },
      },
      {
        model: 'claude-haiku-5-5-20251101',
        status: 'active',
        class: 'haiku',
        pricing: { inputCreditsPerMillionTokens: 5, outputCreditsPerMillionTokens: 5 },
      },
      {
        model: 'claude-sonnet-4-5-20251001',
        status: 'active',
        class: 'sonnet',
        pricing: { inputCreditsPerMillionTokens: 20, outputCreditsPerMillionTokens: 15 },
      },
      {
        model: 'claude-sonnet-5-5-20251101',
        status: 'active',
        class: 'sonnet',
        pricing: { inputCreditsPerMillionTokens: 30, outputCreditsPerMillionTokens: 15 },
      },
      {
        model: 'claude-haiku-3-5-20241001',
        status: 'deprecated',
        class: 'haiku',
        pricing: { inputCreditsPerMillionTokens: 1, outputCreditsPerMillionTokens: 5 },
      },
    ],
  };
}

beforeEach(() => {
  fake.chatCalls.length = 0;
  fake.response = readFixture('chat-response.json');
  fake.models = catalogue().models;
});

describe('the reading of an answer', () => {
  it('does not let a parser that throws escape', async () => {
    const outcome = await runTool({
      tool: AUDIT_TOOL,
      prompt: prompt(),
      tier: 'haiku',
      parse: () => {
        throw new Error('the parser gave up');
      },
    });

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_UNREADABLE_SHAPE);
  });
});

describe('the model of a class', () => {
  it('is the cheapest active model of the class, never a deprecated one', () => {
    expect(selectModel(catalogue(), 'haiku')).toBe('claude-haiku-5-5-20251101');
    expect(selectModel(catalogue(), 'sonnet')).toBe('claude-sonnet-4-5-20251001');
  });

  it('is the documented id of the cheap class when the catalogue cannot be read', () => {
    expect(selectModel({ ok: false, models: [] }, 'haiku')).toBe('claude-haiku-4-5-20251001');
    expect(selectModel({ ok: false, models: [] }, 'sonnet')).toBeUndefined();
  });

  it('is nothing when the site has no active model of the class', () => {
    expect(selectModel({ ok: true, models: [] }, 'haiku')).toBeUndefined();
  });
});

describe('the failure of a call', () => {
  it('is read out of what the platform threw', () => {
    const failure = classifyLlmError({
      status: 429,
      code: 'RATE_LIMITED',
      traceId: 'trace-2',
      message: 'too many requests',
    });

    expect(failure.reason).toBe(REASON_MODEL_BUSY);
    expect(failure.detail).toEqual({ status: 429, platformCode: 'RATE_LIMITED', traceId: 'trace-2' });
  });

  it('is the plain sentence when the platform said nothing else', () => {
    const failure = classifyLlmError(new Error('socket hang up'));

    expect(failure.reason).toContain("Couldn't check this one");
    expect(failure.detail).toEqual({});
  });
});
