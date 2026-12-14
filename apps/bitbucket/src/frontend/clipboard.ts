/**
 * The text the clipboard carries.
 *
 * The page runs in the frame of the platform, and a page that renders
 * natively has **no clipboard of the browser** to reach for: there is no
 * `navigator.clipboard` and no `document` to select a text in. A button that
 * copies by itself therefore fails on every press, and a button that always
 * fails is worse than no button at all.
 *
 * The things to fix are therefore shown in a code block, which carries the
 * copy button of the platform — the copy is the one the platform makes, and
 * it works. This module holds the **text** that is copied, decided here and
 * not in the page, so that the text that reaches the clipboard is the text
 * the page showed.
 */

import type { PanelView } from '../../../../src/core/checkPanel';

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
