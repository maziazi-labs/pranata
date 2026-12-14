import { describe, expect, it } from 'vitest';

import { bugAssignAnswerOf, bugTraceAnswerOf } from './bugAnswer';
import {
  appearanceOf,
  assignLabelOf,
  candidateText,
  degradationsToShow,
  loadAnswer,
  noticeOf,
  recommendationText,
  slotsAfter,
  stageOf,
  workloadSourceLabel,
} from './bugPage';
import type { BugSlots } from './bugPage';
import type { BugTraceAnswer, WorkloadView } from '../../../../src/core/bugTrace';

/**
 * The rules of the page of the Bug Trace panel.
 *
 * These are the rules the page draws by, and they are pure: the page holds
 * no state of its own and reads no platform, so everything that can go
 * wrong on the page is decided here and is checked here.
 */

/** An answer of a read that found the likely owner of the bug. */
function answerOf(): BugTraceAnswer {
  return {
    view: {
      state: 'named',
      badge: 'Likely owner',
      headline: 'This bug is probably owned by the person below.',
      owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
      modules: ['src/core'],
      workload: {
        items: [{ key: 'PROJ-9', summary: 'Another bug', webUrl: null }],
        source: 'teamwork-graph',
        complete: true,
      },
      attribution: null,
      candidates: [],
      recommendation: null,
      assignable: true,
      issueKey: 'PROJ-114',
    },
    degradations: [],
  };
}

/** The slots of a page that has not been answered yet. */
function emptySlots(): BugSlots {
  return { read: null, press: null };
}

describe('the slots of the page', () => {
  it('keeps the answer of a read in the slot of the read', () => {
    const slots = slotsAfter(emptySlots(), { kind: 'read', answer: answerOf() });

    expect(slots.read?.view.state).toBe('named');
    expect(slots.press).toBeNull();
  });

  it('keeps the answer of a press in the slot of the press', () => {
    const slots = slotsAfter(emptySlots(), {
      kind: 'press',
      answer: { result: 'assigned', sentence: 'Assigned PROJ-114 to Sam Lee.', issueKey: 'PROJ-114' },
    });

    expect(slots.press?.result).toBe('assigned');
  });

  it('does not let a read that arrives after a press erase the press', () => {
    const pressed = slotsAfter(emptySlots(), {
      kind: 'press',
      answer: { result: 'assigned', sentence: 'Assigned PROJ-114 to Sam Lee.', issueKey: 'PROJ-114' },
    });

    const slots = slotsAfter(pressed, { kind: 'read', answer: answerOf() });

    expect(slots.press?.result).toBe('assigned');
    expect(slots.read?.view.state).toBe('named');
  });

  it('leaves the slot of the press alone when the press brought nothing', () => {
    const pressed = slotsAfter(emptySlots(), {
      kind: 'press',
      answer: { result: 'assigned', sentence: 'Assigned PROJ-114 to Sam Lee.', issueKey: 'PROJ-114' },
    });

    const slots = slotsAfter(pressed, { kind: 'press', answer: null });

    expect(slots.press?.result).toBe('assigned');
  });
});

describe('the load of the answer', () => {
  it('holds the answer that came', async () => {
    const loaded = await loadAnswer(async () => answerOf());

    expect(loaded.failed).toBe(false);
    expect(loaded.answer?.view.state).toBe('named');
  });

  it('holds the failure of a bridge that throws', async () => {
    const loaded = await loadAnswer(async () => {
      throw new Error('the bridge is not there');
    });

    expect(loaded.failed).toBe(true);
    expect(loaded.answer).toBeNull();
  });

  it('holds the failure of an answer that is not one the page can show', async () => {
    const loaded = await loadAnswer(async () => null);

    expect(loaded.failed).toBe(true);
    expect(loaded.answer).toBeNull();
  });
});

describe('the sentences the page shows', () => {
  it('says one sentence once', () => {
    const answer: BugTraceAnswer = {
      ...answerOf(),
      degradations: [
        { status: 'unknown', reason: 'The Teamwork Graph did not answer, so the workload comes from Jira.' },
        { status: 'unknown', reason: 'The Teamwork Graph did not answer, so the workload comes from Jira.' },
      ],
    };

    expect(degradationsToShow(answer, null)).toHaveLength(1);
  });

  it('does not say the failure of the page beside itself', () => {
    const answer: BugTraceAnswer = {
      ...answerOf(),
      degradations: [{ status: 'unknown', reason: 'The same words.' }],
    };

    expect(degradationsToShow(answer, 'The same words.')).toEqual([]);
  });

  it('says that it could not read what it remembers when the load failed', () => {
    expect(stageOf(null, true)).toBe('failed');
    expect(noticeOf('failed')).toBe(
      "Couldn't read what the app needs to name the likely owner of this bug.",
    );
  });

  it('waits while nothing has come', () => {
    expect(stageOf(null, false)).toBe('waiting');
    expect(noticeOf('waiting')).toBeNull();
  });
});

describe('the badge of the panel', () => {
  it('is drawn by what the panel found', () => {
    expect(appearanceOf('named')).toBe('success');
    expect(appearanceOf('none')).toBe('neutral');
    expect(appearanceOf('unknown')).toBe('warning');
  });
});

