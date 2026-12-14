import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deterministicReadingGuide,
  parseReadingGuide,
  REASON_GUIDE_DROPPED_PATHS,
  REASON_GUIDE_NO_CHANGED_FILES,
  REASON_GUIDE_NOTHING_GROUNDED,
  runReadingGuide,
} from './readingGuide';
import type { ReadingGuideInput } from './readingGuide';
import { DEFAULT_TOKEN_BUDGET, estimateTokens } from '../../../../../src/core/contextPacker';
import type { DiffstatEntry } from '../../../../../src/core/riskRank';
import type { WriteScope } from '../../../../../src/data/kvsStore';
import { readGuideCache, writeGuideCache } from '../../../../../src/data/kvsStore';
import { runTool } from '../../../../../src/llm/client';
import type { LlmOutcome } from '../../../../../src/llm/client';
import type { ReadingGuide } from './readingGuide';

vi.mock('../../../../../src/llm/client', () => ({
  runTool: vi.fn(),
}));

vi.mock('../../../../../src/data/kvsStore', () => ({
  readGuideCache: vi.fn(),
  writeGuideCache: vi.fn(),
}));

/**
 * The scope the cache is written under.
 *
 * The store hands the scope out; the test only needs one that the module
 * passes on.
 */
const scope: WriteScope = { kind: 'event' };

/** The moment the guide is reached at. */
const now = Date.parse('2026-12-02T10:00:00.000Z');

/**
 * The changed files of the pull request the tests are about.
 */
const diffstat: DiffstatEntry[] = [
  { path: 'src/modules/check/pipeline.ts', status: 'modified', linesAdded: 40, linesRemoved: 10 },
  { path: 'src/core/mergeGate.ts', status: 'modified', linesAdded: 5, linesRemoved: 2 },
];

/**
 * Reads the answer the model submitted.
 *
 * @param name the name of the file under `__fixtures__`
 * @returns the arguments of the tool call
 */
function readAnswerFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'),
  );
}

/**
 * The answer of the model, as the client hands it back.
 *
 * @param guide the guide the model submitted
 * @returns the outcome of the call
 */
function answered(guide: ReadingGuide): LlmOutcome<ReadingGuide> {
  return {
    kind: 'answered',
    value: guide,
    model: 'claude-sonnet-5-5',
    fromCache: false,
    cached: false,
    grounding: null,
  };
}

/**
 * What the run needs to know.
 *
 * @param overrides the parts of the input the test changes
 * @returns the input
 */
function inputOf(overrides: Partial<ReadingGuideInput> = {}): ReadingGuideInput {
  return {
    diffHash: 'diff-hash-of-the-pull-request',
    files: [
      { path: 'src/modules/check/pipeline.ts', lines: ['+const status = ...'] },
      { path: 'src/core/mergeGate.ts', lines: ['+if (status === "NEEDS_FIX") ...'] },
    ],
    diffstat,
    bugHistory: [],
    criteria: ['The gate holds a merge on a failing check'],
    documents: ['How the merge gate reads a status'],
    now,
    scope,
    ...overrides,
  };
}

