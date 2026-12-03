/**
 * The clipboard of the browser, and what a copy of the things to fix says.
 *
 * The page runs in the frame of the platform, and the clipboard is not
 * always there. The type is written down here rather than taken from the
 * browser's own: the app does not depend on a library of the browser.
 *
 * The copy is a **helper** and never a promise: the things to fix are on
 * the screen either way, so a clipboard that is out of reach costs the
 * person nothing — they take the text by hand.
 */

import type { PanelView } from '../../../../src/core/checkPanel';
import { REASON_PANEL_COPIED, REASON_PANEL_COPY_FAILED } from '../modules/check/reasons';

/** The clipboard of the browser. */
export interface Clipboard {
  /** Takes a text to the clipboard. */
  writeText: (text: string) => Promise<void>;
}

/**
 * The clipboard of the browser, when it has one.
 *
 * @returns the clipboard, or `null` when the browser has none
 */
export function clipboardOf(): Clipboard | null {
  const holder = globalThis as unknown as {
    navigator?: { clipboard?: Clipboard };
  };
  return holder.navigator?.clipboard ?? null;
}

/**
 * The text of the things to fix.
 *
 * The text is decided here, away from the page: one thing to fix per line,
 * so that the text that reaches the clipboard is the text the page showed.
 *
 * @param view the view the page shows
 * @returns the text of the things to fix
 */
export function instructionsText(view: PanelView): string {
  return view.failures.join('\n');
}

/**
 * Takes a text to the clipboard.
 *
 * @param text the text to copy
 * @param clipboard the clipboard of the browser, when it has one
 * @returns the sentence a person reads about the copy
 */
export async function copyText(text: string, clipboard: Clipboard | null): Promise<string> {
  if (clipboard === null) {
    return REASON_PANEL_COPY_FAILED;
  }
  try {
    await clipboard.writeText(text);
    return REASON_PANEL_COPIED;
  } catch {
    // The clipboard was out of reach. The text is on the screen, so the
    // person can take it by hand.
    return REASON_PANEL_COPY_FAILED;
  }
}
