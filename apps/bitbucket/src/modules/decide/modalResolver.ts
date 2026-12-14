/**
 * The resolver of the Decide modal.
 *
 * Five definitions, and the difference between them is the whole design:
 *
 * - `getDecideModal` **reads.** It shows what the check found, the reading
 *   guide and the drift, and it writes nothing: no key, no claim, no model.
 *   Opening the modal goes through this definition and through nothing else.
 * - `proposeLeadAction` **proposes.** A proposal is a pure function of what
 *   the Lead asked for, so a draft may be read, changed and read again as
 *   often as the Lead likes — and nothing outside the modal is written.
 * - `saveLeadDraft` **saves the draft.** It is another proposal, so the
 *   digest of the draft is the digest of what the Lead is about to confirm.
 * - `cancelLeadModal` **closes.** It is a press like any other, and it
 *   writes nothing at all.
 * - `confirmLeadAction` **decides.** It is the only definition that writes
 *   outside the modal, and it does so only when a person confirmed.
 *
 * The pull request comes from the **server's own context** — the context of
 * the platform names the pull request the modal was opened for — and the
 * words of the page are only a fallback. A write is only made for a pull
 * request the server itself knows.
 *
 * Every definition asks for **its own action** and refuses the rest: the
 * closed set of them lives in `src/core/decideModal.ts`, and a request that
 * names another action is refused — the page names the action it pressed,
 * and a name the app does not know is not a press of its button. A request
 * that names no action of the definition is answered with what the modal
 * shows, and nothing is written.
 *
 * Neither definition throws, and neither holds a catch of its own: the
 * **module** is the one that holds the failures it knows about.
 */

import Resolver from '@forge/resolver';

import {
  isLeadModalAction,
  LEAD_ACTION_CANCEL,
  LEAD_ACTION_CONFIRM,
  LEAD_ACTION_PROPOSE_FIX,
  LEAD_ACTION_PROPOSE_SPLIT,
  LEAD_ACTION_SAVE_DRAFT,
  leadModalHeadline,
  readLeadAction,
  readLeadIntent,
  readLeadLines,
  readLeadOwner,
  readLeadProposalId,
  REASON_MODAL_NO_GUIDE,
  REASON_MODAL_NO_TARGET,
} from '../../../../../src/core/decideModal';
import type { LeadModalPayload, LeadModalView } from '../../../../../src/core/decideModal';
import {
  readPanelContextTarget,
  readPanelPayloadTarget,
  readPanelWorkspace,
} from '../../../../../src/core/panelContext';
import { leadPressScope } from '../../../../../src/data/kvsStore';
import { repositoryRefOf } from '../../api/repositoryRef';
import { confirmLeadAction, proposeLeadAction, readLeadModal } from './modal';
import type { LeadModalTarget } from './modal';

const resolver = new Resolver();

/**
 * Shows the modal.
 *
 * @param request what the page asked
 * @returns what the modal shows
 */
resolver.define<LeadModalPayload, LeadModalView>('getDecideModal', async (request) => {
  const target = targetOf(request.payload, request.context);
  if (target === null) {
    return emptyView();
  }
  return readLeadModal(target);
});

/**
 * Proposes a Lead decision, and shows the draft.
 *
 * @param request what the page asked
 * @returns what the modal shows, with the draft in it
 */
resolver.define<LeadModalPayload, LeadModalView>('proposeLeadAction', async (request) => {
  const action = readLeadAction(request.payload);
  if (action !== LEAD_ACTION_PROPOSE_SPLIT && action !== LEAD_ACTION_PROPOSE_FIX) {
    // The request names no proposal of the modal: nothing is proposed.
    const target = targetOf(request.payload, request.context);
    return target === null ? emptyView() : readLeadModal(target);
  }

  const target = targetOf(request.payload, request.context);
  if (target === null) {
    return emptyView();
  }

  return proposeLeadAction({
    target,
    intent: action === LEAD_ACTION_PROPOSE_SPLIT ? 'split' : 'fix',
    // The Lead has not touched a draft yet: the lines are the ones the app
    // knows, and the modal is the one that says which ones those are.
    lines: null,
    owner: null,
  });
});

/**
 * Saves the draft the Lead changed, and shows it again.
 *
 * @param request what the page asked
 * @returns what the modal shows, with the draft in it
 */
