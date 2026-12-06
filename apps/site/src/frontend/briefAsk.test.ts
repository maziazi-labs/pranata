import { describe, expect, it, vi } from 'vitest';

import { briefAnswerOf } from './briefAsk';

/**
 * The guards of the page of the PR Criteria Brief panel.
 *
 * The page shows what the server sent and nothing else, so the answer has to
 * be read before it is shown: an answer that is not one the page knows how to
 * read is not shown at all.
 */

// The page talks to the server over the bridge of the platform, and the
// bridge is stood in for: the guards are pure, and the bridge is not.
vi.mock('@forge/bridge', () => ({
  invoke: async () => null,
  view: {
    getContext: async () => null,
  },
}));

/** An answer of a compilation that found the brief. */
function answerOf(): Record<string, unknown> {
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

describe('the answer of the brief panel', () => {
  it('reads an answer the page can show', () => {
    const answer = briefAnswerOf(answerOf());

    expect(answer?.view.state).toBe('compiled');
    expect(answer?.view.brief).toContain('pranata:brief:v1');
    expect(answer?.view.criteriaCount).toBe(2);
  });

  it('refuses an answer that is not one', () => {
    expect(briefAnswerOf(null)).toBeNull();
    expect(briefAnswerOf('a sentence')).toBeNull();
    expect(briefAnswerOf({})).toBeNull();
  });

  it('refuses a view whose state it does not know', () => {
    const answer = answerOf();
    answer['view'] = { ...(answer['view'] as Record<string, unknown>), state: 'maybe' };

    expect(briefAnswerOf(answer)).toBeNull();
  });

  it('refuses a view whose counts are not counts', () => {
    const answer = answerOf();
    answer['view'] = { ...(answer['view'] as Record<string, unknown>), criteriaCount: 'two' };

    expect(briefAnswerOf(answer)).toBeNull();
  });

  it('reads an answer that carries no brief', () => {
    const answer = answerOf();
    answer['view'] = { ...(answer['view'] as Record<string, unknown>), brief: null, state: 'empty' };

    const read = briefAnswerOf(answer);

    expect(read?.view.state).toBe('empty');
    expect(read?.view.brief).toBeNull();
  });

  it('refuses degradations that are not degradations', () => {
    const answer = answerOf();
    answer['degradations'] = [{ status: 'failed', reason: 'It broke.' }];

    expect(briefAnswerOf(answer)).toBeNull();
  });

  it('reads the degradations the server names', () => {
    const answer = answerOf();
    answer['degradations'] = [{ status: 'unknown', reason: "Couldn't read the comments." }];

    expect(briefAnswerOf(answer)?.degradations).toEqual([
      { status: 'unknown', reason: "Couldn't read the comments." },
    ]);
  });
});
