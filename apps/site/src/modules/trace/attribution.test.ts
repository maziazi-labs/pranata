import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  REASON_ATTRIBUTION_DROPPED,
  REASON_ATTRIBUTION_FALLBACK,
  REASON_ATTRIBUTION_MODEL_UNAVAILABLE,
  REASON_ATTRIBUTION_NO_CANDIDATES,
  attributeBug,
  buildBugRankingPrompt,
  extractBugScope,
  fallbackRanking,
  groundBugRanking,
  parseBugRanking,
} from './attribution';
import type { AttributionCandidate } from '../../../../../src/data/ownershipRepo';
import { requestCost } from '../../../../../src/llm/client';
import { DEFAULT_TOKEN_BUDGET } from '../../../../../src/core/contextPacker';
import { BUG_RANKING_TOOL } from '../../../../../src/llm/schemas';

/**
 * The stand-ins of the boundary.
 *
 * The model is the only thing outside the app that the attribution talks
 * to, and it is stood in for: the answer it gives is prepared by the test.
 * The store of the app is not stood in for here — the attribution does not
 * touch it — but the module of the data layer is imported by the rule of
 * the module prefix, so the engine is stood in for.
 */
vi.mock('@forge/sql', () => ({
  sql: {},
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: async () => ({}),
  list: async () => [],
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get() {
      return undefined;
    },
    async set() {
      return undefined;
    },
  },
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/** What the model answered, and what it was asked. */
const model = vi.hoisted(() => ({
  answers: [] as unknown[],
  answer: null as unknown,
}));

vi.mock('../../../../../src/llm/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/llm/client');
  return {
    ...actual,
    runTool: async (request: unknown) => {
      model.answers.push(request);
      return model.answer;
    },
  };
});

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

/** What the model answered. */
function answered(candidates: unknown[], summary = 'The export wrote one file too many.') {
  return {
    kind: 'answered',
    value: { candidates, summary },
    model: 'claude-haiku-4-5',
    fromCache: false,
    cached: false,
    grounding: null,
  };
}

/** The model could not be reached. */
function unreachable() {
  return {
    kind: 'unknown',
    reason: "Couldn't check this one — the model could not be reached.",
    code: 'unreachable',
  };
}

beforeEach(() => {
  model.answers = [];
  model.answer = unreachable();
});

describe('the ranking the model submitted', () => {
  it('refuses an answer that is not an object', () => {
    const parsed = parseBugRanking('a ranking');

    expect(parsed.ok).toBe(false);
  });

  it('refuses an answer without a summary', () => {
    const parsed = parseBugRanking({ candidates: [] });

    expect(parsed.ok).toBe(false);
  });

  it('refuses an answer whose summary is empty', () => {
    const parsed = parseBugRanking({ candidates: [], summary: '   ' });

    expect(parsed.ok).toBe(false);
  });

  it('refuses an answer without candidates', () => {
    const parsed = parseBugRanking({ summary: 'The export wrote one file too many.' });

    expect(parsed.ok).toBe(false);
  });

  it('refuses a candidate without a key, a confidence or a reason', () => {
    const parsed = parseBugRanking({
      candidates: [{ prKey: 'repo-uuid-1:42', confidence: 'high' }],
      summary: 'The export wrote one file too many.',
    });

    expect(parsed.ok).toBe(false);
  });

  it('refuses a confidence that is not one of the three', () => {
    const parsed = parseBugRanking({
      candidates: [
        { prKey: 'repo-uuid-1:42', confidence: 'certain', reason: 'It wrote the file.' },
      ],
      summary: 'The export wrote one file too many.',
    });

    expect(parsed.ok).toBe(false);
  });

  it('reads the ranking', () => {
    const parsed = parseBugRanking({
      candidates: [
        { prKey: 'repo-uuid-1:42', confidence: 'high', reason: 'It wrote the file.' },
      ],
      summary: 'The export wrote one file too many.',
    });

    expect(parsed).toEqual({
      ok: true,
      value: {
        candidates: [
          { prKey: 'repo-uuid-1:42', confidence: 'high', reason: 'It wrote the file.' },
        ],
        summary: 'The export wrote one file too many.',
      },
    });
  });
});

describe('the grounding of the ranking', () => {
  it('drops a pull request that is not a candidate', () => {
    const grounded = groundBugRanking(
      {
        candidates: [
          { prKey: 'repo-uuid-1:42', confidence: 'high', reason: 'It wrote the file.' },
          { prKey: 'repo-uuid-1:99', confidence: 'high', reason: 'It did not.' },
        ],
        summary: 'The export wrote one file too many.',
      },
      [candidate()],
    );

    expect(grounded.ranking.map((entry) => entry.prKey)).toEqual(['repo-uuid-1:42']);
    expect(grounded.dropped).toEqual(['repo-uuid-1:99']);
  });

  it('keeps the order the model gave', () => {
    const grounded = groundBugRanking(
      {
        candidates: [
          { prKey: 'repo-uuid-1:7', confidence: 'high', reason: 'It wrote the file.' },
          { prKey: 'repo-uuid-1:42', confidence: 'low', reason: 'It touched the file.' },
        ],
        summary: 'The export wrote one file too many.',
      },
      [candidate(), candidate({ prKey: 'repo-uuid-1:7' })],
    );

    expect(grounded.ranking.map((entry) => entry.prKey)).toEqual([
      'repo-uuid-1:7',
      'repo-uuid-1:42',
    ]);
  });

  it('keeps a candidate the model named twice once', () => {
    const grounded = groundBugRanking(
      {
        candidates: [
          { prKey: 'repo-uuid-1:42', confidence: 'high', reason: 'It wrote the file.' },
          { prKey: 'repo-uuid-1:42', confidence: 'low', reason: 'It touched the file.' },
        ],
        summary: 'The export wrote one file too many.',
      },
      [candidate()],
    );

    expect(grounded.ranking).toHaveLength(1);
  });
});

