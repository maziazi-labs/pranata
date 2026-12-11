import { describe, expect, it } from 'vitest';

import {
  answerToShow,
  appearanceOf,
  degradationsOf,
  degradationsToShow,
  firstRunOf,
  loadAnswer,
  noticeOf,
  slotsAfter,
  stageOf,
} from './page';
import {
  REASON_MERGE_ALREADY_MERGED,
  REASON_MERGE_BEHIND_MAIN,
  REASON_MERGE_SENT_BACK,
  REASON_MERGE_STATE_UNREADABLE,
  REASON_PANEL_FIRST_RUN,
  REASON_PANEL_RUN_FAILED,
} from '../modules/check/reasons';
import { instructionsText } from './clipboard';
import type { PanelAnswer } from '../../../../src/core/checkPanel';

/**
 * What a page of the Check module is showing.
 *
 * The pages are the same page with a different length, and the decision of
 * what a page shows is here, away from the browser: a page that spins for
 * ever because a read failed is a bug the tests hold, and a page that
 * blames the pull request for a failure of the server is another one.
 */

/** An answer of the server. */
const ANSWER: PanelAnswer = {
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

describe('the stage of a page', () => {
  it('is the wait while the server has not answered', () => {
    expect(stageOf({ answer: null, failed: false })).toBe('waiting');
  });

  it('is the answer when the server answered', () => {
    expect(stageOf({ answer: ANSWER, failed: false })).toBe('showing');
  });

  it('is the failure when the server could not answer', () => {
    expect(stageOf({ answer: null, failed: true })).toBe('failed');
  });

  it('is the answer when the server answered after a failure', () => {
    // The answer came: the page shows it, whatever happened before it.
    expect(stageOf({ answer: ANSWER, failed: true })).toBe('showing');
  });
});

describe('the sentence of a stage', () => {
  it('says that the app could not read what it remembers', () => {
    // The server knew the pull request: the server failed, and the pull
    // request is not to blame for it.
    expect(noticeOf('failed')).toBe(REASON_MERGE_STATE_UNREADABLE);
  });

  it('says nothing while it waits and while it shows an answer', () => {
    expect(noticeOf('waiting')).toBeNull();
    expect(noticeOf('showing')).toBeNull();
  });
});

describe('the answer a page shows', () => {
  it('is the answer of the read when nobody asked for one', () => {
    expect(answerToShow({ read: ANSWER, press: null })).toBe(ANSWER);
  });

  it('is the answer of the press, whichever order the two arrived in', () => {
    // A press is a person asking. The read that was asked before the press
    // must not overwrite what the press brought, and a read that arrives
    // after the press must not erase it either.
    const press: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
      degradations: [],
    };
    expect(answerToShow({ read: ANSWER, press })).toBe(press);
    expect(answerToShow({ read: null, press })).toBe(press);
  });

  it('is the answer of the read when the press brought none', () => {
    // A run that failed does not hide the state the pull request has: the
    // page shows the state and says beside it that the run failed.
    expect(answerToShow({ read: ANSWER, press: null })).toBe(ANSWER);
    expect(answerToShow({ read: null, press: null })).toBeNull();
  });

  it('is the answer of the press when the read failed after it', () => {
    // The read was asked before the press and failed after it: the press
    // answered, and the answer of the press is what the page shows. A
    // failure that came afterwards does not erase it, and the page does not
    // fall back to the sentence of a failure.
    const press: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
      degradations: [],
    };

    const shown = answerToShow({ read: null, press });

    expect(shown).toBe(press);
    expect(stageOf({ answer: shown, failed: true })).toBe('showing');
  });
});

