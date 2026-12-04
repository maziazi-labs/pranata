import { describe, expect, it } from 'vitest';

import { REASON_PANEL_HOLD_NO_FIX, checkedAtSentence, panelHoldingHeadline } from './reasons';

/**
 * The sentences of the panel.
 *
 * The sentences are written once, in `reasons.ts`, and the naming document
 * fixes them. This test holds the one sentence that has a **rule** in it:
 * the count of a hold is the count of the things a person could act on, and
 * a hold that names nothing says so rather than counting nothing. And it
 * holds the sentence that names the commit a state was reached at: a commit
 * is named only when it looks like one.
 */

describe('the sentence that names the commit', () => {
  it('names a commit of seven characters', () => {
    // Seven characters is the shortest a commit may be, and it is named
    // whole: the sentence shows the short form of the commit.
    expect(checkedAtSentence('abc1234')).toBe('Checked at commit abc1234.');
  });

  it('names the short form of a longer commit', () => {
    expect(checkedAtSentence('abc1234def5678')).toBe('Checked at commit abc1234.');
    // Forty characters is the longest a commit may be, and it is named by
    // its short form as well.
    expect(checkedAtSentence('a'.repeat(40))).toBe(`Checked at commit ${'a'.repeat(7)}.`);
  });

  it('names no commit that is not one', () => {
    // Six characters is too short, and forty-one is too long: a commit that
    // is not one names no commit, rather than a sentence about a commit
    // that was never there.
    expect(checkedAtSentence('abc123')).toBeNull();
    expect(checkedAtSentence('a'.repeat(41))).toBeNull();
    expect(checkedAtSentence('not a commit')).toBeNull();
  });
});

describe('the headline of a hold', () => {
  it('names how many things there are to fix', () => {
    expect(panelHoldingHeadline(1)).toBe('Holding — 1 thing to fix first');
    expect(panelHoldingHeadline(3)).toBe('Holding — 3 things to fix first');
  });

  it('says that it did not say what to fix when there is nothing to fix', () => {
    // A count of nothing is not a clearance and not a hold that named
    // something: the panel says that it did not say what to fix.
    expect(panelHoldingHeadline(0)).toBe(REASON_PANEL_HOLD_NO_FIX);
    expect(REASON_PANEL_HOLD_NO_FIX).toBe('Holding — it did not say what to fix.');
  });
});
