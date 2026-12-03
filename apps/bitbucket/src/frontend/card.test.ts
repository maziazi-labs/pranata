import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cardContentOf } from './cardContent';
import { appearanceOf, loadAnswer, noticeOf, stageOf } from './page';
import {
  PANEL_BADGE_BEHIND_MAIN,
  PANEL_BADGE_MERGED,
  PANEL_BADGE_SENT_BACK,
  REASON_MERGE_ALREADY_MERGED,
  REASON_MERGE_BEHIND_MAIN,
  REASON_MERGE_SENT_BACK,
  REASON_MERGE_STATE_UNREADABLE,
} from '../modules/check/reasons';
import type { PanelAnswer } from '../../../../src/core/checkPanel';

/**
 * What the card of a pull request shows.
 *
 * The rule is one sentence: **the badge and the headline, and nothing
 * else**. The content is decided away from the page, so it is held here —
 * and the page itself is held by reading it, because a card that grew a
 * button or a list of the things to fix would break the rule while every
 * other test stayed green.
 */

/** An answer of the server. */
const ANSWER: PanelAnswer = {
  view: {
    outcome: 'fail',
    badge: 'Holding',
    headline: 'Holding — 1 thing to fix first',
    failures: ['No test file changed.'],
    checkedAt: 'Checked at commit abc1234.',
    status: 'NEEDS_FIX',
  },
  degradations: [],
};

describe('what the card shows', () => {
  it('is the badge and the headline', () => {
    expect(cardContentOf(ANSWER)).toEqual({
      badge: 'Holding',
      headline: 'Holding — 1 thing to fix first',
    });
  });

  it('is nothing when there is no answer', () => {
    expect(cardContentOf(null)).toBeNull();
  });

  it('holds nothing else', () => {
    // The card shows two words. The things to fix, the commit and the
    // degradations belong to the panel.
    const content = cardContentOf(ANSWER);

    expect(Object.keys(content ?? {}).sort()).toEqual(['badge', 'headline']);
  });
});

