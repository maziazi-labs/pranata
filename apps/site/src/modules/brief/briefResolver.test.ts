import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './briefResolver';
import { PANEL_BADGE_UNKNOWN, REASON_PANEL_STATE_UNREADABLE } from './reasons';
import type { BriefAnswer } from './briefCompiler';

/**
 * The resolver of the PR Criteria Brief panel.
 *
 * The tests here are the ones the shape of the resolver is made of: the
 * definition reads the ticket the platform names, the page may not name
 * another ticket, and nothing that names no ticket is read at all. The
 * compiler itself is tested beside this one.
 */

/** The stand-in for the compiler the resolver reaches. */
const fake = vi.hoisted(() => ({
  read: [] as string[],
  answer: null as BriefAnswer | null,
}));

vi.mock('./briefCompiler', () => ({
  readBrief: async (issueKey: string) => {
    fake.read.push(issueKey);
    return fake.answer as BriefAnswer;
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

/** The answer the definition gives. */
async function answerOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<BriefAnswer> {
  return (await handler(request(functionKey, payload, context))) as BriefAnswer;
}

/** The answer of a compilation that found the brief. */
function answerWithBrief(): BriefAnswer {
  return {
    view: {
      state: 'compiled',
      badge: 'Brief compiled',
      headline: 'The brief of this ticket is ready.',
      issueKey: 'PROJ-114',
      brief: '<!-- pranata:brief:v1 issue=PROJ-114 digest=0123456789ab -->\n',
      criteriaCount: 2,
      rulesCount: 1,
      outOfScopeCount: 0,
    },
    degradations: [],
  };
}

beforeEach(() => {
  fake.read = [];
  fake.answer = answerWithBrief();
});

describe('the definition of the brief panel', () => {
  it('compiles the brief of the ticket the platform names', async () => {
    const answer = await answerOf('compilePrBrief', {}, context());

    expect(fake.read).toEqual(['PROJ-114']);
    expect(answer.view.state).toBe('compiled');
    expect(answer.view.brief).toContain('pranata:brief:v1');
  });

  it('compiles the brief of the ticket the page names when the platform names none', async () => {
    await answerOf('compilePrBrief', { issueKey: 'PROJ-9' }, {});

    expect(fake.read).toEqual(['PROJ-9']);
  });

  it('compiles the brief of the ticket of the platform, not the one of the page', async () => {
    await answerOf('compilePrBrief', { issueKey: 'OTHER-1' }, context('PROJ-114'));

    expect(fake.read).toEqual(['PROJ-114']);
  });

  it('says that it could not tell when nothing names the ticket', async () => {
    const answer = await answerOf('compilePrBrief', {}, {});

    expect(fake.read).toEqual([]);
    expect(answer.view.state).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_STATE_UNREADABLE);
    expect(answer.view.brief).toBeNull();
  });
});

describe('the shape of the resolver', () => {
  it('holds no catch of its own', () => {
    const source = readFileSync(new URL('./briefResolver.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/catch\s*[({]/);
  });
});
