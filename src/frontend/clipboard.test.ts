import { describe, expect, it } from 'vitest';

import { copyText } from './clipboard';
import { REASON_PANEL_COPIED, REASON_PANEL_COPY_FAILED } from '../modules/check/reasons';

/**
 * The clipboard of the browser, and what a copy of the things to fix says.
 *
 * The copy is a helper and never a promise: the things to fix are on the
 * screen either way, so a clipboard that is out of reach costs the person
 * nothing — they take the text by hand.
 */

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
