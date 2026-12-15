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
 *   confirm. A proposal removes nothing at all.
 * - **The second click cannot be skipped.** The proposal is remembered by
 *   the server, in a record of its own that the platform is asked to keep for
 *   a day, and the confirmation refuses a request the server knows no
 *   proposal for. The id of the proposal is the digest of the scope and the
 *   account that asked, so a scope that changed between the two clicks does
 *   not match either — and the record is spent by the confirmation, so one
 *   proposal is one forgetting.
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

import { readPanelContextTarget } from './panelContext';

/**
 * The field of a payload that names the action that was pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 */
export const FORGET_ACTION_FIELD = 'forgetAction';

/**
 * The name of the action that proposes a forgetting.
 *
 * It writes the record of the proposal and nothing else: no row is removed
 * by it, and the record it writes is spent by the confirmation.
 */
export const FORGET_ACTION_PROPOSE = 'propose-forget';

/** The name of the action that carries a forgetting out. */
export const FORGET_ACTION_CONFIRM = 'confirm-forget';

/**
 * The actions that write **through the press scope**.
 *
 * The press scope opens the write of the line of the audit, and only the
 * confirmation carries it. A proposal writes the record of the proposal
 * through a scope of its own — a proposal that could write the line of the
 * audit would leave behind a line of a forgetting that did not happen. The
 * store of the app reads this set to hand out a write scope, so a scope is a
 * permission the store hands out only for the action that writes.
 */
export const FORGET_WRITE_ACTIONS: readonly string[] = [FORGET_ACTION_CONFIRM];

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
 * What a scope needs before the surface may offer it to a person.
 *
 * - `read-pull-request` is the read the platform answers for a person. It is
 *   checked at the **second** click: the page offers the scope, and the
 *   confirmation refuses it when the person may not read the pull request.
 * - `administrator` is the membership of the workspace of the caller, read as
 *   the caller (`asUser()`). It is the platform's answer and not the app's
 *   guess, and a right that could not be read is not a right that is held.
 */
export type ForgetNeed = 'read-pull-request' | 'administrator';

/**
 * The scopes the surface may offer, and what each of them needs.
 *
 * This is the one place the offered scopes are written down. The page renders
 * its buttons from the list this table produces for the caller, and the
 * resolver refuses with the same table, so a button in the page and the
 * resolver cannot disagree about what may be offered.
 *
 * The two wider scopes are not withheld any more. They were withheld because
 * the only authorisation the app could perform was "may the caller read this
 * pull request", which says nothing about a repository or a site. The
 * administrator read closes that gap, and the deletion itself is unchanged.
 */
export const FORGET_SCOPE_REQUIREMENTS: readonly {
  /** The kind of scope. */
  readonly kind: ForgetScopeKind;
  /** What the caller has to hold before the scope may be offered. */
  readonly needs: ForgetNeed;
}[] = [
  { kind: 'pull-request', needs: 'read-pull-request' },
  { kind: 'repository', needs: 'administrator' },
  { kind: 'installation', needs: 'administrator' },
];

/**
 * What the app could learn about the caller's rights.
 *
 * `unknown` is neither `yes` nor `no`: a read that could not be made says
 * nothing about the caller, and a scope that needs a right the app could not
 * confirm is refused rather than offered.
 */
export interface ForgetAuthority {
  /** Whether the caller administers the workspace the panel is on. */
  readonly administrator: 'yes' | 'no' | 'unknown';
}

/**
 * The scopes the surface may offer to this caller.
 *
 * @param authority what the app could learn about the caller
 * @returns the kinds of scope, in the order the surface offers them
 */
export function forgetScopesFor(authority: ForgetAuthority): ForgetScopeKind[] {
  return FORGET_SCOPE_REQUIREMENTS.filter((requirement) => meets(requirement, authority)).map(
    (requirement) => requirement.kind,
  );
}

/**
 * Says whether this surface may act on a scope, for this caller.
 *
 * @param kind the kind of scope
 * @param authority what the app could learn about the caller
 * @returns whether the surface offers it
 */
export function isForgetScopeAuthorised(
  kind: ForgetScopeKind,
  authority: ForgetAuthority,
): boolean {
  const requirement = FORGET_SCOPE_REQUIREMENTS.find((entry) => entry.kind === kind);
  return requirement !== undefined && meets(requirement, authority);
}

/**
 * What a kind of scope needs before the surface may act on it.
 *
 * The table is the one place the needs are written down, so a caller reads
 * the need from it rather than deciding it again: the resolver asks for the
 * need of the scope it was given and does the check that need names.
 *
 * @param kind the kind of scope
 * @returns what the scope needs, or `null` when the surface does not know it
 */
export function forgetNeedOf(kind: ForgetScopeKind): ForgetNeed | null {
  const requirement = FORGET_SCOPE_REQUIREMENTS.find((entry) => entry.kind === kind);
  return requirement === undefined ? null : requirement.needs;
}

/**
 * The sentence that says why a scope may not be used.
 *
 * It names the permission that was needed, so a person is told what to ask
 * for rather than only that the answer was no.
 *
 * @param kind the kind of scope
 * @param authority what the app could learn about the caller
 * @returns the sentence
 */
