import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { actionScope, auditCacheKey } from '../data/kvsStore';
import type { WriteScope } from '../data/kvsStore';
import { AUDIT_TOOL } from './schemas';
import { buildAuditPrompt } from './prompts';
import { auditDiff, selectModel } from './client';
import type { ModelCatalogue } from './client';

/**
 * The stand-ins for the platform.
 *
 * The model is not re-implemented here: the test records the prompts that were
 * sent and answers with the recorded fixtures, and the store is a map with
 * the two failures that matter — a store that cannot be reached and a store
 * that refuses a write.
 *
 * The fixtures under `__fixtures__/` are hand-written in the shape the
 * platform's own types describe; they are not a recording of a live
 * tool-calling call. That is written down in the fixture README, because a
 * test that pretends to be a recording is a test that lies about what was
 * measured.
 */
const fake = vi.hoisted(() => {
  const chatCalls: unknown[] = [];
  const setCalls: { key: string; value: unknown; options: unknown }[] = [];
  const store = new Map<string, unknown>();
  const switches = {
    chatFails: false,
    listFails: false,
    getFails: false,
    setFails: false,
  };

  return {
    chatCalls,
    setCalls,
    store,
    switches,
    /** The answer the next `chat()` gives. */
    response: null as unknown,
    /** The models the next `list()` reports. */
    models: [] as unknown[],
  };
});

vi.mock('@forge/llm', () => ({
  chat: async (prompt: unknown) => {
    fake.chatCalls.push(prompt);
    if (fake.switches.chatFails) {
      throw new Error('the model could not be reached');
    }
    return fake.response;
  },
  list: async () => {
    if (fake.switches.listFails) {
      throw new Error('the catalogue could not be read');
    }
    return { models: fake.models };
  },
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get(key: string) {
      if (fake.switches.getFails) {
        throw new Error('the store cannot be reached');
      }
      return fake.store.get(key);
    },
    async set(key: string, value: unknown, options?: unknown) {
      if (fake.switches.setFails) {
        throw new Error('the store refused the value');
      }
      fake.store.set(key, value);
      fake.setCalls.push({ key, value, options });
    },
    async delete(key: string) {
      fake.store.delete(key);
    },
  },
}));

/** Reads a fixture from the folder next to this file. */
function readFixture(name: string): unknown {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'),
  );
  return raw;
}

const DIFF_HASH = 'a'.repeat(64);
const CONTEXT_DIGEST = 'b'.repeat(64);

const CHANGED_FILES = ['src/export/report.ts', 'src/export/timezone.ts'];

/**
 * The scope a write of the cache is made under.
 *
 * The store only accepts a scope it handed out itself, so the test takes one
 * the same way a person pressing a button does.
 */
function scope(): WriteScope {
  return actionScope({ payload: { actionId: 'run-check' } });
}

