/**
 * The clipboard of the panel.
 *
 * The brief is copied out of the panel and into the description of a pull
 * request, and the panel runs inside the frame of Jira: a frame may refuse
 * the clipboard, and a refusal is not a crash. The helper therefore answers
 * with a yes or a no, and never throws — and it falls back to the older way
 * of copying when the clipboard of the browser is not reachable, because a
 * brief that is on the screen may still be copied by hand.
 */

/**
 * Puts a text on the clipboard.
 *
 * @param text the text to copy
 * @returns whether the clipboard took the text
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (text === '') return false;

  const clipboard = clipboardOf();
  if (clipboard !== null) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // The browser refused: the older way is tried below.
    }
  }

  return copyBySelection(text);
}

/**
 * The clipboard of the browser, when there is one.
 *
 * @returns the clipboard, or `null` when the browser has none
 */
function clipboardOf(): { writeText: (text: string) => Promise<void> } | null {
  const navigator = globalThis.navigator as { clipboard?: { writeText?: unknown } } | undefined;
  const clipboard = navigator?.clipboard;
  if (clipboard === null || clipboard === undefined) return null;
  if (typeof clipboard.writeText !== 'function') return null;
  return clipboard as { writeText: (text: string) => Promise<void> };
}

/**
 * Copies a text by selecting it in a hidden field.
 *
 * @param text the text to copy
 * @returns whether the copy worked
 */
function copyBySelection(text: string): boolean {
  const document = globalThis.document;
  if (document === undefined) return false;

  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', 'true');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);

  try {
    field.select();
    const copied = document.execCommand('copy');
    return copied === true;
  } catch {
    return false;
  } finally {
    document.body.removeChild(field);
  }
}
