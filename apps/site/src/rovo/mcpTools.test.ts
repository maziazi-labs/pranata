import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EXPECTED_MCP_DETAIL_LEVEL,
  EXPECTED_MCP_TARGET,
  REASON_MCP_BAD_DETAIL_LEVEL,
  REASON_MCP_NO_TARGET,
  briefDataOf,
  compilePrBrief,
  compilePrBriefResult,
  readMcpRequest,
} from './mcpTools';
import type { BriefAnswer } from '../modules/brief/briefCompiler';

/**
 * The MCP tool of the site app.
 *
 * The tool is the compiler of the panel in another shape: the tests here are
 * about the shape of the answer — the envelope, the digest, the sections the
 * full answer adds — and about what the tool says when it cannot answer.
 */

/** The stand-in for the compiler the tool reaches. */
const fake = vi.hoisted(() => ({
  read: [] as string[],
  answer: null as BriefAnswer | null,
}));

vi.mock('../modules/brief/briefCompiler', () => ({
  readBrief: async (issueKey: string) => {
    fake.read.push(issueKey);
    return fake.answer as BriefAnswer;
  },
}));

/** The answer of a compilation that found the brief. */
function answerWithBrief(): BriefAnswer {
  return {
    view: {
      state: 'compiled',
      badge: 'Brief compiled',
      headline: 'The brief of this ticket is ready.',
      issueKey: 'PROJ-114',
      brief: [
        '<!-- pranata:brief:v1 issue=PROJ-114 digest=0123456789ab compiled=2026-12-05T09:00:00.000Z -->',
        '## Acceptance Criteria (PROJ-114)',
        '- [ ] [AC-1] The export names the tenant.',
        '- [ ] [AC-2] The export runs in the timezone of the request.',
        '## Architecture Rules (Payments Architecture)',
        '- [RULE-1] Never place currency conversion in controllers.',
        '## Out of Scope',
        '- Do not refactor the PDF renderer.',
        '<!-- /pranata:brief -->',
      ].join('\n'),
      criteriaCount: 2,
      rulesCount: 1,
      outOfScopeCount: 1,
    },
    degradations: [],
  };
}

/** The answer of a compilation that could not read the ticket. */
function answerWithUnknown(): BriefAnswer {
  return {
    view: {
      state: 'unknown',
      badge: 'Unknown',
      headline: "Couldn't compile the brief — this ticket could not be read.",
      issueKey: 'PROJ-114',
      brief: null,
      criteriaCount: 0,
      rulesCount: 0,
      outOfScopeCount: 0,
    },
    degradations: [{ status: 'unknown', reason: "Couldn't compile the brief." }],
  };
}

beforeEach(() => {
  fake.read = [];
  fake.answer = answerWithBrief();
});

describe('reading the request of the tool', () => {
  it('reads the ticket the request names', () => {
    const read = readMcpRequest({ issueKey: 'PROJ-114' });

    expect(read.ok).toBe(true);
    expect(read.ok && read.request.issueKey).toBe('PROJ-114');
    expect(read.ok && read.request.detailLevel).toBe('compact');
  });

  it('reads the ticket out of the payload', () => {
    const read = readMcpRequest({ payload: { issueKey: 'PROJ-9' } });

    expect(read.ok && read.request.issueKey).toBe('PROJ-9');
  });

  it('reads a request that arrived as a JSON string', () => {
    const read = readMcpRequest(JSON.stringify({ issueKey: 'PROJ-9' }));

    expect(read.ok && read.request.issueKey).toBe('PROJ-9');
  });

  it('reads a request that arrived as a JSON string of a JSON string', () => {
    const read = readMcpRequest(JSON.stringify(JSON.stringify({ issueKey: 'PROJ-9' })));

    expect(read.ok && read.request.issueKey).toBe('PROJ-9');
  });

  it('says that the request named no ticket when it names none', () => {
    const read = readMcpRequest({});

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
    expect(!read.ok && read.error.message).toBe(REASON_MCP_NO_TARGET);
    expect(!read.ok && read.error.expected).toBe(EXPECTED_MCP_TARGET);
  });

  it('says that the detail level is not one of the two when it is not', () => {
    const read = readMcpRequest({ issueKey: 'PROJ-114', detailLevel: 'deep' });

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.message).toBe(REASON_MCP_BAD_DETAIL_LEVEL);
    expect(!read.ok && read.error.expected).toBe(EXPECTED_MCP_DETAIL_LEVEL);
  });

  it('says that the detail level is not one of the two when it is null', () => {
    const read = readMcpRequest({ issueKey: 'PROJ-114', detailLevel: null });

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
    expect(!read.ok && read.error.message).toBe(REASON_MCP_BAD_DETAIL_LEVEL);
    expect(!read.ok && read.error.expected).toBe(EXPECTED_MCP_DETAIL_LEVEL);
  });
});