export function forgetRefusalFor(kind: ForgetScopeKind, authority: ForgetAuthority): string {
  const requirement = FORGET_SCOPE_REQUIREMENTS.find((entry) => entry.kind === kind);
  if (requirement === undefined || requirement.needs === 'read-pull-request') {
    return REASON_FORGET_SCOPE_UNAVAILABLE;
  }
  return authority.administrator === 'unknown'
    ? REASON_FORGET_ADMIN_UNVERIFIED
    : REASON_FORGET_NEEDS_ADMIN;
}

/**
 * Whether a caller holds what a scope needs.
 *
 * @param requirement what the scope needs
 * @param authority what the app could learn about the caller
 * @returns whether the scope may be offered
 */
function meets(
  requirement: { readonly kind: ForgetScopeKind; readonly needs: ForgetNeed },
  authority: ForgetAuthority,
): boolean {
  if (requirement.needs === 'read-pull-request') {
    return true;
  }
  return authority.administrator === 'yes';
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
 * what the page read before the second click, and it is the key of the
 * record the server kept of that proposal.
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
 * The label of the button that opens the controls of the trail data.
 *
 * The controls are **behind** the button: a panel that renders does not ask
 * what would be removed, and the app answers that only when a person asked
 * for it.
 */
export const FORGET_BUTTON_MANAGE_TRAIL = 'Manage trail data';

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

/**
 * The sentence of a scope the surface may not act on.
 *
 * It is the sentence of a scope this app does not offer at all, rather than
 * of one that is offered to the people who may use it.
 */
export const REASON_FORGET_SCOPE_UNAVAILABLE =
  "Couldn't forget anything — this is not a scope this app offers.";

/**
 * The sentence of a scope the caller may not use.
 *
 * It names the permission that was needed, so a person is told what to ask
 * for rather than only that the answer was no.
 */
export const REASON_FORGET_NEEDS_ADMIN =
  "Couldn't forget anything — forgetting a whole repository or the whole installation needs administrator rights on the workspace, and this account does not have them.";

/**
 * The sentence of a scope whose right could not be read.
 *
 * Not a refusal of the person: the app could not tell whether they hold the
 * right, so it removes nothing and says that instead of guessing.
 */
export const REASON_FORGET_ADMIN_UNVERIFIED =
  "Couldn't forget anything — the app could not confirm whether this account has administrator rights on the workspace, so nothing was removed.";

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

/**
 * The server knows no proposal of this forgetting.
 *
 * The second click cannot arrive on its own: the proposal is a record the
 * server keeps, and a request without one is a request whose first click
 * never happened.
 */
export const REASON_FORGET_NO_PROPOSAL =
  'Nothing was removed — the app knows no proposal of this forgetting, so the first click never happened.';

/**
 * The record of the forgetting could not be kept with the life it promises.
 *
 * The audit of a forgetting is kept for a year, and a store that refuses the
 * expiry would keep it for ever: the rows are not removed, because a
 * forgetting that cannot be written down with the life it promises is not a
 * forgetting the app is willing to carry out.
 */
export const REASON_FORGET_AUDIT_REFUSED =
  "Couldn't forget anything — the app could not keep the record of the forgetting for the year it promises, so nothing was removed.";

/** The second click has not happened. */
export const REASON_FORGET_NOT_CONFIRMED =
  'Nothing was removed — the second click has not happened.';

/** The app could not carry the request out. */
export const REASON_FORGET_FAILED = "Couldn't forget anything — the app could not answer.";

/**
 * What the surface shows when it is ready to offer the scopes.
 *
 * @param authority what the app could learn about the caller
 * @returns the view
 */
export function availableForgetView(authority: ForgetAuthority): ForgetSurfaceView {
  return {
    stage: 'available',
    scopes: forgetScopesFor(authority),
    sentence: REASON_FORGET_AVAILABLE,
    proposal: null,
    report: null,
  };
}

/**
 * What the surface shows when it refuses to do anything.
 *
 * The scopes this caller may use are still offered, because a refusal is
 * about one request and not about the surface: removing them would take away
 * the only way to try again with a request that may succeed.
 *
 * @param sentence the sentence that says why
 * @param authority what the app could learn about the caller
 * @returns the view
 */
export function refusedForgetView(
  sentence: string,
  authority: ForgetAuthority = { administrator: 'unknown' },
): ForgetSurfaceView {
  return {
    stage: 'refused',
    scopes: forgetScopesFor(authority),
    sentence,
    proposal: null,
    report: null,
  };
}

/**
 * What the surface shows after the first click.
 *
 * The proposal carries the id the second click has to present, and the
 * sentence that says what would be removed. No row is removed by it: the
 * server keeps the record of the proposal, and the confirmation is what
 * removes anything.
 *
 * @param scope what would be forgotten
 * @param proposalId the id of the proposal, hashed by the caller so that this
 *   module stays free of `node:crypto` and can be bundled for the panel
 * @param authority what the app could learn about the caller
 * @returns the view
 */
export function proposedForgetView(
  scope: ForgetScope,
  proposalId: string,
  authority: ForgetAuthority,
): ForgetSurfaceView {
  return {
    stage: 'proposed',
    scopes: forgetScopesFor(authority),
    sentence: REASON_FORGET_PROPOSED,
    proposal: {
      scope,
      proposalId,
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
 * @param authority what the app could learn about the caller
 * @returns the view
 */
export function forgottenForgetView(
  report: {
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
  },
  authority: ForgetAuthority,
): ForgetSurfaceView {
  const removed = removedRowsOf(report.removed);
  return {
    stage: 'forgotten',
    scopes: forgetScopesFor(authority),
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