describe('the page of the card', () => {
  it('says that it could not read what it remembers when the server does not answer', () => {
    // The card that could not read says so in a sentence, and it does not
    // blame the pull request for it.
    expect(stageOf({ answer: null, failed: true })).toBe('failed');
    expect(noticeOf('failed')).toBe(REASON_MERGE_STATE_UNREADABLE);

    // And the page shows that sentence when it has nothing of its own.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');
    expect(source).toContain('{stageNotice}');
  });

  it('asks the server even when it could not read its own context', () => {
    // The server reads the context of the platform itself, and it is the
    // server that knows which pull request the card was opened for: a card
    // that could not read its own context still asks.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');

    expect(source).toMatch(/askStatus\(/);
    // The payload is not checked before the question is asked: every way of
    // writing that guard is refused, because a guard spelled another way
    // would break the behaviour this test names and leave the test green.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    expect(load).not.toMatch(/if\s*\([^)]*payload/);
    expect(load).not.toMatch(/payload\s*&&/);
    expect(load).not.toMatch(/payload\s*\?/);
    expect(load).not.toMatch(/\?\s*payload/);
  });

  it('says that it could not read when the bridge throws', async () => {
    // The bridge can throw, and the card says so rather than showing an
    // empty screen: the load holds the failure, the page is told that the
    // answer did not come, and the page shows the sentence of a failure.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    expect(load).toContain('loadAnswer(');
    expect(load).toContain('setFailed(loaded.failed)');
    // And the page has no catch of its own: the reader of the context never
    // throws, and the bridge is asked through the load.
    expect(load).not.toContain('catch {');
    // The behaviour of the load itself is held by `page.test.ts`: a bridge
    // that throws and an answer that is not one the page can show are the
    // same thing, and the page is told.
    const failed = await loadAnswer(async () => {
      throw new Error('the bridge fell over');
    });
    expect(failed).toEqual({ answer: null, failed: true });
  });

  it('says that it could not read when the server answers nothing', () => {
    // The bridge answered with nothing at all: that is not an answer, and
    // the card tells the page so — it does not spin for ever, and it does
    // not blame the pull request for it.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    expect(load).toContain('setFailed(loaded.failed)');
    // And the page says the sentence of a failure when there is no answer
    // of its own to show.
    expect(stageOf({ answer: null, failed: true })).toBe('failed');
    expect(noticeOf('failed')).toBe(REASON_MERGE_STATE_UNREADABLE);
  });

  it('asks nothing when the card was taken off the screen', () => {
    // The card may be taken off the screen while it is reading its own
    // context: there is nobody left to read the answer, and the request is
    // not made. The panel's page keeps the same rule.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    const guard = load.indexOf('if (!live) return;');
    const ask = load.indexOf('askStatus(');

    expect(guard).toBeGreaterThan(-1);
    expect(ask).toBeGreaterThan(guard);
  });

  it('never spells a word of the core’s vocabulary of its own', () => {
    // The colour of the badge follows the outcome of the **answer the card
    // holds**: the card names no outcome of the core itself, and it never
    // colours a badge it has no answer for.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');

    expect(source).not.toContain("'unknown'");
    expect(source).not.toContain('??');
    expect(source).toContain('appearanceOf(answer.view.outcome)');
  });

  it('guards once, and it guards the answer itself', () => {
    // One guard, and it is the answer: there is an answer, or there is
    // nothing to show but the sentence of the stage the card is in. A guard
    // that named two things would hide a change in one of them — the card
    // would show the sentence of a failure where it should show the badge.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');

    expect(source).toContain('if (answer === null) {');
    expect(source).not.toContain('content === null');
  });

  it('shows the badge and the headline of a state the check did not decide', () => {
    // The card of a pull request that was sent back, that is behind `main`,
    // or that was merged says which of those it is — in the words of the
    // module, and in the order the module names them.
    const states = [
      { badge: PANEL_BADGE_SENT_BACK, headline: REASON_MERGE_SENT_BACK },
      { badge: PANEL_BADGE_BEHIND_MAIN, headline: REASON_MERGE_BEHIND_MAIN },
      { badge: PANEL_BADGE_MERGED, headline: REASON_MERGE_ALREADY_MERGED },
    ];

    for (const state of states) {
      const content = cardContentOf({
        view: {
          outcome: 'skipped',
          badge: state.badge,
          headline: state.headline,
          failures: [],
          checkedAt: null,
          status: null,
        },
        degradations: [],
      });

      expect(content?.badge, state.badge).toBe(state.badge);
      expect(content?.headline, state.badge).toBe(state.headline);
    }
  });

  it('colours the badge by the outcome of the answer it holds', () => {
    // A state the check did not decide is not a pass and not a failure, and
    // the card says so with the colour of the core: `skipped` is the colour
    // that says "the check decided nothing" without pretending otherwise.
    const skipped = cardContentOf({
      view: {
        outcome: 'skipped',
        badge: PANEL_BADGE_SENT_BACK,
        headline: REASON_MERGE_SENT_BACK,
        failures: [],
        checkedAt: null,
        status: 'RETURNED_FOR_FIX',
      },
      degradations: [],
    });

    expect(skipped?.badge).toBe(PANEL_BADGE_SENT_BACK);
    expect(appearanceOf('skipped')).toBe('neutral');
  });

  it('asks the read of the server, and never the run', () => {
    // The card is the short form of the panel, and it is a **read**: it asks
    // the definition that reads the state, and that definition writes
    // nothing. A card that asked for a run would spend a credit of the app
    // on every pull request a person looked at.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');

    expect(source).toContain('askStatus(');
    expect(source).not.toContain('askRun(');
  });

  it('holds no button and lists nothing', () => {
    // The card is read in a list of pull requests: it has no button of its
    // own, and it does not list the things to fix.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');

    expect(source).not.toContain('Button');
    expect(source).not.toContain('failures');
    expect(source).not.toContain('Clipboard');
  });
});
