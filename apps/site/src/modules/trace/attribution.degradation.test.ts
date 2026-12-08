import { beforeEach, describe, expect, it, vi } from 'vitest';

import { attributeBug } from './attribution';
import type { AttributionCandidate } from '../../../../../src/data/ownershipRepo';
import {
  REASON_AI_NOT_ENABLED,
  REASON_MODEL_UNREACHABLE,
} from '../../../../../src/llm/reasons';

/**
 * The attribution of a bug on a site without Rovo.
 *
 * The attribution is the one place of the site app that asks the model a
 * question, and the site app owes the same thing to a reader as the pull
 * request app does: an AI that is not there is an `unknown` that says why,
 * and never a silent pass and never a crash.
 *
 * This file is a **sibling** of `attribution.test.ts` and not a part of it:
 * that file stands in for `runTool` — the door to the model — and a stand-in
 * for the door cannot prove what the platform says when the model is off.
 * Here the door is the real one and only the platform is stood in for, so
 * the sentence the product reads is the one the platform's own error
 * produced.
 */

/**
 * The platform.
 *
 * The model is the only thing outside the app that the attribution talks to,
 * and the store is the module the data layer is built on. The model refuses
 * the call in the way the platform refuses it when the module is off on this
 * site.
 */
const platform = vi.hoisted(() => ({
  /** What the platform throws when the call is refused. */
  chatError: null as unknown,
  /** What the platform throws when the catalogue is read. */
  listError: null as unknown,
  /** The models the platform offers. */
  models: [] as unknown[],
}));

vi.mock('@forge/sql', () => ({
  sql: {},
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: async () => {
    if (platform.chatError !== null) throw platform.chatError;
    return {};
  },
  list: async () => {
    if (platform.listError !== null) throw platform.listError;
    return { models: platform.models };
  },
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get() {
      return undefined;
    },
    async set() {
      return undefined;
    },
    async delete() {
      return undefined;
    },
  },
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/** The models the platform offers, when it offers any. */
const CATALOGUE = [
  {
    model: 'claude-haiku-4-5-20251001',
    status: 'active',
    class: 'haiku',
    pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 5 },
  },
];

/** A candidate pull request, as the Trace index holds it. */
function candidate(overrides: Partial<AttributionCandidate> = {}): AttributionCandidate {
  return {
    prKey: 'repo-uuid-1:42',
    authorId: 'account-author',
    reviewerId: null,
    jiraKeys: ['PROJ-114'],
    mergedAt: '2026-12-01T10:00:00.000Z',
    summary: 'PROJ-114: the export writes one file per invoice',
    ...overrides,
  };
}

/** The bug the attribution is asked about. */
function report(candidates: AttributionCandidate[] = [candidate()]): {
  issueKey: string;
  title: string;
  description: string;
  candidates: AttributionCandidate[];
} {
  return {
    issueKey: 'PROJ-114',
    title: 'The export writes one file too many',
    description: 'Every invoice writes a second file.',
    candidates,
  };
}

beforeEach(() => {
  platform.chatError = null;
  platform.listError = null;
  platform.models = CATALOGUE;
});

describe('a site without Rovo', () => {
  it('says that the AI is not enabled and names no pull request as the cause', async () => {
    // The platform refuses the call because the module is off on this site.
    platform.chatError = {
      status: 400,
      code: 'FORGE_API_ERROR',
      message: 'the llm module is not enabled for this app',
    };

    const result = await attributeBug(report());

    // Nothing is named as the cause: a guess that is dressed as the verdict
    // of the model is worse than no verdict (R9).
    expect(result.outcome).toBe('unknown');
    expect(result.cause).toBeNull();
    expect(result.ranking).toEqual([]);
    expect(result.source).toBeNull();

    // The degradation is `unknown` and it carries the sentence the platform
    // earned — never a pass, and never a crash.
    expect(result.degradations).toHaveLength(1);
    expect(result.degradations[0]?.status).toBe('unknown');
    expect(result.degradations[0]?.reason).toContain(REASON_AI_NOT_ENABLED);
  });

  it('says that the model could not be reached when the catalogue cannot be read either', async () => {
    // The catalogue is refused too, so the app does not even know which
    // model it would have asked.
    platform.listError = { status: 503, message: 'the catalogue could not be read' };
    platform.chatError = { status: 503, message: 'the model could not be reached' };

    const result = await attributeBug(report());

    expect(result.outcome).toBe('unknown');
    expect(result.cause).toBeNull();
    expect(result.degradations).toHaveLength(1);
    expect(result.degradations[0]?.status).toBe('unknown');
    expect(result.degradations[0]?.reason).toContain(REASON_MODEL_UNREACHABLE);
  });

  it('names no pull request when there is no candidate to name', async () => {
    // The model is not asked at all: there is nothing it could name.
    const result = await attributeBug(report([]));

    expect(result.outcome).toBe('unknown');
    expect(result.cause).toBeNull();
    expect(result.degradations).toHaveLength(1);
    expect(result.degradations[0]?.status).toBe('unknown');
  });
});