describe('runReadingGuide', () => {
  beforeEach(() => {
    vi.mocked(readGuideCache).mockReset();
    vi.mocked(writeGuideCache).mockReset();
    vi.mocked(runTool).mockReset();
    vi.mocked(readGuideCache).mockResolvedValue({ kind: 'miss' });
    vi.mocked(writeGuideCache).mockResolvedValue({ expiryScheduled: true });
  });

  it('asks the stronger class of model, and never sends temperature or top_p', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/core/mergeGate.ts',
            lookFor: 'the branch that reads a status other than NEEDS_FIX',
            question: 'Can a status nobody knows about hold a merge?',
          },
        ],
        summary: 'Start at the gate.',
      }),
    );

    await runReadingGuide(inputOf());

    const request = vi.mocked(runTool).mock.calls[0]?.[0];
    expect(request?.tier).toBe('sonnet');
    const sent = JSON.stringify(request);
    expect(sent).not.toContain('temperature');
    expect(sent).not.toContain('top_p');
  });

  it('asks within the budget of the call', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/core/mergeGate.ts',
            lookFor: 'the branch',
            question: 'What does the gate hold?',
          },
        ],
        summary: 'Start at the gate.',
      }),
    );

    await runReadingGuide(inputOf());

    const request = vi.mocked(runTool).mock.calls[0]?.[0];
    const cost =
      estimateTokens(request?.prompt.system ?? '') +
      estimateTokens(request?.prompt.user ?? '') +
      estimateTokens(JSON.stringify(request?.tool ?? {}));
    expect(cost).toBeLessThanOrEqual(DEFAULT_TOKEN_BUDGET);
  });

  it('drops a file the pull request did not change, and says that it did', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/core/mergeGate.ts',
            lookFor: 'the branch that reads a status other than NEEDS_FIX',
            question: 'Can a status nobody knows about hold a merge?',
          },
          {
            path: 'src/modules/check/pipeline.ts',
            lookFor: 'the write of the status',
            question: 'Does the run write a status when it decided nothing?',
          },
          {
            path: 'src/does-not/exist.ts',
            lookFor: 'the entry point',
            question: 'Where does the module start?',
          },
        ],
        summary: 'Start at the pipeline.',
      }),
    );

    const result = await runReadingGuide(inputOf());

    expect(result.outcome).toBe('answered');
    expect(result.guide?.entries.map((entry) => entry.path)).toEqual([
      'src/modules/check/pipeline.ts',
      'src/core/mergeGate.ts',
    ]);
    expect(result.degradations).toEqual([{ status: 'unknown', reason: REASON_GUIDE_DROPPED_PATHS }]);
  });

  it('puts the files back into the order of the risk ranking', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/core/mergeGate.ts',
            lookFor: 'the branch',
            question: 'What does the gate hold?',
          },
          {
            path: 'src/modules/check/pipeline.ts',
            lookFor: 'the write of the status',
            question: 'What does the run write?',
          },
        ],
        summary: 'Start at the pipeline.',
      }),
    );

    const result = await runReadingGuide(inputOf());

    expect(result.order).toEqual(['src/modules/check/pipeline.ts', 'src/core/mergeGate.ts']);
  });

  it('stores the guide under the hash of the diff, and nothing else', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/core/mergeGate.ts',
            lookFor: 'the branch',
            question: 'What does the gate hold?',
          },
        ],
        summary: 'Start at the gate.',
      }),
    );

    await runReadingGuide(inputOf());

    expect(writeGuideCache).toHaveBeenCalledTimes(1);
    const [writeScope, diffHash, value] = vi.mocked(writeGuideCache).mock.calls[0] ?? [];
    expect(writeScope).toBe(scope);
    expect(diffHash).toBe('diff-hash-of-the-pull-request');
    expect(value).toMatchObject({ kind: 'answered', droppedPaths: [] });
  });

  it('answers from the cache without asking the model', async () => {
    const cached: ReadingGuide = {
      entries: [
        {
          path: 'src/core/mergeGate.ts',
          lookFor: 'the branch',
          question: 'What does the gate hold?',
        },
      ],
      summary: 'Start at the gate.',
    };
    vi.mocked(readGuideCache).mockResolvedValue({
      kind: 'hit',
      value: { kind: 'answered', guide: cached, droppedPaths: [] },
    });

    const result = await runReadingGuide(inputOf());

    expect(runTool).not.toHaveBeenCalled();
    expect(result.outcome).toBe('answered');
    expect(result.fromCache).toBe(true);
    expect(result.guide).toEqual(cached);
  });

  it('says unknown when the model could not answer', async () => {
    vi.mocked(runTool).mockResolvedValue({
      kind: 'unknown',
      reason: 'The model could not be reached.',
      code: 'unreachable',
    });

    const result = await runReadingGuide(inputOf());

    expect(result.outcome).toBe('unknown');
    expect(result.guide).toBeNull();
    expect(result.degradations).toEqual([
      { status: 'unknown', reason: 'The model could not be reached.' },
    ]);
  });

  it('says unknown when the answer names no file of this pull request', async () => {
    vi.mocked(runTool).mockResolvedValue(
      answered({
        entries: [
          {
            path: 'src/does-not/exist.ts',
            lookFor: 'the entry point',
            question: 'Where does the module start?',
          },
        ],
        summary: 'Start at the file that is not there.',
      }),
    );

    const result = await runReadingGuide(inputOf());

    expect(result.outcome).toBe('unknown');
    expect(result.guide).toBeNull();
    expect(result.degradations).toEqual([
      { status: 'unknown', reason: REASON_GUIDE_NOTHING_GROUNDED },
    ]);
  });

  it('says unknown when the pull request changed no file', async () => {
    const result = await runReadingGuide(inputOf({ diffstat: [] }));

    expect(result.outcome).toBe('unknown');
    expect(runTool).not.toHaveBeenCalled();
    expect(result.degradations).toEqual([
      { status: 'unknown', reason: REASON_GUIDE_NO_CHANGED_FILES },
    ]);
  });
});