describe('what the run could not tell', () => {
  it('is said beside the state the page shows', () => {
    // A run that could not tell something is said out loud next to the
    // standing of the pull request — not instead of it.
    const press: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
      degradations: [{ status: 'unknown', reason: 'the store could not be read' }],
    };

    expect(degradationsOf(press)).toEqual([
      { status: 'unknown', reason: 'the store could not be read' },
    ]);
    // The answer the page shows is the answer of the press, and the
    // degradations are read out of **that** answer.
    expect(degradationsOf(answerToShow({ read: ANSWER, press }))).toEqual([
      { status: 'unknown', reason: 'the store could not be read' },
    ]);
  });

  it('is nothing when the answer carries none', () => {
    expect(degradationsOf(ANSWER)).toEqual([]);
    expect(degradationsOf(null)).toEqual([]);
  });

  it('is said once, and not twice', () => {
    // One sentence is said once: a degradation that says the same words as
    // the failure the page holds is not shown beside it — the reader would
    // see the very same sentence in two boxes. The words are the **real**
    // ones — the sentence the page and the module both use — so a change
    // of that sentence cannot leave the rule behind.
    const answer: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
      degradations: [
        { status: 'unknown', reason: REASON_PANEL_RUN_FAILED },
        { status: 'unknown', reason: 'the store could not be read' },
      ],
    };

    expect(degradationsToShow(answer, REASON_PANEL_RUN_FAILED)).toEqual([
      { status: 'unknown', reason: 'the store could not be read' },
    ]);
    // And the other way round: a failure the page holds that the answer
    // does not name leaves every degradation of the answer alone.
    expect(degradationsToShow(answer, 'something else')).toEqual(answer.degradations);
    // A page that holds no failure shows everything the answer names.
    expect(degradationsToShow(answer, null)).toEqual(answer.degradations);
  });

  it('is said once, even when the answer names it twice', () => {
    // The answer may name the same sentence twice — two degradations with
    // the same words — and the reader sees it once: one sentence is said
    // once, whether the page says it on its own or the answer names it.
    const answer: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
      degradations: [
        { status: 'unknown', reason: 'the store could not be read' },
        { status: 'unknown', reason: 'the store could not be read' },
        { status: 'unknown', reason: 'the model was not available' },
      ],
    };

    expect(degradationsToShow(answer, null)).toEqual([
      { status: 'unknown', reason: 'the store could not be read' },
      { status: 'unknown', reason: 'the model was not available' },
    ]);
  });
});

describe('the load of a page', () => {
  it('brings the answer of the server when there is one', async () => {
    const loaded = await loadAnswer(async () => ANSWER);

    expect(loaded).toEqual({ answer: ANSWER, failed: false });
  });

  it('fails when the server answered nothing', async () => {
    // The bridge answered with something the page cannot show: that is not
    // an answer, and the page is told that it could not read what it
    // remembers.
    const loaded = await loadAnswer(async () => null);

    expect(loaded).toEqual({ answer: null, failed: true });
  });

  it('fails when the bridge throws', async () => {
    // The bridge fell over: the page is told, and nothing is thrown out of
    // the load — a page that falls over shows nothing at all.
    const loaded = await loadAnswer(async () => {
      throw new Error('the bridge fell over');
    });

    expect(loaded).toEqual({ answer: null, failed: true });
  });
});

describe('the slots of a page', () => {
  /** An answer of a press: a person asking. */
  const press: PanelAnswer = {
    view: { ...ANSWER.view, outcome: 'fail', badge: 'Holding' },
    degradations: [],
  };

  it('writes the read into the slot of the read', () => {
    const slots = slotsAfter({ read: null, press: null }, { kind: 'read', answer: ANSWER });

    expect(slots.read).toBe(ANSWER);
    expect(slots.press).toBeNull();
  });

  it('writes the press into the slot of the press', () => {
    const slots = slotsAfter({ read: ANSWER, press: null }, { kind: 'press', answer: press });

    expect(slots.press).toBe(press);
    expect(slots.read).toBe(ANSWER);
  });

  it('keeps the press when the read arrives after it', () => {
    // The read was asked before the press and answered after it: the answer
    // the press brought is still the answer the page shows.
    const slots = slotsAfter({ read: null, press }, { kind: 'read', answer: ANSWER });

    expect(slots.press).toBe(press);
    expect(answerToShow(slots)).toBe(press);
  });

  it('shows the press when the press arrived first', () => {
    // The order of the two arrivals does not matter: the press is a person
    // asking, and the answer the page shows is the one of the press.
    const first = slotsAfter({ read: null, press: null }, { kind: 'press', answer: press });
    const second = slotsAfter(first, { kind: 'read', answer: ANSWER });

    expect(answerToShow(second)).toBe(press);
  });

  it('replaces the answer of an earlier press', () => {
    // A second press is a person asking again: its answer is the answer the
    // page shows, and the answer of the read is left alone.
    const later: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'pass', badge: 'Cleared' },
      degradations: [],
    };
    const slots = slotsAfter({ read: ANSWER, press }, { kind: 'press', answer: later });

    expect(slots.press).toBe(later);
    expect(slots.read).toBe(ANSWER);
    expect(answerToShow(slots)).toBe(later);
  });

  it('writes a second read into the slot of the read', () => {
    // The page may ask again — the effect of the mount runs twice in
    // development, where React mounts it twice — and the second read
    // writes the slot of the read: the answer on the screen is the one of
    // the read that came last.
    const later: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'pass', badge: 'Cleared' },
      degradations: [],
    };
    const slots = slotsAfter({ read: ANSWER, press: null }, { kind: 'read', answer: later });

    expect(slots.read).toBe(later);
    expect(slots.press).toBeNull();
    // And a read that brought nothing takes the slot with it: the page
    // says that it could not read what it remembers.
    const failed = slotsAfter(slots, { kind: 'read', answer: null });

    expect(failed.read).toBeNull();
  });

  it('leaves the press alone when the press brought no answer', () => {
    // A run that failed does not hide the state the pull request has: the
    // slot of the press is left as it was.
    const slots = slotsAfter({ read: ANSWER, press }, { kind: 'press', answer: null });

    expect(slots.press).toBe(press);
    expect(slots.read).toBe(ANSWER);
  });
});

