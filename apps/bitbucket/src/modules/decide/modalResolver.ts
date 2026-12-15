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
 * words of the page are **not** a fallback: the page is not trusted to name
 * a pull request, and a pull request named by the page would be one the app
 * reads for a person who may not read it (ECOHELP-195876).
 *
 * Before the modal reads anything, the platform is asked **as the person**
 * whether that person may read the pull request. The app holds the site's
 * own read permission, so a read made as the app would answer "yes" to
 * everybody and guard nothing.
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
  LEAD_ACTION_GENERATE_GUIDE,
  LEAD_ACTION_PROPOSE_FIX,
  LEAD_ACTION_PROPOSE_SPLIT,
  LEAD_ACTION_SAVE_DRAFT,
  leadModalHeadline,
  readLeadAction,
  readLeadIntent,
  readLeadLines,
  readLeadOwner,
  readLeadProposalId,
  REASON_MODAL_NO_ACCESS,
  REASON_MODAL_NO_GUIDE,
  REASON_MODAL_NO_TARGET,
  REASON_MODAL_REFUSED,
  REASON_MODAL_UNVERIFIED,
} from '../../../../../src/core/decideModal';
import type { LeadModalPayload, LeadModalView } from '../../../../../src/core/decideModal';
import { readPanelContextTarget, readPanelWorkspace } from '../../../../../src/core/panelContext';
import { leadPressScope } from '../../../../../src/data/kvsStore';
import { canReadPullRequest } from '../../api/bitbucket';
import { repositoryRefOf } from '../../api/repositoryRef';
import {
  confirmLeadAction,
  generateReadingGuide,
  proposeLeadAction,
  readLeadModal,
} from './modal';
import type { LeadModalTarget } from './modal';

const resolver = new Resolver();

/**
 * Shows the modal.
 *
 * @param request what the page asked
 * @returns what the modal shows
 */