describe('parseReadingGuide', () => {
  it('reads the answer the model submitted', () => {
    const parsed = parseReadingGuide(readAnswerFixture('reading-guide-answer.json'));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.entries).toHaveLength(3);
    expect(parsed.value.summary).toContain('Start at the pipeline');
  });

  it('refuses an answer that holds a blank question', () => {
    const parsed = parseReadingGuide(readAnswerFixture('reading-guide-answer-unreadable.json'));

    expect(parsed.ok).toBe(false);
  });

  it('refuses an answer that is not an object', () => {
    expect(parseReadingGuide('a guide').ok).toBe(false);
  });

  it('refuses an answer without a summary', () => {
    expect(parseReadingGuide({ entries: [] }).ok).toBe(false);
  });
});

describe('the guide that costs no credit', () => {
  it('names the files in the order of their risk', () => {
    const guide = deterministicReadingGuide([
      {
        path: 'src/core/mergeGate.ts',
        score: 42,
        churn: 42,
        pastBugCount: 0,
        criterionHits: 0,
        decay: 1,
        decayBand: null,
      },
      {
        path: 'src/core/guards.ts',
        score: 7,
        churn: 7,
        pastBugCount: 1,
        criterionHits: 0,
        decay: 0.5,
        decayBand: 'recent',
      },
    ]);

    expect(guide.entries.map((entry) => entry.path)).toEqual([
      'src/core/mergeGate.ts',
      'src/core/guards.ts',
    ]);
    expect(guide.summary).toContain('src/core/mergeGate.ts');
  });

  it('says what the ranking holds, and nothing more', () => {
    const guide = deterministicReadingGuide([
      {
        path: 'src/core/mergeGate.ts',
        score: 84,
        churn: 42,
        pastBugCount: 2,
        criterionHits: 1,
        decay: 1,
        decayBand: 'recent',
      },
    ]);

    expect(guide.entries[0]?.lookFor).toContain('42 lines');
    expect(guide.entries[0]?.lookFor).toContain('2 past bugs');
    expect(guide.entries[0]?.lookFor).toContain('An acceptance criterion names it.');
    expect(guide.entries[0]?.question).toContain('acceptance criteria');
  });

  it('asks a general question of a file no criterion names', () => {
    const guide = deterministicReadingGuide([
      {
        path: 'src/core/guards.ts',
        score: 7,
        churn: 7,
        pastBugCount: 0,
        criterionHits: 0,
        decay: 1,
        decayBand: null,
      },
    ]);

    expect(guide.entries[0]?.lookFor).not.toContain('past bugs');
    expect(guide.entries[0]?.question).toContain('the pull request is about');
  });

  it('has no entry when there is no file', () => {
    const guide = deterministicReadingGuide([]);

    expect(guide.entries).toEqual([]);
    expect(guide.summary).toBe('The pull request changed no file.');
  });
});