describe('the answer of the tool', () => {
  it('compiles the brief of the ticket the request names', async () => {
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114' });

    expect(fake.read).toEqual(['PROJ-114']);
    expect(answer.ok).toBe(true);
    expect(answer.ok && answer.data.outcome).toBe('compiled');
  });

  it('carries the envelope and the digest in the compact answer', async () => {
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114' });

    expect(answer.ok && answer.data.envelope).toContain('pranata:brief:v1');
    expect(answer.ok && answer.data.digest).toBe('0123456789ab');
    expect(answer.ok && answer.data.criteriaCount).toBe(2);
    expect(answer.ok && answer.data.rulesCount).toBe(1);
  });

  it('leaves the sections out of the compact answer', async () => {
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114' });

    expect(answer.ok && answer.data.criteria).toBeUndefined();
    expect(answer.ok && answer.data.rules).toBeUndefined();
    expect(answer.ok && answer.data.outOfScope).toBeUndefined();
  });

  it('adds the sections to the full answer', async () => {
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114', detailLevel: 'full' });

    expect(answer.ok && answer.data.criteria).toEqual([
      'The export names the tenant.',
      'The export runs in the timezone of the request.',
    ]);
    expect(answer.ok && answer.data.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
    ]);
    expect(answer.ok && answer.data.outOfScope).toEqual(['Do not refactor the PDF renderer.']);
  });

  it('keeps the compact answer inside the token budget of the issue', async () => {
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114' });

    // The issue caps the compact answer at 400 tokens for a ticket with a
    // handful of criteria. Four characters per token is the usual rough
    // estimate, and the count below is of the whole answer as it travels.
    expect(Math.ceil(JSON.stringify(answer).length / 4)).toBeLessThan(400);
  });

  it('answers unknown with no envelope when the ticket could not be read', async () => {
    fake.answer = answerWithUnknown();
    const answer = await compilePrBriefResult({ issueKey: 'PROJ-114' });

    expect(answer.ok && answer.data.outcome).toBe('unknown');
    expect(answer.ok && answer.data.envelope).toBeNull();
    expect(answer.ok && answer.data.digest).toBeNull();
    expect(answer.ok && answer.data.reason).toBe(
      "Couldn't compile the brief — this ticket could not be read.",
    );
  });

  it('answers a failure when the request names no ticket', async () => {
    const answer = await compilePrBriefResult({});

    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.error.code).toBe('invalid_input');
    expect(fake.read).toEqual([]);
  });

  it('hands the answer over as JSON', async () => {
    const answer = await compilePrBrief({ issueKey: 'PROJ-114' });

    const read = JSON.parse(answer) as { ok: boolean; data: { envelope: string } };
    expect(read.ok).toBe(true);
    expect(read.data.envelope).toContain('pranata:brief:v1');
  });
});

describe('the shape of the answer', () => {
  it('carries what the compiler could not read', () => {
    const data = briefDataOf(
      {
        ...answerWithUnknown(),
        degradations: [{ status: 'unknown', reason: "Couldn't read the comments." }],
      },
      'compact',
    );

    expect(data.degraded).toEqual([{ status: 'unknown', reason: "Couldn't read the comments." }]);
  });
});
