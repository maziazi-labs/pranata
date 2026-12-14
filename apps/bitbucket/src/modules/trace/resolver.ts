/**
 * The resolver of the forget surface.
 *
 * Three definitions, and the difference between them is the whole design:
 *
 * - `getForgetSurface` **reads.** It says which scopes the panel may offer,
 *   and it writes nothing. The scopes it offers are the scopes this caller
 *   may use, so the page never shows a button the resolver would refuse.
 * - `proposeForget` **proposes.** The first click names a scope, and the
 *   answer says what would be removed. It removes no row: it writes the
 *   record of the proposal, and the server keeps that record. The proposal
 *   id is the digest of the scope and the account, and it is also the key of
 *   the record, so the second click can prove that what it confirms is what
 *   was proposed.
 * - `confirmForget` **forgets.** It is the only definition that removes
 *   rows, and it removes them only when:
 *
 *   1. the request names the confirmation of the surface's own closed set;
 *   2. the scope and the account can be read from the platform's context;
 *   3. the caller holds the right the scope needs — the read of the pull
 *      request for a pull request, the administration of the workspace for a
 *      repository and for an installation;
 *   4. the server holds a record of this proposal, made by this account for
 *      this scope — the first click really happened;
 *   5. that record is spent by the confirmation, so one proposal is one
 *      forgetting.
 *
 * The proposal is not a proof the caller carries: the id of a proposal is the
 * digest of a scope and an account the caller already holds, so a caller
 * could compute one. What the server keeps is the **record** of the
 * proposal, under a key of its own and for a day, and a confirmation the
 * server knows no record for is refused. The record is spent before any row
 * is removed.
 *
 * The permission check is the **person's own read** of the pull request
 * (`canReadPullRequest`, `asUser()`), exactly as the MCP clearance tool
 * checks it: the app's own read would pass for everybody and guard nothing.
 * A caller who may not read the pull request gets one sentence for both
 * causes, 403 and 404 alike, because an answer that named the cause would
 * tell them whether a pull request they cannot see exists.
 *
 * The need of a scope is not decided here: it is read from the table of the
 * core, so the page and the resolver cannot disagree about what a scope
 * needs. The right of the **caller** is what the views carry — it says which
 * scopes the panel may offer — and it is read once per request.
 *
 * The scope's repository and pull request come from the **server's own
 * context**, never from the page: the guard and the delete must name the
 * same pull request, or the guard would pass for one pull request while the
 * delete removed another.
 *
 * Neither definition throws: a store that fell over is answered with the
 * sentence that says the app could not answer, and nothing is reported as
 * removed that was not.
 */

import type Resolver from '@forge/resolver';

import {
  availableForgetView,
  FORGET_ACTION_CONFIRM,
  FORGET_ACTION_PROPOSE,
  forgottenForgetView,
  forgetNeedOf,
  proposedForgetView,
  readForgetAction,
  readForgetScope,
  readProposalId,
  readRequestingAccount,
  refusedForgetView,
  REASON_FORGET_AUDIT_REFUSED,
  REASON_FORGET_FAILED,
  REASON_FORGET_FORBIDDEN,
  REASON_FORGET_NO_ACCOUNT,
  REASON_FORGET_NO_PROPOSAL,
  REASON_FORGET_NO_TARGET,
  REASON_FORGET_NOT_CONFIRMED,
  REASON_FORGET_PERMISSION_UNVERIFIED,
  REASON_FORGET_PROPOSAL_CHANGED,
  REASON_FORGET_SCOPE_UNAVAILABLE,
} from '../../../../../src/core/forgetSurface';
import type {
  ForgetAuthority,
  ForgetPayload,
  ForgetScope,
  ForgetSurfaceView,
} from '../../../../../src/core/forgetSurface';
import {
  forgetRefusalFor,
  isForgetScopeAuthorised,
} from '../../../../../src/core/forgetSurface';
import { proposalIdOf } from '../../../../../src/core/forgetProposal';
import { readPanelContextTarget } from '../../../../../src/core/panelContext';
import {
  forgetPressScope,
  forgetProposalScope,
  isExpiryRefused,
  readForgetProposal,
  spendForgetProposal,
  writeForgetAudit,
  writeForgetProposal,
  type ForgetProposalRecord,
} from '../../../../../src/data/kvsStore';
import { canReadPullRequest, readForgetRights } from '../../api/bitbucket';
import { repositoryRefOf } from '../../api/repositoryRef';
import { forgetTrail } from './forget';


/**
 * Shows what the forget surface may offer.
 *
 * @param request what the page asked
 * @returns what the surface shows
 */
/**
 * Registers the three definitions of the forget surface.
 *
 * They are registered on the resolver the panel already binds, because a
 * panel is bound to **one** resolver function: a second function would be a
 * definition nothing could reach. `apps/bitbucket/src/modules/check/
 * resolver.ts` calls this before it calls `getDefinitions()`, so the
 * definitions of the check and of the forget surface are the same set.
 *
 * @param resolver the resolver the panel invokes
 * @returns nothing
 */
