/**
 * The rules of the forget surface.
 *
 * The surface is where a person asks for the trail of a pull request, a
 * repository or the whole installation to be forgotten, and where the answer
 * says how many rows were removed and what was not removed. The decision of
 * **what** is deleted is the Trace module's (`forget.ts`); this module is the
 * decision of **how a person asks**:
 *
 * - **The delete is never triggered by the app on its own.** It happens when
 *   a person presses the second of two buttons: one to propose, one to
 *   confirm. A proposal writes nothing at all.
 * - **The proposal is a proof, not a memory.** The id of a proposal is the
 *   digest of the scope and the account that asked for it, so the second
 *   click recomputes it: a scope that changed between the two clicks does
 *   not match, and nothing is removed. No state is kept between the clicks
 *   on the server.
 * - **The scope is read from the server's own context, not from the page.**
 *   The page names the **kind** of scope it wants; the repository and the
 *   pull request come from the context the platform delivered, so a page
 *   cannot name a pull request the person did not open the panel on.
 * - **The caller is named by the platform.** The account that asked is read
 *   from the context as well, and a request without one is refused.
 *
 * The rules here are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota. The sentences of the surface live
 * here, next to the rules that produce them, the way the Decide modal keeps
 * the words of its own surface in `decideModal.ts`.
 */

import { createHash } from 'node:crypto';

import { canonicalJson } from './diffHash';
import { readPanelContextTarget } from './panelContext';

/**
 * The field of a payload that names the action that was pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 */
export const FORGET_ACTION_FIELD = 'forgetAction';

/** The name of the action that proposes a forgetting. It writes nothing. */
export const FORGET_ACTION_PROPOSE = 'propose-forget';

/** The name of the action that carries a forgetting out. */
export const FORGET_ACTION_CONFIRM = 'confirm-forget';

/**
 * The actions the surface's own buttons press.
 *
 * It is the **closed set** of them: a request that names another action is
 * not a press of the surface's button.
 */
export const FORGET_ACTIONS: readonly string[] = [FORGET_ACTION_PROPOSE, FORGET_ACTION_CONFIRM];

/**
 * The actions that **write**.
 *
 * A proposal writes nothing at all: it is a pure function of the scope and
 * the account, and the rows are removed by the confirmation alone.
 */
export const FORGET_WRITE_ACTIONS: readonly string[] = [FORGET_ACTION_CONFIRM];

/**
 * Whether an action is one of the surface's own buttons.
 *
 * @param action the name of the action
 * @returns whether the surface has a button that presses it
 */
export function isForgetAction(action: string): boolean {
  return FORGET_ACTIONS.includes(action);
}

/**
 * Reads the name of the action that was pressed out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the name of the action, or `null` when the payload names none
 */