/** The prompt the Check pipeline would build for the demo ticket. */
function prompt() {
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

/** The request the Check pipeline would make. */
function request() {
  return {
    diffHash: DIFF_HASH,
    contextDigest: CONTEXT_DIGEST,
    changedFiles: CHANGED_FILES,
    prompt: prompt(),
    scope: scope(),
  };
}

/** The models the platform reports: one active per class, one deprecated. */
function catalogue(): ModelCatalogue {
  return {
    ok: true,
    models: [
      {
        model: 'claude-haiku-4-5-20251001',
        status: 'active',
        class: 'haiku',
        pricing: { inputCreditsPerMillionTokens: 1, outputCreditsPerMillionTokens: 5 },
      },
      {
        model: 'claude-sonnet-4-5-20251001',
        status: 'active',
        class: 'sonnet',
        pricing: { inputCreditsPerMillionTokens: 3, outputCreditsPerMillionTokens: 15 },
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
  fake.setCalls.length = 0;
  fake.store.clear();
  fake.switches.chatFails = false;
  fake.switches.listFails = false;
  fake.switches.getFails = false;
  fake.switches.setFails = false;
  fake.response = readFixture('chat-response.json');
  fake.models = catalogue().models;
});

describe('the reasoning layer', () => {
  it('answers the audit and stores it under the hash of the diff and the context', async () => {
    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;

    expect(outcome.value.coveredCriteria).toHaveLength(1);
    expect(outcome.value.coveredCriteria[0]?.criterion).toBe(
      'The export writes one file per invoice.',
    );
    expect(outcome.value.uncoveredCriteria).toHaveLength(2);
    expect(outcome.model).toBe('claude-haiku-4-5-20251001');
    expect(outcome.fromCache).toBe(false);
    expect(outcome.cached).toBe(true);

    expect(fake.setCalls).toHaveLength(1);
    expect(fake.setCalls[0]?.key).toBe(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST));
  });

  it('asks the model to fill the tool, and never sends temperature or top_p', async () => {
    await auditDiff(request());

    expect(fake.chatCalls).toHaveLength(1);
    const sent = fake.chatCalls[0] as {
      model: string;
      tools: { function: { name: string } }[];
      tool_choice: { type: string; function: { name: string } };
      temperature?: unknown;
      top_p?: unknown;
      messages: { role: string; content: string }[];
    };

    expect(sent.model).toBe('claude-haiku-4-5-20251001');
    expect(sent.tools.map((tool) => tool.function.name)).toEqual([AUDIT_TOOL.function.name]);
    expect(sent.tool_choice).toEqual({
      type: 'function',
      function: { name: AUDIT_TOOL.function.name },
    });
    expect(sent.temperature).toBeUndefined();
    expect(sent.top_p).toBeUndefined();
    expect(sent.messages.map((message) => message.role)).toEqual(['system', 'user']);
  });

  it('answers from the cache without asking the model at all', async () => {
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: readFixture('audit-answer.json'),
      writtenAt: Date.now(),
    });

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.fromCache).toBe(true);
    expect(outcome.model).toBeNull();
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('drops a file the diff did not change, and the finding that had nothing else left', async () => {
    fake.response = readFixture('chat-response-hallucinated.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;

    expect(outcome.value.coveredCriteria).toHaveLength(1);
    expect(outcome.value.coveredCriteria[0]?.files).toEqual(['src/export/report.ts']);
    expect(outcome.value.contradictions).toHaveLength(0);
    expect(outcome.grounding?.droppedPaths).toContain('src/export/legacy/old-report.ts');
    expect(outcome.grounding?.droppedPaths).toContain('src/billing/invoice.ts');
    expect(outcome.grounding?.droppedFindings).toBe(1);
  });

  it('says it could not check this one when the model cannot be reached', async () => {
    fake.switches.chatFails = true;

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toContain("Couldn't check this one");
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says it could not check this one when the model answers in a shape it cannot read', async () => {
    fake.response = readFixture('chat-response-malformed.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toContain("Couldn't check this one");
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says it could not check this one when the model answered in prose', async () => {
    fake.response = readFixture('chat-response-without-tool-call.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says it could not check this one when the answer cache cannot be read', async () => {
    fake.switches.getFails = true;

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toContain("Couldn't check this one");
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('never sends a context that does not fit the budget of one call', async () => {
    const big = buildAuditPrompt({
      issueKey: 'PROJ-114',
      acceptanceCriteria: ['A criterion.'],
      writtenRules: [],
      changedFiles: CHANGED_FILES,
      packedDiff: 'x'.repeat(60_000),
      packedNote: null,
    });

    const outcome = await auditDiff({ ...request(), prompt: big });

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toContain('did not fit the model budget');
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('answers a tool call whose arguments arrived as a JSON string', async () => {
    fake.response = readFixture('chat-response-string-arguments.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.value.coveredCriteria).toHaveLength(1);
  });

  it('keeps the answer when the cache refuses the write', async () => {
    fake.switches.setFails = true;

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.cached).toBe(false);
    expect(outcome.value.coveredCriteria).toHaveLength(1);
  });
});

describe('the model of a class', () => {
  it('is the active model of the class, never a deprecated one', () => {
    expect(selectModel(catalogue(), 'haiku')).toBe('claude-haiku-4-5-20251001');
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
