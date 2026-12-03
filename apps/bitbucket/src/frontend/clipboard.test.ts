import { describe, expect, it, vi } from 'vitest';

import { clipboardOf, copyText, instructionsText } from './clipboard';
import { REASON_PANEL_COPIED, REASON_PANEL_COPY_FAILED } from '../modules/check/reasons';
import type { PanelView } from '../../../../src/core/checkPanel';

/**
 * The clipboard of the browser, and what a copy of the things to fix says.
 *
 * The copy is a helper and never a promise: the things to fix are on the
 * screen either way, so a clipboard that is out of reach costs the person
 * nothing — they take the text by hand.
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

  it('is the text that reaches the clipboard', async () => {
    const written: string[] = [];

    await copyText(instructionsText(VIEW), {
      writeText: async (text: string) => {
        written.push(text);
      },
    });

    expect(written).toEqual([instructionsText(VIEW)]);
  });
});

describe('the clipboard of the browser', () => {
  it('is the clipboard of the browser, when it has one', () => {
    const clipboard = { writeText: async (): Promise<void> => undefined };
    vi.stubGlobal('navigator', { clipboard });

    try {
      expect(clipboardOf()).toBe(clipboard);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is nothing when the browser has none', () => {
    // The page runs in the frame of the platform, and the clipboard is not
    // always there: a copy that has no clipboard says so, and the person
    // takes the text by hand.
    vi.stubGlobal('navigator', {});

    try {
      expect(clipboardOf()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('copying the things to fix', () => {
  it('says that the text reached the clipboard', async () => {
    const written: string[] = [];

    const notice = await copyText('No test file changed.', {
      writeText: async (text: string) => {
        written.push(text);
      },
    });

    expect(written).toEqual(['No test file changed.']);
    expect(notice).toBe(REASON_PANEL_COPIED);
  });

  it('says that the clipboard was out of reach when there is none', async () => {
    expect(await copyText('No test file changed.', null)).toBe(REASON_PANEL_COPY_FAILED);
  });

  it('says that the clipboard was out of reach when the write throws', async () => {
    const notice = await copyText('No test file changed.', {
      writeText: async () => {
        throw new Error('the clipboard refused the text');
      },
    });

    expect(notice).toBe(REASON_PANEL_COPY_FAILED);
  });
});
