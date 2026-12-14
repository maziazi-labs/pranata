import { describe, expect, it } from 'vitest';

import { instructionsText } from './clipboard';
import type { PanelView } from '../../../../src/core/checkPanel';

/**
 * The text the clipboard carries.
 *
 * The things to fix are shown in a code block, and the copy button of the
 * platform carries that text. The page that renders natively has no
 * clipboard of the browser of its own, so the text is decided here and shown
 * as it is — the copy the platform makes is the one that works.
 */

/** A view that holds two things to fix. */
const VIEW: PanelView = {
  outcome: 'fail',
  badge: 'Holding',
  headline: 'Holding — 2 things to fix first',
  failures: ['No test file changed.', 'The reason of the change is not written down.'],
  checkedAt: null,
  status: 'NEEDS_FIX',
};

describe('the text of the things to fix', () => {
  it('is one thing to fix per line', () => {
    // The text is decided away from the page: one thing per line, so that
    // the text that reaches the clipboard is the text the page showed.
    expect(instructionsText(VIEW)).toBe(
      'No test file changed.\nThe reason of the change is not written down.',
    );
  });

  it('is empty when there is nothing to fix', () => {
    expect(instructionsText({ ...VIEW, failures: [] })).toBe('');
  });
});
