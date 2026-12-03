import { describe, expect, it } from 'vitest';

import { verdictDegradations } from '../../../../src/core/checkVerdict';
import { DEGRADED_STATUSES } from '../../../../src/core/types';
import { answerOf } from './answer';

/**
 * The answer of the server, as the page receives it.
 *
 * The platform wraps the answer in an envelope when it sends metadata with
 * it and sends it on its own when it does not. A page that reads only one of
 * the two shapes shows nothing half the time, so the reading of both is
 * here, away from the page.
 *
 * And every field the page reads is **checked**: the page reads
 * `view.failures.length` and maps `degradations` without a guard of its
 * own, so an answer that arrives half-formed would throw inside the render
 * instead of being refused here.
 */

/** An answer of the panel. */
const ANSWER = {
  view: {
    outcome: 'pass',
    badge: 'Cleared',
    headline: 'Cleared for review',
    failures: [],
    checkedAt: null,
    status: 'READY_FOR_LEAD',
  },
  degradations: [],
};

describe('the answer of the server', () => {
  it('is the answer itself when it comes on its own', () => {
    expect(answerOf(ANSWER)).toEqual(ANSWER);
  });

  it('is the body when it comes in an envelope', () => {
    expect(answerOf({ body: ANSWER, metadata: { rateLimitProperties: {} } })).toEqual(ANSWER);
  });

  it('is nothing when it is not an answer the page can show', () => {
    expect(answerOf(null)).toBeNull();
    expect(answerOf(undefined)).toBeNull();
    expect(answerOf('the answer')).toBeNull();
    expect(answerOf({ body: 'the answer' })).toBeNull();
    // An envelope whose body is **absent** carries no answer: the body is
    // what the envelope is for, and a body that is not there is nothing.
    expect(answerOf({ body: undefined })).toBeNull();
    expect(answerOf({ body: undefined, metadata: { rateLimitProperties: {} } })).toBeNull();
    expect(answerOf({ view: 'not a view' })).toBeNull();
    expect(answerOf({})).toBeNull();
  });

  it('is nothing when the things to fix are not a list of sentences', () => {
    // The page reads `view.failures.length` without a guard of its own: an
    // answer that arrives without a list would throw inside the render.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: 'one thing' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: [1, 2] } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: undefined } })).toBeNull();
    // And an entry that is **blank** is not a sentence: it would render as
    // an empty line, and an empty box on the screen is the failure this
    // project cares about most.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: [''] } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: ['   '] } })).toBeNull();
  });

  it('is nothing when the badge or the headline says nothing', () => {
    // The two sentences of the panel are the whole value of the surface: a
    // badge or a headline that is empty or only spaces is an empty box, and
    // it is refused like any other wrong field.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, badge: '' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, badge: '   ' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, headline: '' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, headline: '   ' } })).toBeNull();
    // And a badge or a headline that is not a text at all is refused as well.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, badge: 42 } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, headline: null } })).toBeNull();
  });

  it('is nothing when the outcome is not one the core knows', () => {
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, outcome: 'maybe' } })).toBeNull();
  });

  it('is nothing when the status is not one the core knows', () => {
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, status: 'WHATEVER' } })).toBeNull();
  });

  it('is nothing when the commit is neither a sentence nor nothing', () => {
    // The commit is a sentence like any other: a text that is empty or only
    // spaces is a wrong field, and an empty box on the screen is the
    // failure this project cares about most.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, checkedAt: 42 } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, checkedAt: '' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, checkedAt: '   ' } })).toBeNull();
  });

  it('takes an absent commit and an absent status for nothing', () => {
    // `JSON.stringify` drops a field that is absent, and a transport that
    // drops one has still sent an answer: an absent field says nothing, and
    // nothing is what the core writes.
    expect(
      answerOf({ ...ANSWER, view: { ...ANSWER.view, checkedAt: undefined } }),
    ).toEqual({ ...ANSWER, view: { ...ANSWER.view, checkedAt: null } });
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, status: undefined } })).toEqual({
      ...ANSWER,
      view: { ...ANSWER.view, status: null },
    });
    expect(
      answerOf({
        view: {
          outcome: 'pass',
          badge: 'Cleared',
          headline: 'Cleared for review',
          failures: [],
        },
        degradations: [],
      }),
    ).toEqual({
      view: {
        outcome: 'pass',
        badge: 'Cleared',
        headline: 'Cleared for review',
        failures: [],
        checkedAt: null,
        status: null,
      },
      degradations: [],
    });
  });

  it('takes an absent list of what the run could not tell for nothing', () => {
    // The same rule as the commit and the status: a field that is absent
    // says nothing, and nothing is the empty list. An answer that came
    // through a transport that dropped the list is still an answer.
    const withoutList = {
      view: ANSWER.view,
    };
    expect(answerOf(withoutList)).toEqual({ ...ANSWER, degradations: [] });
    expect(answerOf({ ...ANSWER, degradations: null })).toEqual({ ...ANSWER, degradations: [] });
  });

  it('is nothing when what the run could not tell is not a list', () => {
    expect(answerOf({ ...ANSWER, degradations: 'the store could not be read' })).toBeNull();
    expect(
      answerOf({ ...ANSWER, degradations: [{ status: 'unknown', reason: 'no reason' }] }),
    ).not.toBeNull();
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'broken', reason: 'no reason' }] })).toBeNull();
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'unknown' }] })).toBeNull();
  });

  it('is nothing when what the run could not tell has no sentence', () => {
    // A degradation without a sentence to show is a check that silently did
    // nothing, and the **core** says so: the page reads the guard from the
    // core rather than spelling it out, so a blank reason refuses the
    // answer — an empty box would reach the screen otherwise.
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'unknown', reason: '' }] })).toBeNull();
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'unknown', reason: '   ' }] })).toBeNull();
    expect(
      answerOf({ ...ANSWER, degradations: [{ status: 'unknown', reason: 'the store could not be read' }] }),
    ).not.toBeNull();
  });

  it('takes the degradations the server really produces', () => {
    // The statuses of a degradation come from the core, and the page refuses
    // an answer whose degradation carries a status the core does not know: a
    // third status added to the core would turn every panel into a failure,
    // and this is the test that says so.
    const degradations = verdictDegradations({
      pr: { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 7 },
      checks: [
        {
          check: 'test-evidence',
          outcome: 'unknown',
          findings: [],
          degraded: { status: 'unknown', reason: 'the tests could not be read' },
        },
      ],
      heuristics: [],
    });
    expect(degradations.length).toBe(1);
    expect(answerOf({ ...ANSWER, degradations })).not.toBeNull();
  });

  it('takes every status the core knows', () => {
    // The guard of the page is the **core's own** closed set, and the list is
    // read from the core — not written down here: a status that was added to
    // the core is accepted, and a status that is not in it is refused.
    for (const status of DEGRADED_STATUSES) {
      expect(
        answerOf({ ...ANSWER, degradations: [{ status, reason: 'the run could not tell' }] }),
      ).not.toBeNull();
    }
    expect(
      answerOf({ ...ANSWER, degradations: [{ status: 'broken', reason: 'no reason' }] }),
    ).toBeNull();
  });
});