describe('the copy of the things to fix', () => {
  it('is taken from the view that is shown', () => {
    // The page shows the answer of the press when there is one, and the copy
    // is taken from the view that is shown: a copy that took another view
    // would paste the things to fix of a pull request the page is not
    // showing.
    const press: PanelAnswer = {
      view: {
        ...ANSWER.view,
        outcome: 'fail',
        badge: 'Holding',
        failures: ['No test file changed.'],
      },
      degradations: [],
    };
    const slots = slotsAfter({ read: ANSWER, press: null }, { kind: 'press', answer: press });
    const shown = answerToShow(slots);

    expect(shown).toBe(press);
    expect(shown?.view.failures).toEqual(['No test file changed.']);
    expect(instructionsText(shown?.view ?? ANSWER.view)).toBe('No test file changed.');
  });
});

describe('the colour of a badge', () => {
  it('is the colour of what the page concluded', () => {
    // The panel and the card show the same badge about the same state, and
    // the colour is decided in one place so that the two cannot drift apart.
    expect(appearanceOf('pass')).toBe('success');
    expect(appearanceOf('fail')).toBe('danger');
    expect(appearanceOf('unknown')).toBe('warning');
    expect(appearanceOf('skipped')).toBe('neutral');
  });
});

describe('the sentence a page shows the first time', () => {
  /** An answer for a pull request nobody has checked. */
  const NOT_CHECKED: PanelAnswer = {
    view: {
      ...ANSWER.view,
      outcome: 'skipped',
      badge: 'Not checked',
      headline: "Couldn't check this one — Pranata has not checked this pull request yet.",
      status: null,
    },
    degradations: [],
  };

  /** A pull request the Lead sent back. */
  const SENT_BACK: PanelAnswer = {
    view: {
      ...ANSWER.view,
      outcome: 'skipped',
      badge: 'Sent back',
      status: 'RETURNED_FOR_FIX',
      headline: REASON_MERGE_SENT_BACK,
    },
    degradations: [],
  };

  /** A pull request `main` has moved past. */
  const BEHIND_MAIN: PanelAnswer = {
    view: {
      ...ANSWER.view,
      outcome: 'skipped',
      badge: 'Behind main',
      status: 'OUTDATED_WITH_MAIN',
      headline: REASON_MERGE_BEHIND_MAIN,
    },
    degradations: [],
  };

  /** A pull request that already landed. */
  const MERGED: PanelAnswer = {
    view: {
      ...ANSWER.view,
      outcome: 'skipped',
      badge: 'Merged',
      status: 'MERGED',
      headline: REASON_MERGE_ALREADY_MERGED,
    },
    degradations: [],
  };

  it('is shown beside a badge that says nothing has been checked', () => {
    // The person meeting the app for the first time needs to know that the
    // check starts on its own and where the key goes. The badge on its own
    // is true and useless.
    expect(firstRunOf(NOT_CHECKED)).toBe(REASON_PANEL_FIRST_RUN);
  });

  it('is not shown on a clearance or a hold, which already say what happened', () => {
    // Advice on top of a verdict is noise, and the rubric counts noise
    // against the app.
    expect(firstRunOf(ANSWER)).toBeNull();
    const holding: PanelAnswer = {
      view: {
        ...ANSWER.view,
        outcome: 'fail',
        badge: 'Holding',
        status: 'NEEDS_FIX',
        failures: ['No test file.'],
      },
      degradations: [],
    };
    expect(firstRunOf(holding)).toBeNull();
  });

  it('is not shown on a verdict whose outcome is skipped and whose status is set', () => {
    // Sent back, behind `main`, and already merged all carry `outcome:
    // 'skipped'` with a status of their own. A gate keyed on the outcome
    // instead of the status would pass every other test here and still put
    // first-run advice under a real verdict.
    expect(firstRunOf(SENT_BACK)).toBeNull();
    expect(firstRunOf(BEHIND_MAIN)).toBeNull();
    expect(firstRunOf(MERGED)).toBeNull();
  });

  it('is not shown when the state could not be read, which is a failure and not a first run', () => {
    // `unknown` means the store could not be read. Telling that person how a
    // check starts would bury the sentence that says something went wrong.
    const unreadable: PanelAnswer = {
      view: { ...ANSWER.view, outcome: 'unknown', badge: 'Unknown', status: null },
      degradations: [],
    };
    expect(firstRunOf(unreadable)).toBeNull();
  });

  it('is not shown before an answer arrived', () => {
    expect(firstRunOf(null)).toBeNull();
  });
});
