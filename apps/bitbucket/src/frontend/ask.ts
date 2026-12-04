/**
 * What the page of a panel asks the server.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which pull request the panel was opened for. A page
 * that could not read its context has nothing of its own to send — so it
 * sends an empty payload and asks anyway, and the sentence about a pull
 * request the panel could not tell comes back in the answer of the server.
 *
 * The words of the page are a **fallback** for the server, and they are sent
 * when the page has them. The write path is different: the server takes the
 * pull request from its own context, and the only thing the page has to say
 * for a run to happen is which button was pressed.
 */

import { invoke } from '@forge/bridge';

import type { PanelAnswer } from '../../../../src/core/checkPanel';
import type { PanelPayload } from '../../../../src/core/panelContext';
import { PANEL_ACTION_FIELD, PANEL_ACTION_RUN_CHECK } from '../../../../src/core/panelContext';
import { answerOf } from './answer';

/**
 * Asks the server what the check concluded about this pull request.
 *
 * The page sends what it read, when it read anything, and asks either way.
 *
 * @param payload what the page read from its own context, when it read it
 * @returns the answer of the server, or `null` when it is not one the page can show
 */
export async function askStatus(payload: PanelPayload | null): Promise<PanelAnswer | null> {
  const response = await invoke<PanelAnswer>('getCheckStatus', payload ?? {});
  return answerOf(response);
}

/**
 * Asks the server to run the check again, because a person pressed the
 * button of the panel.
 *
 * @param payload what the page read from its own context, when it read it
 * @returns the answer of the server, or `null` when it is not one the page can show
 */
export async function askRun(payload: PanelPayload | null): Promise<PanelAnswer | null> {
  const response = await invoke<PanelAnswer>('runCheckNow', {
    ...(payload ?? {}),
    // The field that names the pressed action is the **core's own**: the page
    // and the store that reads the press have to name it the same way.
    [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK,
  });
  return answerOf(response);
}