describe('the answers the page can show', () => {
  it('reads the answer of a read', () => {
    const answer = bugTraceAnswerOf(answerOf());

    expect(answer?.view.owner?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(answer?.view.modules).toEqual(['src/core']);
    expect(answer?.view.workload?.items).toHaveLength(1);
    expect(answer?.view.assignable).toBe(true);
  });

  it('refuses a view whose owner names no account', () => {
    const answer = answerOf();

    expect(
      bugTraceAnswerOf({
        ...answer,
        view: { ...answer.view, owner: { displayName: 'Sam Lee' } },
      }),
    ).toBeNull();
  });

  it('refuses a view whose modules are not a list of texts', () => {
    const answer = answerOf();

    expect(
      bugTraceAnswerOf({ ...answer, view: { ...answer.view, modules: ['src/core', 7] } }),
    ).toBeNull();
    expect(
      bugTraceAnswerOf({ ...answer, view: { ...answer.view, modules: 'src/core' } }),
    ).toBeNull();
  });

  it('refuses an answer that is not one the page knows how to read', () => {
    expect(bugTraceAnswerOf({ view: { state: 'traced' } })).toBeNull();
    expect(bugTraceAnswerOf(null)).toBeNull();
    expect(bugTraceAnswerOf('an answer')).toBeNull();
  });

  it('refuses a view that names a state the panel does not have', () => {
    const answer = answerOf();

    expect(bugTraceAnswerOf({ ...answer, view: { ...answer.view, state: 'maybe' } })).toBeNull();
  });

  it('reads the answer of a press', () => {
    const answer = bugAssignAnswerOf({
      result: 'assigned',
      sentence: 'Assigned PROJ-114 to Sam Lee.',
      issueKey: 'PROJ-114',
    });

    expect(answer?.result).toBe('assigned');
    expect(answer?.issueKey).toBe('PROJ-114');
  });

  it('refuses an answer of a press that names a result the panel does not have', () => {
    expect(
      bugAssignAnswerOf({ result: 'maybe', sentence: 'Assigned.', issueKey: 'PROJ-114' }),
    ).toBeNull();
  });
});

describe('the caption of the workload', () => {
  /** The workload of a person, as the page shows it. */
  function workloadOf(source: 'teamwork-graph' | 'jira-rest'): WorkloadView {
    return { items: [], source, complete: true };
  }

  it('names the Teamwork Graph when the graph answered', () => {
    expect(workloadSourceLabel(workloadOf('teamwork-graph'))).toBe('Source: Teamwork Graph');
  });

  it('says nothing when the workload came from Jira', () => {
    // The fallback says so in a degradation of its own, and a caption that
    // named both would say the same thing twice.
    expect(workloadSourceLabel(workloadOf('jira-rest'))).toBeNull();
  });

  it('says nothing when there is no workload to show', () => {
    expect(workloadSourceLabel(null)).toBeNull();
  });
});

describe('the candidates of the triage', () => {
  it('names the person, why they are a candidate and what they carry', () => {
    const text = candidateText({
      owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee', mentions: 2 },
      workload: null,
      activeCount: 3,
      overloaded: false,
    });

    expect(text).toContain('Sam Lee');
    expect(text).toContain('2 issues mention the module');
    expect(text).toContain('3 assigned items');
  });

  it('says that the workload could not be read when it could not be read', () => {
    const text = candidateText({
      owner: { accountId: '5b10a2844c20165700ede21g', displayName: null, mentions: 1 },
      workload: null,
      activeCount: null,
      overloaded: false,
    });

    expect(text).toContain('5b10a2844c20165700ede21g');
    expect(text).toContain('1 issue mention the module');
    expect(text).toContain('the workload could not be read');
  });
});

describe('the recommendation of the triage', () => {
  it('is nothing when the panel recommends nobody', () => {
    expect(recommendationText(answerOf().view)).toBeNull();
  });

  it('says that it does not know when the workload could not be read', () => {
    const answer = answerOf();
    const text = recommendationText({
      ...answer.view,
      recommendation: {
        owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee', mentions: 2 },
        reason: 'top-candidate',
        activeCount: null,
      },
    });

    // A workload that could not be read is not a workload of nothing: the
    // panel does not say that the likely owner is not overloaded.
    expect(text).toContain('could not be read');
    expect(text).not.toContain('they are not carrying');
  });

  it('names the person the panel recommends', () => {
    const answer = answerOf();
    const text = recommendationText({
      ...answer.view,
      recommendation: {
        owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee', mentions: 2 },
        reason: 'balanced',
        activeCount: 2,
      },
    });

    expect(text).toContain('Sam Lee');
    expect(text).toContain('this person carries less');
  });
});

describe('the label of the button that assigns the bug', () => {
  it('names the person the panel recommends', () => {
    const answer = answerOf();
    const label = assignLabelOf({
      ...answer.view,
      recommendation: {
        owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee', mentions: 2 },
        reason: 'balanced',
        activeCount: 2,
      },
    });

    expect(label).toBe('Assign to Sam Lee');
  });

  it('names no person when the panel recommends nobody', () => {
    expect(assignLabelOf(answerOf().view)).toBe('Assign to the owner');
  });
});
