/**
 * What the page of the Decide modal asks the server.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which pull request the modal was opened for. A page
 * that could not read its context has nothing of its own to send — so it
 * sends an empty payload and asks anyway, and the sentence about a pull
 * request the page could not tell comes back in the answer of the server.
 *
 * The **definition** the page asks is the one the action names, and the
 * name is the core's own: the page does not know what a proposal is called
 * on the server, and it does not have to.
 *
 * A bridge that throws is a bridge that could not answer: the page is told
 * that the answer did not come, and it does not fall over with it. The
 * asks hold the failure, and the page has no catch of its own.
 */

import { invoke } from '@forge/bridge';

import { LEAD_ACTION_FIELD, leadModalDefinitionOf } from '../../../../src/core/decideModal';
import type { LeadModalView } from '../../../../src/core/decideModal';
import type { PanelPayload } from '../../../../src/core/panelContext';
import { readModalView } from './decideAnswer';

/**
 * The draft the Lead is holding, as the page holds it.
 *
 * It is the **editable** part of the draft: the lines the Lead changed and
 * the owner they named. The digest of the plan is in it as well, because
 * the confirmation has to name the plan the Lead read.
 */
export interface LeadDraftState {
  /** The lines of the draft, one per entry. */
  lines: string[];
  /** The owner the Lead named. */
  owner: string;
  /** Which of the two decisions the draft is about. */
  intent: 'split' | 'fix';
  /** The digest of the plan the Lead read. */
  proposalId: string;
}

/**
 * Asks the server what the modal shows.
 *
 * @param target what the page read of its own context, when it read it
 * @returns the view, or `null` when there is none the page can show
 */
export async function askModal(target: PanelPayload | null): Promise<LeadModalView | null> {
  try {
    const response = await invoke<unknown>('getDecideModal', target ?? {});
    return readModalView(response);
  } catch {
    // The bridge could not answer: the page is told that there is no view,
    // and it shows the sentence of a failed load instead of an empty screen.
    return null;
  }
}

/**
 * Asks the server to do what the button the Lead pressed says.
 *
 * The action names the definition, and the draft travels with the press:
 * the lines and the owner the Lead wrote are the fields of the plan, and
 * the server is the one that writes the plan.
 *
 * @param action the name of the action that was pressed
 * @param target what the page read of its own context, when it read it
 * @param draft the draft the Lead is holding, when there is one
 * @returns the view, or `null` when there is none the page can show
 */
export async function askLeadModal(
  action: string,
  target: PanelPayload | null,
  draft: LeadDraftState | null,
): Promise<LeadModalView | null> {
  const definition = leadModalDefinitionOf(action);
  if (definition === null) {
    // The action is not one of the modal's own: nothing is asked.
    return null;
  }
  try {
    const response = await invoke<unknown>(definition, {
      ...(target ?? {}),
      [LEAD_ACTION_FIELD]: action,
      ...(draft === null
        ? {}
        : {
            lines: draft.lines,
            owner: draft.owner,
            intent: draft.intent,
            proposalId: draft.proposalId,
          }),
    });
    return readModalView(response);
  } catch {
    return null;
  }
}
