import { describe, expect, it } from 'vitest';

import { noticeOf, stageOf } from './page';
import {
  REASON_MERGE_STATE_UNREADABLE,
  REASON_PANEL_NO_TARGET,
} from '../modules/check/reasons';

/**
 * What a page of the Check module is showing.
 *
 * The pages are the same page with a different length, and the decision of
 * what a page shows is here, away from the browser: a page that spins for
 * ever because a read failed is a bug the tests hold, and a page that
 * blames the pull request for a failure of the server is another one.
 */

describe('the stage of a page', () => {
  it('is the wait when the page is still asking', () => {
    expect(stageOf({ hasTarget: true, answer: null, failed: false })).toBe('waiting');
  });

  it('is the answer when the server answered', () => {
    expect(
      stageOf({
        hasTarget: true,
        answer: {
          view: {
            outcome: 'pass',
            badge: 'Cleared',
            headline: 'Cleared for review',
            failures: [],
            checkedAt: null,
            status: 'READY_FOR_LEAD',
          },
          degradations: [],
        },
        failed: false,
      }),
    ).toBe('showing');
  });

  it('is the failure when the server could not answer', () => {
    expect(stageOf({ hasTarget: true, answer: null, failed: true })).toBe('failed');
  });

  it('is the missing pull request when the page does not know one', () => {
    expect(stageOf({ hasTarget: false, answer: null, failed: false })).toBe('no-target');
    expect(stageOf({ hasTarget: false, answer: null, failed: true })).toBe('no-target');
  });
});

describe('the sentence of a stage', () => {
  it('says that the page could not tell which pull request it is about', () => {
    expect(noticeOf('no-target')).toBe(REASON_PANEL_NO_TARGET);
  });

  it('says that the app could not read what it remembers', () => {
    // The page knows the pull request: the server failed, and the pull
    // request is not to blame for it.
    expect(noticeOf('failed')).toBe(REASON_MERGE_STATE_UNREADABLE);
  });

  it('says nothing while it waits and while it shows an answer', () => {
    expect(noticeOf('waiting')).toBeNull();
    expect(noticeOf('showing')).toBeNull();
  });
});
