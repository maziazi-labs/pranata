import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  actionScope,
  auditCacheKey,
  CACHE_TTL_MS,
  cutOffMarkerKey,
  eventScope,
  pressScope,
} from '../data/kvsStore';
import type { WriteScope } from '../data/kvsStore';
import { CHAR_PER_TOKEN, DEFAULT_TOKEN_BUDGET, estimateTokens } from '../core/contextPacker';
import { AUDIT_TOOL } from './schemas';
import { buildAuditPrompt } from './prompts';
import type { BuiltPrompt } from './prompts';
import { auditDiff, classifyLlmError, readCachedAudit, runTool, selectModel } from './client';
import type { ModelCatalogue } from './client';
import {
  REASON_AI_NOT_ENABLED,
  REASON_CUT_OFF,
  REASON_MODEL_BUSY,
  REASON_MODEL_UNREACHABLE,
  REASON_NO_CHANGED_FILES,
  REASON_NO_MODEL,
  REASON_OUT_OF_CREDITS,
  REASON_UNREADABLE_SHAPE,
} from './reasons';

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
    /** What the next `chat()` throws, when it throws. */
    chatError: null as unknown,
    /** The models the next `list()` reports. */
    models: [] as unknown[],
  };
});

vi.mock('@forge/llm', () => ({
  chat: async (prompt: unknown) => {
    fake.chatCalls.push(prompt);
    if (fake.chatError !== null) {
      throw fake.chatError;
    }
    return fake.response;
  },
  list: async () => {
    if (fake.switches.listFails) {
      throw {
        status: 503,
        code: 'CATALOGUE_UNREADABLE',
        message: 'the catalogue could not be read',
      };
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

/** What the store holds under the audit key. */
interface StoredAudit {
  kind: string;
  audit: { coveredCriteria: unknown[]; mixedIntent: { couldNotTell: boolean } };
  droppedPaths: string[];
  droppedFindings: number;
  movedCoverage: number;
  lostMixedClaim: boolean;
}

/**
 * The scope a run from a pull request event is made under.
 *
 * The store only accepts a scope it handed out itself, so the test takes one
 * the same way an event handler does.
 */
function scope(): WriteScope {
  return eventScope({
    eventType: 'avi:bitbucket:created:pullrequest',
    repository: { uuid: '{repo-uuid}' },
    pullrequest: { id: 2 },
  });
}

/**
 * The scope a run a person asked for is made under.
 */
function manualScope(): WriteScope {
  return actionScope({ payload: { actionId: 'run-check' } });
}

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

/**
 * A prompt whose request costs exactly the number of tokens asked for.
 *
 * The tool schema and the system message are fixed, so the size of the
 * context is what is moved to reach the number.
 *
 * @param total the tokens the whole request may cost
 * @returns the prompt
 */
function promptOfSize(total: number): BuiltPrompt {
  const base = buildAuditPrompt({
    issueKey: 'PROJ-114',
    acceptanceCriteria: [
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
      'The export writes one file per invoice.',
    ],
    writtenRules: [],
    changedFiles: CHANGED_FILES,
    packedDiff: '',
    packedNote: null,
  });
  const wanted =
    total - estimateTokens(JSON.stringify(AUDIT_TOOL)) - estimateTokens(base.system);
  let padding = 0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const built = buildAuditPrompt({
      issueKey: 'PROJ-114',
      acceptanceCriteria: [
        "The export respects the user's timezone.",
        'Currency conversion stays in the service layer.',
        'The export writes one file per invoice.',
      ],
      writtenRules: [],
      changedFiles: CHANGED_FILES,
      packedDiff: 'x'.repeat(padding),
      packedNote: null,
    });
    const tokens = estimateTokens(built.user);
    if (tokens === wanted) {
      return built;
    }
    padding = Math.max(0, padding + (wanted - tokens) * CHAR_PER_TOKEN);
  }
  throw new Error('the prompt of the wanted size could not be built');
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
  fake.setCalls.length = 0;
  fake.store.clear();
  fake.switches.listFails = false;
  fake.switches.getFails = false;
  fake.switches.setFails = false;
  fake.chatError = null;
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
    expect(outcome.model).toBe('claude-haiku-5-5-20251101');
    expect(outcome.fromCache).toBe(false);
    expect(outcome.cached).toBe(true);

    expect(fake.setCalls).toHaveLength(1);
    expect(fake.setCalls[0]?.key).toBe(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST));
  });

  it('stores the counts of what the grounding gate took out, beside the answer', async () => {
    fake.response = readFixture('chat-response-hallucinated.json');

    await auditDiff(request());

    expect(fake.setCalls).toHaveLength(1);
    const stored = (fake.setCalls[0]?.value as { value: StoredAudit }).value;
    expect(stored.kind).toBe('answered');
    expect(stored.droppedPaths).toContain('src/export/legacy/old-report.ts');
    expect(stored.droppedFindings).toBe(1);
    expect(stored.audit.coveredCriteria).toHaveLength(1);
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

    expect(sent.model).toBe('claude-haiku-5-5-20251101');
    expect(sent.tools.map((tool) => tool.function.name)).toEqual([AUDIT_TOOL.function.name]);
    expect(sent.tool_choice).toEqual({
      type: 'function',
      function: { name: AUDIT_TOOL.function.name },
    });
    expect(sent.temperature).toBeUndefined();
    expect(sent.top_p).toBeUndefined();
    expect(sent.messages.map((message) => message.role)).toEqual(['system', 'user']);
  });

  it('asks the model for the stronger class when the job needs it', async () => {
    const outcome = await auditDiff({ ...request(), tier: 'sonnet' });

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.model).toBe('claude-sonnet-4-5-20251001');
  });

  it('answers from the cache without asking the model at all', async () => {
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: {
        kind: 'answered',
        audit: readFixture('audit-answer.json'),
        droppedPaths: [],
        droppedFindings: 0,
        movedCoverage: 0,
        lostMixedClaim: false,
      },
      writtenAt: Date.now(),
    });

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.fromCache).toBe(true);
    expect(outcome.model).toBeNull();
    expect(outcome.grounding?.droppedFindings).toBe(0);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('answers a press from the cache without asking the model at all', async () => {
    // A person asking for a check of a diff that has not changed is not a
    // credit: the answer is in the cache, and the press reads it there.
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: {
        kind: 'answered',
        audit: readFixture('audit-answer.json'),
        droppedPaths: [],
        droppedFindings: 0,
        movedCoverage: 0,
        lostMixedClaim: false,
      },
      writtenAt: Date.now(),
    });

    const outcome = await auditDiff({
      ...request(),
      scope: pressScope({ payload: { panelAction: 'runCheck' } }),
    });

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.fromCache).toBe(true);
    expect(outcome.model).toBeNull();
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('asks the model again when the cached answer is of a shape it cannot read', async () => {
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: {
        kind: 'answered',
        audit: { coveredCriteria: [] },
        droppedPaths: [],
        droppedFindings: 0,
        movedCoverage: 0,
        lostMixedClaim: false,
      },
      writtenAt: Date.now(),
    });

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.fromCache).toBe(false);
    expect(fake.chatCalls).toHaveLength(1);
    expect(fake.setCalls).toHaveLength(1);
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
    fake.chatError = new Error('the model could not be reached');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toContain("Couldn't check this one");
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says the AI is not enabled when that is what the platform said', async () => {
    fake.chatError = { status: 400, code: 'FORGE_API_ERROR', message: 'the llm module is not enabled for this app' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_AI_NOT_ENABLED);
    expect(outcome.detail?.status).toBe(400);
  });

  it('says the model ran out of credits when that is what the platform said', async () => {
    fake.chatError = { status: 402, code: 'QUOTA_EXCEEDED', traceId: 'trace-1', message: 'quota exceeded' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_OUT_OF_CREDITS);
    expect(outcome.detail?.traceId).toBe('trace-1');
  });

  it('says the model is busy when that is what the platform said', async () => {
    fake.chatError = { status: 429, message: 'too many requests' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_MODEL_BUSY);
  });

  it('says the model ran out of credits when the message says so, whatever the status is', async () => {
    fake.chatError = { status: 403, message: 'the monthly quota of this app is used up' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_OUT_OF_CREDITS);
  });

  it('says the model is busy when the message says so, whatever the status is', async () => {
    fake.chatError = { status: 503, message: 'too many requests right now' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_MODEL_BUSY);
  });

  it('does not read a failure about credentials as a failure about credits', async () => {
    fake.chatError = { status: 401, message: 'the credentials of this app are not valid' };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_MODEL_UNREACHABLE);
  });

  it('says the answer was cut off when the platform stopped at the cap', async () => {
    fake.response = readFixture('chat-response-max-tokens.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_CUT_OFF);
    expect(outcome.code).toBe('cut_off');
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
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_UNREADABLE_SHAPE);
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says it could not check this one when the model called another tool', async () => {
    fake.response = readFixture('chat-response-wrong-tool.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_UNREADABLE_SHAPE);
    expect(fake.setCalls).toHaveLength(0);
  });

  it('says the answer was cut off when the model ran out of room', async () => {
    fake.response = readFixture('chat-response-truncated.json');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_CUT_OFF);
    expect(outcome.code).toBe('cut_off');
  });

  it('does not pay for the same cut-off answer again, and marks the cut-off under a key of its own', async () => {
    fake.response = readFixture('chat-response-truncated.json');

    await auditDiff(request());

    expect(fake.setCalls).toHaveLength(1);
    expect(fake.setCalls[0]?.key).toBe(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST));
    expect(fake.store.has(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST))).toBe(false);

    fake.chatCalls.length = 0;
    const second = await auditDiff(request());

    expect(second.kind).toBe('unknown');
    if (second.kind !== 'unknown') return;
    expect(second.reason).toBe(REASON_CUT_OFF);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('asks again when a person asks, even with a fresh marker of a cut-off there', async () => {
    fake.response = readFixture('chat-response-truncated.json');
    await auditDiff(request());

    fake.chatCalls.length = 0;
    fake.response = readFixture('chat-response.json');
    const manual = await auditDiff({ ...request(), scope: manualScope() });

    expect(manual.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('asks again when the panel is pressed, even with a fresh marker of a cut-off there', async () => {
    // The marker saves a call for the events. A press is a person asking,
    // and the person is not held back by the marker.
    fake.response = readFixture('chat-response-truncated.json');
    await auditDiff(request());

    fake.chatCalls.length = 0;
    fake.response = readFixture('chat-response.json');
    const pressed = await auditDiff({
      ...request(),
      scope: pressScope({ payload: { panelAction: 'runCheck' } }),
    });

    expect(pressed.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('asks again when the marker of a cut-off is older than an hour', async () => {
    fake.response = readFixture('chat-response-truncated.json');
    await auditDiff(request());

    const key = cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST);
    const stored = fake.store.get(key) as { writtenAt: number };
    fake.store.set(key, { ...stored, writtenAt: stored.writtenAt - 2 * 60 * 60 * 1000 });

    fake.chatCalls.length = 0;
    fake.response = readFixture('chat-response.json');
    const again = await auditDiff(request());

    expect(again.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('says the answer was cut off on the stronger class as well, and marks it', async () => {
    fake.response = readFixture('chat-response-truncated.json');

    const outcome = await auditDiff({ ...request(), tier: 'sonnet' });

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_CUT_OFF);
    expect(outcome.code).toBe('cut_off');
    expect(fake.setCalls[0]?.key).toBe(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST));
  });

  it('holds an event off with a marker a person wrote, and the person is not held off', async () => {
    fake.response = readFixture('chat-response-truncated.json');
    await auditDiff({ ...request(), scope: manualScope() });

    expect(fake.store.has(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST))).toBe(true);

    fake.chatCalls.length = 0;
    const event = await auditDiff(request());

    expect(event.kind).toBe('unknown');
    if (event.kind !== 'unknown') return;
    expect(event.reason).toBe(REASON_CUT_OFF);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('refuses a request that does not fit before it reads the marker of a cut-off', async () => {
    fake.store.set(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: { cutOff: true },
      writtenAt: Date.now(),
    });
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
    // The request cannot be sent at all, so it is refused whatever the
    // marker says: the marker saves a call, and this call is not made.
    expect(outcome.code).toBe('out_of_budget');
    expect(outcome.reason).toContain('did not fit the model budget');
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('asks again when the marker of a cut-off cannot be read', async () => {
    // The store holds something that is not a marker. A marker that cannot
    // be read is not a marker that is not there: the run asks the model,
    // because the marker only ever saves a call.
    fake.store.set(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST), 'not a marker');

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('asks again when the marker of a cut-off has no moment written on it', async () => {
    fake.store.set(cutOffMarkerKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: { cutOff: true },
    });

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('says it could not check this one when the platform sent no answer at all', async () => {
    fake.response = undefined;

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_UNREADABLE_SHAPE);
  });

  it('says it could not check this one when the platform sent no choice at all', async () => {
    fake.response = { choices: [] };

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_UNREADABLE_SHAPE);
  });

  it('says it could not check this one when the catalogue holds an entry it cannot read', async () => {
    fake.models = [null, { model: 'claude-haiku-5-5-20251101' }];

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_NO_MODEL);
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('skips the entries of the catalogue it cannot read, and uses the one it can', async () => {
    fake.models = [
      null,
      { model: 'claude-haiku-5-5-20251101', status: 'active', class: 'haiku' },
      {
        model: 'claude-haiku-4-5-20251001',
        status: 'active',
        class: 'haiku',
        pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 5 },
      },
    ];

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.model).toBe('claude-haiku-4-5-20251001');
  });

  it('falls back to the documented model when the catalogue cannot be read, and says what failed', async () => {
    fake.switches.listFails = true;

    const outcome = await auditDiff(request());

    expect(outcome.kind).toBe('answered');
    if (outcome.kind !== 'answered') return;
    expect(outcome.model).toBe('claude-haiku-4-5-20251001');
    expect(outcome.detail?.status).toBe(503);
    expect(outcome.detail?.platformCode).toBe('CATALOGUE_UNREADABLE');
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

  it('sends a request that costs exactly the budget of one call', async () => {
    const outcome = await auditDiff({ ...request(), prompt: promptOfSize(DEFAULT_TOKEN_BUDGET) });

    expect(outcome.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(1);
  });

  it('never sends a request that costs one token over the budget of one call', async () => {
    const outcome = await auditDiff({ ...request(), prompt: promptOfSize(DEFAULT_TOKEN_BUDGET + 1) });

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

  it('does not spend a call when the pull request changed no files', async () => {
    const outcome = await auditDiff({ ...request(), changedFiles: [] });

    expect(outcome.kind).toBe('unknown');
    if (outcome.kind !== 'unknown') return;
    expect(outcome.reason).toBe(REASON_NO_CHANGED_FILES);
    expect(fake.chatCalls).toHaveLength(0);
    expect(fake.setCalls).toHaveLength(0);
  });
});

describe('the reading of an answer', () => {
  it('keeps the "could not tell" of a mixed-intent answer through the cache', async () => {
    const answer = readFixture('audit-answer.json') as {
      mixedIntent: Record<string, unknown>;
    };
    answer.mixedIntent = {
      mixed: true,
      reason: 'The diff is a bugfix and a refactor.',
      files: ['src/other/thing.ts'],
    };
    fake.response = { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ function: { name: 'submit_pr_audit', arguments: answer } }] } }] };

    await auditDiff(request());

    const stored = (fake.setCalls[0]?.value as { value: StoredAudit }).value;
    expect(stored.audit.mixedIntent.couldNotTell).toBe(true);
    expect(stored.lostMixedClaim).toBe(true);

    fake.chatCalls.length = 0;
    const second = await auditDiff(request());

    expect(second.kind).toBe('answered');
    if (second.kind !== 'answered') return;
    expect(second.value.mixedIntent.couldNotTell).toBe(true);
    expect(fake.chatCalls).toHaveLength(0);
  });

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

describe('the reading of the cache alone', () => {
  it('reads the answer that is there, and asks nothing', async () => {
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: {
        kind: 'answered',
        audit: readFixture('audit-answer.json'),
        droppedPaths: [],
        droppedFindings: 0,
        movedCoverage: 0,
        lostMixedClaim: false,
      },
      writtenAt: Date.now(),
    });

    const read = await readCachedAudit({
      diffHash: DIFF_HASH,
      contextDigest: CONTEXT_DIGEST,
      now: Date.now(),
    });

    expect(read.kind).toBe('answered');
    expect(fake.chatCalls).toHaveLength(0);
  });

  it('judges the entry with the clock of the caller', async () => {
    // The run has one clock: the entry is fresh or stale for the clock the
    // caller gives, and not for the wall clock.
    const writtenAt = Date.now();
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: {
        kind: 'answered',
        audit: readFixture('audit-answer.json'),
        droppedPaths: [],
        droppedFindings: 0,
        movedCoverage: 0,
        lostMixedClaim: false,
      },
      writtenAt,
    });

    const fresh = await readCachedAudit({
      diffHash: DIFF_HASH,
      contextDigest: CONTEXT_DIGEST,
      now: writtenAt + 1_000,
    });
    expect(fresh.kind).toBe('answered');

    const stale = await readCachedAudit({
      diffHash: DIFF_HASH,
      contextDigest: CONTEXT_DIGEST,
      now: writtenAt + CACHE_TTL_MS + 1_000,
    });
    expect(stale.kind).toBe('missing');
  });

  it('says that the cache could not be read', async () => {
    fake.switches.getFails = true;

    const read = await readCachedAudit({
      diffHash: DIFF_HASH,
      contextDigest: CONTEXT_DIGEST,
      now: Date.now(),
    });

    expect(read.kind).toBe('unreadable');
  });

  it('says that the cache holds something that cannot be read', async () => {
    fake.store.set(auditCacheKey(DIFF_HASH, CONTEXT_DIGEST), {
      value: { verdict: 'hold' },
      writtenAt: Date.now(),
    });

    const read = await readCachedAudit({
      diffHash: DIFF_HASH,
      contextDigest: CONTEXT_DIGEST,
      now: Date.now(),
    });

    expect(read.kind).toBe('unreadable');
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
