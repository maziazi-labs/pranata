import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './bugResolver';
import {
  PANEL_BADGE_UNKNOWN,
  REASON_PANEL_STATE_UNREADABLE,
  assignWithoutIssueSentence,
} from './reasons';
import type { BugAssignAnswer, BugTraceAnswer } from '../../../../../src/core/bugTrace';

/**
 * The resolver of the Bug Trace panel.
 *
 * The tests here are the ones the shape of the resolver is made of: the
 * reading definition writes nothing, the writing definition writes only for
 * a bug the server itself names, and neither definition holds a catch of its
 * own. The panel itself is tested beside this one.
 */

/** The stand-in for the panel the resolver reaches. */
const fake = vi.hoisted(() => ({
  read: [] as string[],
  assign: [] as string[],
  answer: null as BugTraceAnswer | null,
  assignAnswer: null as BugAssignAnswer | null,
}));

vi.mock('./bugPanel', () => ({
  readBugTrace: async (issueKey: string) => {
    fake.read.push(issueKey);
    return fake.answer as BugTraceAnswer;
  },
  assignBugToAuthor: async (issueKey: string) => {
    fake.assign.push(issueKey);
    return fake.assignAnswer as BugAssignAnswer;
  },
}));

/** The request the platform delivers to a resolver. */
function request(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): { call: { functionKey: string; payload?: unknown }; context: Record<string, unknown> } {
  return { call: { functionKey, payload }, context };
}

/** The context of a Jira issue panel. */
function context(issueKey: string = 'PROJ-114'): Record<string, unknown> {
  return { extension: { issue: { key: issueKey } } };
}

/** The answer the reading definition gives. */
async function answerOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<BugTraceAnswer> {
  return (await handler(request(functionKey, payload, context))) as BugTraceAnswer;
}

/** The answer the writing definition gives. */
async function assignOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<BugAssignAnswer> {
  return (await handler(request(functionKey, payload, context))) as BugAssignAnswer;
}

/** The answer of a read that found the likely owner. */
function answerWithOwner(): BugTraceAnswer {
  return {
    view: {
      state: 'named',
      badge: 'Likely owner',
      headline: 'This bug is probably owned by the person below.',
      owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
      modules: ['src/core'],
      workload: null,
      attribution: null,
      candidates: [],
      recommendation: null,
      assignable: true,
      issueKey: 'PROJ-114',
    },
    degradations: [],
  };
}

beforeEach(() => {
  fake.read = [];
  fake.assign = [];
  fake.answer = answerWithOwner();
  fake.assignAnswer = {
    result: 'assigned',
    sentence: 'Assigned PROJ-114 to Sam Lee.',
    issueKey: 'PROJ-114',
  };
});

describe('the reading definition of the panel', () => {
  it('reads the bug the platform names', async () => {
    const answer = await answerOf('getBugTrace', {}, context());

    expect(fake.read).toEqual(['PROJ-114']);
    expect(answer.view.owner?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(answer.view.modules).toEqual(['src/core']);
  });

  it('reads the bug the page names when the platform names none', async () => {
    await answerOf('getBugTrace', { issueKey: 'PROJ-9' }, {});

    expect(fake.read).toEqual(['PROJ-9']);
  });

  it('names the bug of the platform, not the one of the page', async () => {
    await answerOf('getBugTrace', { issueKey: 'OTHER-1' }, context('PROJ-114'));

    expect(fake.read).toEqual(['PROJ-114']);
  });

  it('says that it could not tell when nothing names the bug', async () => {
    const answer = await answerOf('getBugTrace', {}, {});

    expect(fake.read).toEqual([]);
    expect(answer.view.state).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_STATE_UNREADABLE);
    expect(answer.view.owner).toBeNull();
    expect(answer.view.modules).toEqual([]);
    expect(answer.view.workload).toBeNull();
    expect(answer.view.assignable).toBe(false);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_PANEL_STATE_UNREADABLE,
    );
  });
});

describe('the writing definition of the panel', () => {
  it('assigns the bug the server names', async () => {
    const answer = await assignOf('assignBugToAuthor', {}, context());

    expect(fake.assign).toEqual(['PROJ-114']);
    expect(answer.result).toBe('assigned');
    expect(answer.issueKey).toBe('PROJ-114');
  });

  it('assigns the bug the server names, not the one the page names', async () => {
    await assignOf('assignBugToAuthor', { issueKey: 'OTHER-1' }, context('PROJ-114'));

    expect(fake.assign).toEqual(['PROJ-114']);
  });

  it('does not assign a bug that nothing names', async () => {
    const answer = await assignOf('assignBugToAuthor', {}, {});

    expect(fake.assign).toEqual([]);
    expect(answer.result).toBe('refused');
    expect(answer.sentence).toBe(assignWithoutIssueSentence());
  });
});

describe('the shape of the resolver', () => {
  it('holds no catch of its own', () => {
    const source = readFileSync(new URL('./bugResolver.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/catch\s*[({]/);
  });
});