export function defineForgetSurface(resolver: Resolver): void {
  resolver.define<ForgetPayload, ForgetSurfaceView>('getForgetSurface', async (request) =>
    surfaceOf(request.context),
  );

  /**
   * Proposes a forgetting, and shows what would be removed.
   *
   * No row is removed by it. The server keeps the record of the proposal,
   * under a key of its own and for a day, and the second click is refused
   * when the server knows no such record.
   *
   * @param request what the page asked
   * @returns what the surface shows
   */
  resolver.define<ForgetPayload, ForgetSurfaceView>('proposeForget', async (request) => {
    const action = readForgetAction(request.payload);
    if (action !== FORGET_ACTION_PROPOSE) {
      // The request names no proposal of the surface: nothing is proposed.
      return surfaceOf(request.context);
    }
    const scope = readForgetScope(request.payload, request.context);
    if (scope === null) {
      return refusedForgetView(REASON_FORGET_NO_TARGET);
    }
    const requestedBy = readRequestingAccount(request.context);
    if (requestedBy === null) {
      return refusedForgetView(REASON_FORGET_NO_ACCOUNT);
    }
    const authority = await authorityOf(request.context);
    const need = forgetNeedOf(scope.kind);
    if (need === null) {
      // A kind of scope the surface does not know: it is not offered, and it
      // is not acted on.
      return refusedForgetView(REASON_FORGET_SCOPE_UNAVAILABLE, authority);
    }
    if (need === 'administrator' && !isForgetScopeAuthorised(scope.kind, authority)) {
      // Refused here as well as hidden in the page: a page is a suggestion,
      // and this is the only place a request can be asked of the app.
      return refusedForgetView(forgetRefusalFor(scope.kind, authority), authority);
    }
    const proposalId = proposalIdOf(scope, requestedBy);
    try {
      await writeForgetProposal(forgetProposalScope(request), proposalId, {
        scope: scope.kind,
        ...(scope.kind === 'installation' ? {} : { repositoryUuid: scope.repoUuid }),
        ...(scope.kind === 'pull-request' ? { prId: scope.prId } : {}),
        requestedBy,
        proposedAt: new Date().toISOString(),
        proposalId,
      });
    } catch (error) {
      console.warn(`pranata: the proposal was not written: ${messageOf(error)}`);
      return refusedForgetView(REASON_FORGET_FAILED, authority);
    }
    return proposedForgetView(scope, proposalId, authority);
  });

  /**
   * Forgets the trail the proposal named, because a person confirmed it.
   *
   * @param request what the page asked
   * @returns what the surface shows
   */
  resolver.define<ForgetPayload, ForgetSurfaceView>('confirmForget', async (request) => {
    const action = readForgetAction(request.payload);
    if (action !== FORGET_ACTION_CONFIRM) {
      // Nothing was confirmed, and nothing is removed.
      return refusedForgetView(REASON_FORGET_NOT_CONFIRMED);
    }

    const scope = readForgetScope(request.payload, request.context);
    if (scope === null) {
      return refusedForgetView(REASON_FORGET_NO_TARGET);
    }
    const requestedBy = readRequestingAccount(request.context);
    if (requestedBy === null) {
      return refusedForgetView(REASON_FORGET_NO_ACCOUNT);
    }
    const authority = await authorityOf(request.context);
    const need = forgetNeedOf(scope.kind);
    if (need === null) {
      return refusedForgetView(REASON_FORGET_SCOPE_UNAVAILABLE, authority);
    }
    if (need === 'administrator' && !isForgetScopeAuthorised(scope.kind, authority)) {
      // The one gate that matters. A repository and an installation are
      // authorised by the caller's administration of the workspace, and a
      // right that could not be read is not a right that is held.
      return refusedForgetView(forgetRefusalFor(scope.kind, authority), authority);
    }

    if (need === 'read-pull-request') {
      // The guard and the delete must name the same pull request, so the guard
      // is made against the context the scope was read from.
      const target = readPanelContextTarget(request.context);
      if (target === null) {
        return refusedForgetView(REASON_FORGET_NO_TARGET, authority);
      }
      // The workspace comes with the target: the platform answers a
      // repository under its workspace and its slug and never under the
      // repository alone.
      const access = await canReadPullRequest(
        repositoryRefOf(target.repoUuid, { workspace: target.workspace }),
        target.prId,
      );
      if (!access.ok) {
        if (access.failure.code === 'forbidden' || access.failure.code === 'not_found') {
          // One sentence for both causes: an answer that named the cause would
          // tell the caller whether a pull request they cannot see exists.
          return refusedForgetView(REASON_FORGET_FORBIDDEN, authority);
        }
        // The check itself could not be carried out. The answer says so rather
        // than pretending the caller was refused.
        return refusedForgetView(REASON_FORGET_PERMISSION_UNVERIFIED, authority);
      }
    }

    // The first click has to have happened: the server keeps the record of
    // every proposal, and a confirmation it knows no record for is refused.
    const proposalId = readProposalId(request.payload);
    if (proposalId === null) {
      return refusedForgetView(REASON_FORGET_NO_PROPOSAL, authority);
    }
    let proposal: ForgetProposalRecord | null;
    try {
      proposal = await readForgetProposal(proposalId);
    } catch (error) {
      console.warn(`pranata: the proposal could not be read: ${messageOf(error)}`);
      return refusedForgetView(REASON_FORGET_FAILED, authority);
    }
    if (proposal === null) {
      // The server knows no proposal of this forgetting: the first click
      // never happened, or its record is gone.
      return refusedForgetView(REASON_FORGET_NO_PROPOSAL, authority);
    }
    if (!proposalIsFor(proposal, scope, requestedBy)) {
      // What would be forgotten is not what was proposed: nothing is removed.
      return refusedForgetView(REASON_FORGET_PROPOSAL_CHANGED, authority);
    }

    // The proposal is spent before anything is removed: one proposal is one
    // forgetting, and the same proposal cannot be confirmed twice.
    try {
      const spent = await spendForgetProposal(proposalId);
      if (!spent) {
        return refusedForgetView(REASON_FORGET_NO_PROPOSAL, authority);
      }
    } catch (error) {
      console.warn(`pranata: the proposal was not spent: ${messageOf(error)}`);
      return refusedForgetView(REASON_FORGET_FAILED, authority);
    }

    if (scope.kind !== 'pull-request') {
      // The line of the audit is written before the rows are removed: a
      // forgetting that happened is a forgetting that was written down, and a
      // store that refuses the line stops the removal.
      try {
        const askedAt = new Date().toISOString();
        const record =
          scope.kind === 'repository'
            ? { scope: scope.kind, repositoryUuid: scope.repoUuid, requestedBy, askedAt }
            : { scope: scope.kind, requestedBy, askedAt };
        await writeForgetAudit(forgetPressScope(request), record);
      } catch (error) {
        console.warn(`pranata: the audit of the forgetting was not written: ${messageOf(error)}`);
        // A store that would not keep the line for the year it promises is
        // told apart from a store that could not be reached: the sentence
        // names the difference, and nothing is removed either way.
        return refusedForgetView(
          isExpiryRefused(error) ? REASON_FORGET_AUDIT_REFUSED : REASON_FORGET_FAILED,
          authority,
        );
      }
    }

    try {
      const report = await forgetTrail({ scope, requestedBy });
      return forgottenForgetView(report, authority);
    } catch (error) {
      console.warn(`pranata: the forget surface fell over: ${messageOf(error)}`);
      return refusedForgetView(REASON_FORGET_FAILED, authority);
    }
  });
}