export function readForgetAction(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root[FORGET_ACTION_FIELD];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** What a person asks to be forgotten. */
export type ForgetScope =
  | {
      /** One pull request. */
      kind: 'pull-request';
      /** The repository it belongs to, without the braces of the platform. */
      repoUuid: string;
      /** The number of the pull request. */
      prId: number;
    }
  | {
      /** Every pull request of one repository. */
      kind: 'repository';
      /** The repository, without the braces of the platform. */
      repoUuid: string;
    }
  | {
      /** Everything this app holds. */
      kind: 'installation';
    };

/** The kinds of scope, without what each of them carries. */
export type ForgetScopeKind = ForgetScope['kind'];

/** The kinds of scope the surface offers, in the order it offers them. */
export const FORGET_SCOPE_KINDS = ['pull-request', 'repository', 'installation'] as const;

/**
 * The scopes this surface may act on **today**.
 *
 * One, and the other two are not an oversight.
 *
 * The only authorization this app can perform is "may the caller read this
 * pull request", because that is the only read Bitbucket offers it that is
 * scoped to a person. Every scope of the surface would therefore be
 * authorized by permission on **one** pull request — and the other two
 * remove far more than that pull request:
 *
 * - `repository` removes the trail of every pull request in the repository;
 * - `installation` removes every row the app holds, for every repository and
 *   every person on the site.
 *
 * A developer who can read a single pull request would be able to confirm
 * either. That is not a second click, it is the same click twice from
 * somebody who was never authorised for the blast radius.
 *
 * They come back when there is an admin predicate to gate them — a
 * permission read against the workspace as the user — and not before. The
 * deletion itself is unchanged and still tested; it is the *surface* that
 * declines to offer what it cannot authorise.
 */
export const FORGET_AUTHORISED_SCOPE_KINDS: readonly ForgetScopeKind[] = ['pull-request'];

/**
 * Says whether this surface may act on a scope.
 *
 * @param kind the kind of scope
 * @returns whether the surface offers it
 */
export function isForgetScopeAuthorised(kind: ForgetScopeKind): boolean {
  return FORGET_AUTHORISED_SCOPE_KINDS.includes(kind);
}

/**
 * Whether a value is a kind of scope the surface knows.
 *
 * @param value the value to look at
 * @returns whether it is one of the kinds
 */
export function isForgetScopeKind(value: unknown): value is ForgetScopeKind {
  return typeof value === 'string' && (FORGET_SCOPE_KINDS as readonly string[]).includes(value);
}

/**
 * What the page of the panel sends to the forget surface.
 *
 * The page names the **kind** of scope and nothing else: the repository and
 * the pull request come from the server's own context. The proposal id is
 * what the page read before the second click, and it is checked against the
 * digest the server recomputes.
 */
export type ForgetPayload = {
  /** What is to be forgotten. Only the kind is read. */
  scope?: { kind?: string | undefined } | undefined;
  /** The id of the proposal the person read before confirming. */
  proposalId?: string | undefined;
  /** The name of the action that was pressed. */
  [FORGET_ACTION_FIELD]?: string | undefined;
};

/**
 * Reads the scope the page asked for.
 *
 * The kind comes from the page, and the ids come from the **server's own
 * context**: a page that named another repository or another pull request
 * would make the permission check and the delete disagree, and the check
 * would pass for a pull request the person did open while the delete named
 * one they did not. The page's ids are never read.
 *
 * @param payload the payload the page sent
 * @param context the context the platform delivered
 * @returns the scope, or `null` when it cannot be read
 */
export function readForgetScope(payload: unknown, context: unknown): ForgetScope | null {
  const root = isRecord(payload) ? payload : {};
  const scope = isRecord(root.scope) ? root.scope : {};
  const kind = scope.kind;
  if (kind === 'installation') {
    return { kind: 'installation' };
  }
  if (kind !== 'pull-request' && kind !== 'repository') {
    return null;
  }
  const target = readPanelContextTarget(context);
  if (target === null) {
    return null;
  }
  if (kind === 'repository') {
    return { kind: 'repository', repoUuid: target.repoUuid };
  }
  return { kind: 'pull-request', repoUuid: target.repoUuid, prId: target.prId };
}

/**
 * Reads the account that asked for the forgetting.
 *
 * The account comes from the context of the platform, which carries
 * `accountId` of the person looking. A request without one is refused: the
 * app never deletes its own record on its own, and an answer that cannot
 * name who asked cannot be audited.
 *
 * @param context the context the platform delivered
 * @returns the account, or `null` when the context names none
 */
export function readRequestingAccount(context: unknown): string | null {
  const root = isRecord(context) ? context : {};
  const value = root.accountId;
  if (typeof value !== 'string') return null;
  const account = value.trim();
  return account.length === 0 ? null : account;
}

/**
 * Reads the id of the proposal the person confirmed.
 *
 * @param payload the payload the page sent
 * @returns the id, or `null` when the payload carries none
 */
export function readProposalId(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root.proposalId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The id of a proposal.
 *
 * The id is the digest of the scope and the account: the second click
 * recomputes it, and a scope or an account that changed between the two
 * clicks does not match it any more. Nothing is kept on the server between
 * the clicks.
 *
 * @param scope what would be forgotten
 * @param requestedBy the account that asked
 * @returns the id of the proposal
 */
export function proposalIdOf(scope: ForgetScope, requestedBy: string): string {
  return createHash('sha256')
    .update(canonicalJson({ scope, requestedBy }))
    .digest('hex');
}

/**
 * What the first click says would be removed.
 *
 * The answer is honest about the tables: the rows of the ownership table,
 * the rows of their files and the delivery events go for every scope, and
 * the bug history goes only with the whole installation.
 *
 * @param scope what would be forgotten
 * @returns the sentence the person reads before confirming
 */
export function forgetScopeSentence(scope: ForgetScope): string {
  switch (scope.kind) {
    case 'pull-request':
      return `The rows this app holds for pull request ${scope.prId} of repository ${scope.repoUuid}: the ownership rows, the rows of their files and the delivery events.`;
    case 'repository':
      return `The rows this app holds for every pull request of repository ${scope.repoUuid}: the ownership rows, the rows of their files and the delivery events.`;
    case 'installation':
      return 'Every row this app holds for the whole installation: the ownership rows, the rows of their files, the delivery events and the bug history.';
  }
}

/** The label of the button that proposes forgetting one pull request. */
export const FORGET_BUTTON_PROPOSE_PULL_REQUEST = 'Forget this pull request';

/** The label of the button that proposes forgetting one repository. */
export const FORGET_BUTTON_PROPOSE_REPOSITORY = 'Forget this repository';

/** The label of the button that proposes forgetting the whole installation. */
export const FORGET_BUTTON_PROPOSE_INSTALLATION = 'Forget everything';

/** The label of the button that carries the proposal out. */
export const FORGET_BUTTON_CONFIRM = 'Confirm and forget';

/**
 * The label of the button that proposes a scope.
 *
 * @param kind the kind of scope
 * @returns the label of the button
 */
export function forgetProposeLabel(kind: ForgetScopeKind): string {
  switch (kind) {
    case 'pull-request':
      return FORGET_BUTTON_PROPOSE_PULL_REQUEST;
    case 'repository':
      return FORGET_BUTTON_PROPOSE_REPOSITORY;
    case 'installation':
      return FORGET_BUTTON_PROPOSE_INSTALLATION;
  }
}

/** Where the surface is in its own flow. */
export type ForgetStage =
  /** The surface offers the scopes, and nothing has been asked yet. */
  | 'available'
  /** A proposal was read, and the second click has not happened. */
  | 'proposed'
  /** The trail was forgotten, and the answer says what was removed. */
  | 'forgotten'
  /** The request was refused, or it could not be carried out. */
  | 'refused';

/** The stages of the surface, as a closed set. */
export const FORGET_STAGES = ['available', 'proposed', 'forgotten', 'refused'] as const;

/**
 * Whether a value is one of the surface's own stages.
 *
 * @param value the value to look at
 * @returns whether it is a stage the surface knows
 */
export function isForgetStage(value: unknown): value is ForgetStage {
  return typeof value === 'string' && (FORGET_STAGES as readonly string[]).includes(value);
}


/** A proposal the person reads before the second click. */
export interface ForgetProposalView {
  /** What would be forgotten. */
  scope: ForgetScope;
  /** The id the second click has to present. */
  proposalId: string;
  /** What would be removed, in one sentence. */
  wouldRemove: string;
}

/** The rows one table lost. */
export interface ForgetRemovedRow {
  /** The table the rows were removed from. */
  table: string;
  /** How many rows were removed from it. */
  rows: number;
}

/** What a confirmation removed, and what it did not. */
export interface ForgetReportView {
  /** The scope that was forgotten. */
  scope: ForgetScopeKind;
  /** The account that asked for it. */
  requestedBy: string;
  /** The rows that were removed, by table. */
  removed: ForgetRemovedRow[];
  /** How many rows were removed, all tables together. */
  removedTotal: number;
  /** What could not be removed. */
  failed: readonly string[];
  /** What was not removed, because it is not the app's to remove. */
  notRemoved: readonly string[];
}

/** What the panel shows of the forget surface. */
export interface ForgetSurfaceView {
  /** Where the surface is in its own flow. */
  stage: ForgetStage;
  /** The scopes the surface offers, in the order it offers them. */
  scopes: ForgetScopeKind[];
  /** The sentence the panel shows. */
  sentence: string;
  /** The proposal to confirm, when there is one. */
  proposal: ForgetProposalView | null;
  /** What a confirmation removed, when one happened. */
  report: ForgetReportView | null;
}

/** The sentence the surface opens with. */
export const REASON_FORGET_AVAILABLE =
  'Ask for the trail to be forgotten. Nothing is removed until you confirm a second time.';

/** The sentence of a proposal: nothing was removed yet. */
export const REASON_FORGET_PROPOSED =
  'Nothing has been removed yet. Read what would be removed, then confirm.';

/** The sentence of a forgetting that happened. */
export const REASON_FORGET_DONE =
  'The trail was forgotten. What follows is what was removed and what was not.';

/** The panel could not tell which pull request it is about. */
/**
 * The sentence of a scope the surface may not act on.
 *
 * It names what would be needed rather than only refusing: the reason the
 * scope is withheld is that nothing here can tell an administrator from a
 * reader of one pull request.
 */
export const REASON_FORGET_SCOPE_UNAVAILABLE =
  'This app can only forget the trail of the pull request you are looking at. Forgetting a whole repository or the whole installation needs a permission this app cannot check yet, so it is not offered rather than offered and unauthorised.';

export const REASON_FORGET_NO_TARGET =
  "Couldn't offer to forget anything — the panel could not tell which pull request it is about.";

/** The app could not tell who is asking. */
export const REASON_FORGET_NO_ACCOUNT =
  "Couldn't forget anything — the app could not tell who is asking.";

/**
 * The caller may not read the pull request.
 *
 * One sentence for both causes — a pull request that is not there and one
 * the caller may not see — because an answer that named the cause would tell
 * the caller whether a pull request they are not allowed to see exists.
 */
export const REASON_FORGET_FORBIDDEN =
  "Couldn't forget anything — this pull request is not one you can read.";

/**
 * The permission check itself could not run.
 *
 * Not a refusal: nothing was learned about what the caller may read, and
 * saying "not one you can read" would be a claim the app cannot support.
 */
export const REASON_FORGET_PERMISSION_UNVERIFIED =
  "Couldn't forget anything — the app could not confirm what you may read, so nothing was removed.";

/** What would be forgotten changed between the two clicks. */
export const REASON_FORGET_PROPOSAL_CHANGED =
  'Nothing was removed — what would be forgotten changed before it was confirmed.';

/** The second click has not happened. */
export const REASON_FORGET_NOT_CONFIRMED =
  'Nothing was removed — the second click has not happened.';

/** The app could not carry the request out. */
export const REASON_FORGET_FAILED = "Couldn't forget anything — the app could not answer.";

/**
 * What the surface shows when it is ready to offer the scopes.
 *
 * @returns the view
 */
export function availableForgetView(): ForgetSurfaceView {
  return {
    stage: 'available',
    scopes: [...FORGET_AUTHORISED_SCOPE_KINDS],
    sentence: REASON_FORGET_AVAILABLE,
    proposal: null,
    report: null,
  };
}

/**
 * What the surface shows when it refuses to do anything.
 *
 * @param sentence the sentence that says why
 * @returns the view
 */
export function refusedForgetView(sentence: string): ForgetSurfaceView {
  return {
    stage: 'refused',
    scopes: [],
    sentence,
    proposal: null,
    report: null,
  };
}

/**
 * What the surface shows after the first click.
 *
 * The proposal carries the id the second click has to present, and the
 * sentence that says what would be removed. Nothing is written.
 *
 * @param scope what would be forgotten
 * @param requestedBy the account that asked
 * @returns the view
 */
export function proposedForgetView(
  scope: ForgetScope,
  requestedBy: string,
): ForgetSurfaceView {
  return {
    stage: 'proposed',
    scopes: [...FORGET_AUTHORISED_SCOPE_KINDS],
    sentence: REASON_FORGET_PROPOSED,
    proposal: {
      scope,
      proposalId: proposalIdOf(scope, requestedBy),
      wouldRemove: forgetScopeSentence(scope),
    },
    report: null,
  };
}

/**
 * The rows a delete removed, by table.
 *
 * The shape is read structurally, so the answer of the Trace module is taken
 * as it is without this module importing the data layer.
 *
 * @param removed the rows that were removed, by table
 * @returns the rows, in the order the tables are named
 */
export function removedRowsOf(removed: {
  prOwnership: number;
  prOwnershipFile: number;
  deliveryEvent: number;
  fileBugHistory: number;
}): ForgetRemovedRow[] {
  return [
    { table: 'pr_ownership', rows: removed.prOwnership },
    { table: 'pr_ownership_file', rows: removed.prOwnershipFile },
    { table: 'delivery_event', rows: removed.deliveryEvent },
    { table: 'file_bug_history', rows: removed.fileBugHistory },
  ];
}

/**
 * How many rows a delete removed, all tables together.
 *
 * @param rows the rows, by table
 * @returns the total
 */
export function removedTotalOf(rows: readonly ForgetRemovedRow[]): number {
  return rows.reduce((total, row) => total + row.rows, 0);
}

/**
 * The sentence of one table of a delete.
 *
 * @param row the table and the rows it lost
 * @returns the sentence
 */
export function removedRowSentence(row: ForgetRemovedRow): string {
  return `${row.table}: ${row.rows} ${row.rows === 1 ? 'row' : 'rows'} removed.`;
}

/**
 * What the surface shows after the second click.
 *
 * @param report the answer of the forgetting
 * @returns the view
 */
export function forgottenForgetView(report: {
  scope: ForgetScopeKind;
  requestedBy: string;
  removed: {
    prOwnership: number;
    prOwnershipFile: number;
    deliveryEvent: number;
    fileBugHistory: number;
  };
  failed: readonly string[];
  notRemoved: readonly string[];
}): ForgetSurfaceView {
  const removed = removedRowsOf(report.removed);
  return {
    stage: 'forgotten',
    scopes: [...FORGET_AUTHORISED_SCOPE_KINDS],
    sentence: REASON_FORGET_DONE,
    proposal: null,
    report: {
      scope: report.scope,
      requestedBy: report.requestedBy,
      removed,
      removedTotal: removedTotalOf(removed),
      failed: report.failed,
      notRemoved: report.notRemoved,
    },
  };
}

/**
 * Whether the surface still offers a scope to propose.
 *
 * @param view the view the panel holds
 * @returns whether the propose buttons are shown
 */
export function forgetOffers(view: ForgetSurfaceView | null): boolean {
  return view !== null && view.proposal === null && view.report === null && view.scopes.length > 0;
}

/**
 * Whether the surface holds a proposal that may be confirmed.
 *
 * @param view the view the panel holds
 * @returns whether the confirm button is shown
 */
export function forgetCanConfirm(view: ForgetSurfaceView | null): boolean {
  return view !== null && view.proposal !== null && view.report === null;
}

/** Whether a value is an object and not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