describe('the fallback ranking', () => {
  it('ranks the candidates with a low confidence, most recent first', () => {
    const ranking = fallbackRanking([
      candidate({ prKey: 'repo-uuid-1:42' }),
      candidate({ prKey: 'repo-uuid-1:7' }),
    ]);

    expect(ranking.map((entry) => entry.prKey)).toEqual(['repo-uuid-1:42', 'repo-uuid-1:7']);
    expect(ranking.every((entry) => entry.confidence === 'low')).toBe(true);
    expect(ranking[0]?.reason).toContain('most recent');
  });
});

describe('the scope of the report', () => {
  it('finds the files the report names', () => {
    const scope = extractBugScope(
      'The export writes two files. It happens in src/export/report.ts and not in src/core/invoice.ts.',
    );

    expect(scope.paths).toEqual(['src/export/report.ts', 'src/core/invoice.ts']);
  });

  it('finds the module around a file', () => {
    const scope = extractBugScope('It happens in src/export/report.ts.');

    expect(scope.modulePrefixes).toEqual(['src/export']);
  });

  it('leaves out the tail of an address', () => {
    const scope = extractBugScope('See https://example.com/src/export/report.ts for the code.');

    expect(scope.paths).toEqual([]);
  });

  it('leaves out a report that names no file', () => {
    const scope = extractBugScope('The export writes two files for every invoice.');

    expect(scope.paths).toEqual([]);
    expect(scope.modulePrefixes).toEqual([]);
  });
});

describe('the prompt of the ranking', () => {
  it('names the bug and the candidates', () => {
    const prompt = buildBugRankingPrompt({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'It happens in src/export/report.ts.',
      candidates: [candidate()],
    });

    expect(prompt.user).toContain('PROJ-114');
    expect(prompt.user).toContain('The export writes one file per invoice');
    expect(prompt.user).toContain('repo-uuid-1:42');
  });

  it('fits the budget of one call', () => {
    const prompt = buildBugRankingPrompt({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'x'.repeat(20000),
      candidates: Array.from({ length: 10 }, (_unused, index) =>
        candidate({ prKey: `repo-uuid-1:${index + 1}`, summary: 'y'.repeat(900) }),
      ),
    });

    expect(requestCost(prompt, BUG_RANKING_TOOL)).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });
});

describe('the attribution of a bug', () => {
  it('names no pull request when there is no candidate', async () => {
    const result = await attributeBug({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'It happens in src/export/report.ts.',
      candidates: [],
    });

    expect(result.outcome).toBe('unknown');
    expect(result.cause).toBeNull();
    expect(result.degradations).toEqual([
      { status: 'unknown', reason: REASON_ATTRIBUTION_NO_CANDIDATES },
    ]);
    expect(model.answers).toEqual([]);
  });

  it('names no pull request when the model cannot be reached', async () => {
    model.answer = unreachable();

    const result = await attributeBug({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'It happens in src/export/report.ts.',
      candidates: [candidate()],
    });

    expect(result.outcome).toBe('unknown');
    expect(result.cause).toBeNull();
    expect(result.degradations[0]?.reason).toContain(REASON_ATTRIBUTION_MODEL_UNAVAILABLE);
  });

  it('names the pull request the model named', async () => {
    model.answer = answered([
      { prKey: 'repo-uuid-1:42', confidence: 'high', reason: 'It wrote the file.' },
    ]);

    const result = await attributeBug({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'It happens in src/export/report.ts.',
      candidates: [candidate()],
    });

    expect(result.outcome).toBe('attributed');
    expect(result.source).toBe('model');
    expect(result.cause?.prKey).toBe('repo-uuid-1:42');
    expect(result.summary).toBe('The export wrote one file too many.');
  });

  it('falls back to the most recent candidate when the model names none of them', async () => {
    model.answer = answered([
      { prKey: 'repo-uuid-1:99', confidence: 'high', reason: 'It wrote the file.' },
    ]);

    const result = await attributeBug({
      issueKey: 'PROJ-114',
      title: 'The export writes one file per invoice',
      description: 'It happens in src/export/report.ts.',
      candidates: [candidate()],
    });

    expect(result.outcome).toBe('attributed');
    expect(result.source).toBe('fallback');
    expect(result.cause?.prKey).toBe('repo-uuid-1:42');
    expect(result.degradations.map((degradation) => degradation.reason)).toEqual([
      REASON_ATTRIBUTION_DROPPED,
      REASON_ATTRIBUTION_FALLBACK,
    ]);
  });
});