/**
 * Whether the record of a proposal is the proposal of this request.
 *
 * The record names the scope, the account and the id, so a record of another
 * scope, of another account or of another proposal is refused: what would be
 * forgotten is not what was proposed.
 *
 * @param proposal the record the server holds
 * @param scope what the confirmation asks for
 * @param requestedBy the account that asked
 * @returns whether the record is the proposal of this request
 */
function proposalIsFor(
  proposal: ForgetProposalRecord,
  scope: ForgetScope,
  requestedBy: string,
): boolean {
  if (proposal.requestedBy !== requestedBy || proposal.scope !== scope.kind) {
    return false;
  }
  if (scope.kind === 'installation') {
    return true;
  }
  if (proposal.repositoryUuid !== scope.repoUuid) {
    return false;
  }
  return scope.kind !== 'pull-request' || proposal.prId === scope.prId;
}



/**
 * What the surface shows when nothing was pressed.
 *
 * The scopes it offers are the scopes the caller may use, so the page never
 * shows a button the resolver would refuse.
 *
 * @param context the context the platform delivered
 * @returns the view
 */
async function surfaceOf(context: unknown): Promise<ForgetSurfaceView> {
  if (readPanelContextTarget(context) === null) {
    return refusedForgetView(REASON_FORGET_NO_TARGET);
  }
  if (readRequestingAccount(context) === null) {
    return refusedForgetView(REASON_FORGET_NO_ACCOUNT);
  }
  return availableForgetView(await authorityOf(context));
}

/**
 * What the app could learn about the person who is asking.
 *
 * The read is the caller's own: the platform answers with the caller's
 * permissions. A read that could not be made leaves the right **unknown**,
 * and an unknown right authorises nothing.
 *
 * @param context the context the platform delivered
 * @returns what the app could learn
 */
async function authorityOf(context: unknown): Promise<ForgetAuthority> {
  const target = readPanelContextTarget(context);
  if (target === null) {
    return { administrator: 'unknown' };
  }
  // The workspace comes with the target: the read of the rights is
  // addressed to the workspace, and the platform answers a repository
  // under its workspace and its slug and never under the repository alone.
  const rights = await readForgetRights(
    repositoryRefOf(target.repoUuid, { workspace: target.workspace }),
  );
  if (!rights.ok) {
    return { administrator: 'unknown' };
  }
  return rights.value;
}

/**
 * The message of an error, for the log.
 *
 * @param error the error
 * @returns its message
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
