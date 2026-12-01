import { describe, expect, it } from 'vitest';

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
    expect(answerOf({ view: 'not a view' })).toBeNull();
    expect(answerOf({})).toBeNull();
  });

  it('is nothing when the things to fix are not a list of sentences', () => {
    // The page reads `view.failures.length` without a guard of its own: an
    // answer that arrives without a list would throw inside the render.
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: 'one thing' } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: [1, 2] } })).toBeNull();
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, failures: undefined } })).toBeNull();
  });

  it('is nothing when the outcome is not one the core knows', () => {
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, outcome: 'maybe' } })).toBeNull();
  });

  it('is nothing when the status is not one the core knows', () => {
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, status: 'WHATEVER' } })).toBeNull();
  });

  it('is nothing when the commit is neither a sentence nor nothing', () => {
    expect(answerOf({ ...ANSWER, view: { ...ANSWER.view, checkedAt: 42 } })).toBeNull();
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

  it('is nothing when what the run could not tell is not a list', () => {
    expect(answerOf({ ...ANSWER, degradations: 'the store could not be read' })).toBeNull();
    expect(
      answerOf({ ...ANSWER, degradations: [{ status: 'unknown', reason: 'no reason' }] }),
    ).not.toBeNull();
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'broken', reason: 'no reason' }] })).toBeNull();
    expect(answerOf({ ...ANSWER, degradations: [{ status: 'unknown' }] })).toBeNull();
  });
});
