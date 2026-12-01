import { describe, expect, it } from 'vitest';

import { answerOf } from './answer';

/**
 * The answer of the server, as the page receives it.
 *
 * The platform wraps the answer in an envelope when it sends metadata with
 * it and sends it on its own when it does not. A page that reads only one of
 * the two shapes shows nothing half the time, so the reading of both is
 * here, away from the page.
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
});
