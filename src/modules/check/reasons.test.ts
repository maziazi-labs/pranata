import { describe, expect, it } from 'vitest';

import { REASON_PANEL_HOLD_NO_FIX, panelHoldingHeadline } from './reasons';

/**
 * The sentences of the panel.
 *
 * The sentences are written once, in `reasons.ts`, and the naming document
 * fixes them. This test holds the one sentence that has a **rule** in it:
 * the count of a hold is the count of the things a person could act on, and
 * a hold that names nothing says so rather than counting nothing.
 */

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