resolver.define<LeadModalPayload, LeadModalView>('saveLeadDraft', async (request) => {
  const action = readLeadAction(request.payload);
  if (action !== LEAD_ACTION_SAVE_DRAFT) {
    const target = targetOf(request.payload, request.context);
    return target === null ? emptyView() : readLeadModal(target);
  }

  const target = targetOf(request.payload, request.context);
  if (target === null) {
    return emptyView();
  }

  const intent = readLeadIntent(request.payload);
  if (intent === null) {
    // The request names no decision: there is no draft to save.
    return readLeadModal(target);
  }

  return proposeLeadAction({
    target,
    intent,
    lines: readLeadLines(request.payload),
    owner: readLeadOwner(request.payload),
  });
});

/**
 * Closes the modal without deciding anything.
 *
 * @param request what the page asked
 * @returns what the modal shows
 */
resolver.define<LeadModalPayload, LeadModalView>('cancelLeadModal', async (request) => {
  const action = readLeadAction(request.payload);
  const target = targetOf(request.payload, request.context);
  if (target === null) {
    return emptyView();
  }
  if (action !== LEAD_ACTION_CANCEL) {
    return readLeadModal(target);
  }
  // A cancel is a press like any other, and it writes nothing: the draft is
  // dropped, and the pull request is left exactly as it was.
  return readLeadModal(target);
});

/**
 * Carries a Lead decision out.
 *
 * @param request what the page asked
 * @returns what the modal shows
 */
resolver.define<LeadModalPayload, LeadModalView>('confirmLeadAction', async (request) => {
  const action = readLeadAction(request.payload);
  if (action !== null && !isLeadModalAction(action)) {
    // The request names no action of the modal: nothing was pressed.
    const target = targetOf(request.payload, request.context);
    return target === null ? emptyView() : readLeadModal(target);
  }

  const target = targetOf(request.payload, request.context);
  if (target === null) {
    return emptyView();
  }

  const intent = readLeadIntent(request.payload);
  if (intent === null) {
    // The request names no decision: there is nothing to confirm.
    return readLeadModal(target);
  }

  if (action !== LEAD_ACTION_CONFIRM) {
    // The request names no action of the modal: nothing was pressed.
    return readLeadModal(target);
  }

  const scope = leadPressScope(request);

  return confirmLeadAction({
    target,
    intent,
    lines: readLeadLines(request.payload),
    owner: readLeadOwner(request.payload),
    proposalId: readLeadProposalId(request.payload),
    confirmed: true,
    scope,
  });
});

export const handler = resolver.getDefinitions();

/**
 * The pull request the modal is about.
 *
 * The server's own context first, the words of the page as a fallback — the
 * same order the Check panel reads them in.
 *
 * The repository carries the **workspace** whenever the context names one:
 * the platform answers a repository under its workspace and its slug and
 * never under the repository alone, and the workspace of the site is in the
 * context whether the pull request was named there or in the payload.
 *
 * @param payload what the page sent
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when none is named
 */
function targetOf(payload: unknown, context: unknown): LeadModalTarget | null {
  const workspace = readPanelWorkspace(context);
  const fromContext = readPanelContextTarget(context);
  if (fromContext !== null) {
    return {
      pr: { repoUuid: fromContext.repoUuid, prId: fromContext.prId },
      repository: repositoryRefOf(fromContext.repoUuid, {
        workspace: fromContext.workspace ?? workspace ?? undefined,
      }),
    };
  }
  const fromPayload = readPanelPayloadTarget(payload);
  if (fromPayload === null) return null;
  return {
    pr: { repoUuid: fromPayload.repoUuid, prId: fromPayload.prId },
    repository: repositoryRefOf(fromPayload.repoUuid, { workspace: workspace ?? undefined }),
  };
}

/**
 * What the modal shows when it does not know which pull request it is about.
 *
 * @returns the view
 */
function emptyView(): LeadModalView {
  return {
    stage: 'reading',
    status: null,
    headline: leadModalHeadline('reading'),
    guide: { kind: 'unknown', reason: REASON_MODAL_NO_GUIDE },
    drift: { notices: [], reason: null },
    failures: [],
    draft: null,
    sentence: REASON_MODAL_NO_TARGET,
  };
}