resolver.define<LeadModalPayload, LeadModalView>('getDecideModal', async (request) => {
  const answer = await answerOf(request.context);
  if (!answer.ok) {
    return answer.view;
  }
  return readLeadModal(answer.target);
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
    const answer = await answerOf(request.context);
    return answer.ok ? readLeadModal(answer.target) : answer.view;
  }

  const answer = await answerOf(request.context);
  if (!answer.ok) {
    return answer.view;
  }

  return proposeLeadAction({
    target: answer.target,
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
    const answer = await answerOf(request.context);
    return answer.ok ? readLeadModal(answer.target) : answer.view;
  }

  const answer = await answerOf(request.context);
  if (!answer.ok) {
    return answer.view;
  }

  const intent = readLeadIntent(request.payload);
  if (intent === null) {
    // The request names no decision: there is no draft to save.
    return readLeadModal(answer.target);
  }

  return proposeLeadAction({
    target: answer.target,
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
  const answer = await answerOf(request.context);
  if (!answer.ok) {
    return answer.view;
  }
  if (action !== LEAD_ACTION_CANCEL) {
    return readLeadModal(answer.target);
  }
  // A cancel is a press like any other, and it writes nothing: the draft is
  // dropped, and the pull request is left exactly as it was.
  return readLeadModal(answer.target);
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
    const answer = await answerOf(request.context);
    return answer.ok ? readLeadModal(answer.target) : answer.view;
  }

  const answer = await answerOf(request.context);
  if (!answer.ok) {
    return answer.view;
  }

  const intent = readLeadIntent(request.payload);
  if (intent === null) {
    // The request names no decision: there is nothing to confirm.
    return readLeadModal(answer.target);
  }

  if (action !== LEAD_ACTION_CONFIRM) {
    // The request names no action of the modal: nothing was pressed.
    return readLeadModal(answer.target);
  }

  const scope = leadPressScope(request);

  return confirmLeadAction({
    target: answer.target,
    intent,
    lines: readLeadLines(request.payload),
    owner: readLeadOwner(request.payload),
    proposalId: readLeadProposalId(request.payload),
    confirmed: true,
    scope,
  });
});

/**
 * Writes the reading guide of the pull request, and shows it.
 *
 * The guide is the one output of this app that costs a credit, so the press
 * is checked twice before anything is asked of the model:
 *
 * - the pull request comes from the **server's own context** — the words of
 *   the page are not a target, because the press spends a credit and writes
 *   a cache, and a page may not name a pull request the server does not
 *   know;
 * - the **person's own read** of the pull request is checked
 *   (`canReadPullRequest`, which reads as the person): the app's own read
 *   would pass every time and guard nothing.
 *
 * A refusal says one sentence for both causes — a pull request that may not
 * be read and a pull request that is not there — so that the answer does not
 * tell the caller whether a pull request they cannot see exists.
 *
 * @param request what the page asked
 * @returns what the modal shows
 */
resolver.define<LeadModalPayload, LeadModalView>('generateReadingGuide', async (request) => {
  const action = readLeadAction(request.payload);
  if (action !== LEAD_ACTION_GENERATE_GUIDE) {
    const target = targetOf(request.payload, request.context);
    return target === null ? emptyView() : readLeadModal(target);
  }

  const target = contextTargetOf(request.context);
  if (target === null) {
    return emptyView();
  }

  const access = await canReadPullRequest(target.repository, target.pr.prId);
  if (!access.ok) {
    return refusedView();
  }

  return generateReadingGuide(target, leadPressScope(request));
});

export const handler = resolver.getDefinitions();

/**
 * The pull request the modal is about.
 *
 * The server's own context, and **only** the server's own context: the words
 * of the page are not trusted to name a pull request, and a target that came
 * from them would be a target the app reads for a person who may not read it
 * (ECOHELP-195876).
 *
 * The repository carries the **workspace** whenever the context names one:
 * the platform answers a repository under its workspace and its slug and
 * never under the repository alone, and the workspace of the site is in the
 * context.
 *
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when none is named
 */
function targetOf(context: unknown): LeadModalTarget | null {
  const fromContext = readPanelContextTarget(context);
  if (fromContext === null) return null;
  return {
    pr: { repoUuid: fromContext.repoUuid, prId: fromContext.prId },
    repository: repositoryRefOf(fromContext.repoUuid, {
      workspace: fromContext.workspace ?? readPanelWorkspace(context) ?? undefined,
    }),
  };
}

/**
 * The pull request the modal is about, and the answer when there is none.
 *
 * Two things are asked before the modal reads anything:
 *
 * - **Which pull request is it?** The one the server's own context names.
 *   The words of the page are not a fallback.
 * - **May this person read it?** The app holds the site's own read
 *   permission, so a read made as the app would answer "yes" to everybody.
 *   The platform's read of the pull request, made **as the person**, is the
 *   only proof of permission there is, and it is asked before the state of
 *   the pull request is read.
 */
type TargetAnswer =
  | { readonly ok: true; readonly target: LeadModalTarget }
  | { readonly ok: false; readonly view: LeadModalView };

/**
 * Asks the two questions above.
 *
 * @param context the context the platform delivered
 * @returns the pull request, or the view that says there is none
 */
async function answerOf(context: unknown): Promise<TargetAnswer> {
  const target = targetOf(context);
  if (target === null) {
    return { ok: false, view: emptyView() };
  }
  const access = await readAccessOf(target.pr.repoUuid, target.pr.prId, target.repository.workspace);
  if (access !== 'allowed') {
    return {
      ok: false,
      view: refusedView(access === 'refused' ? REASON_MODAL_REFUSED : REASON_MODAL_UNVERIFIED),
    };
  }
  return { ok: true, target };
}

/**
 * The pull request the **server's own context** names.
 *
 * The words of the page are not read at all: a press that spends a credit
 * may not name its own target, because a page may name any pull request it
 * likes. The context of the platform names the one the modal was opened for,
 * and when it names none, the press is answered with nothing.
 *
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when the context names none
 */
function contextTargetOf(context: unknown): LeadModalTarget | null {
  const fromContext = readPanelContextTarget(context);
  if (fromContext === null) return null;
  const workspace = readPanelWorkspace(context);
  return {
    pr: { repoUuid: fromContext.repoUuid, prId: fromContext.prId },
    repository: repositoryRefOf(fromContext.repoUuid, {
      workspace: fromContext.workspace ?? workspace ?? undefined,
    }),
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
    drift: { notices: [], reason: null, criteria: [], read: false },
    failures: [],
    draft: null,
    sentence: REASON_MODAL_NO_TARGET,
  };
}

/**
 * What the modal shows when the pull request may not be read by this person.
 *
 * The sentence is the same one for a pull request that may not be read and a
 * pull request that is not there, so that the answer does not tell the
 * caller whether a pull request they cannot see exists.
 *
 * @returns the view
 */
function refusedView(): LeadModalView {
  return {
    stage: 'reading',
    status: null,
    headline: leadModalHeadline('reading'),
    guide: { kind: 'unknown', reason: REASON_MODAL_NO_GUIDE },
    drift: { notices: [], reason: null, criteria: [], read: false },
    failures: [],
    draft: null,
    sentence: REASON_MODAL_NO_ACCESS,
  };
}
