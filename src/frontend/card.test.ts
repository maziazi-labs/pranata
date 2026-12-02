import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { cardContentOf } from './card';
import { noticeOf, stageOf } from './page';
import { REASON_MERGE_STATE_UNREADABLE } from '../modules/check/reasons';
import type { PanelAnswer } from '../core/checkPanel';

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

    expect(source).toMatch(/await askStatus\(/);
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

  it('says that it could not read when the bridge throws', () => {
    // The bridge can throw, and the card says so rather than showing an
    // empty screen: the failure is caught and the page is told that the
    // answer did not come.
    const source = readFileSync(new URL('./card.tsx', import.meta.url), 'utf8');
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    expect(load).toContain('catch {');
    expect(load).toContain('setFailed(true)');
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

    expect(load).toContain('setFailed(read === null)');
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
    const ask = load.indexOf('await askStatus(');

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
    expect(source).toContain('content === null || answer === null');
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
