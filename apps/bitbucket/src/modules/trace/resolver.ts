/**
 * The resolver of the forget surface.
 *
 * Three definitions, and the difference between them is the whole design:
 *
 * - `getForgetSurface` **reads.** It says which scopes the panel may offer,
 *   and it writes nothing. The scopes it offers are the scopes this caller
 *   may use, so the page never shows a button the resolver would refuse.
 * - `proposeForget` **proposes.** The first click names a scope, and the
 *   answer says what would be removed. It writes nothing: no row, no key, no
 *   account. The proposal id is the digest of the scope and the account, so
 *   the second click can prove that what it confirms is what was proposed.
 * - `confirmForget` **forgets.** It is the only definition that removes
 *   rows, and it removes them only when:
 *
 *   1. the request names the confirmation of the surface's own closed set;
 *   2. the scope and the account can be read from the platform's context;
 *   3. the caller holds the right the scope needs — the read of the pull
 *      request for a pull request, the administration of the workspace for a
 *      repository and for an installation;
 *   4. the proposal id the page presents is the digest of that scope and
 *      that account.
 *
 * The permission check is the **person's own read** of the pull request
 * (`canReadPullRequest`, `asUser()`), exactly as the MCP clearance tool
 * checks it: the app's own read would pass for everybody and guard nothing.
 * A caller who may not read the pull request gets one sentence for both
 * causes, 403 and 404 alike, because an answer that named the cause would
 * tell them whether a pull request they cannot see exists.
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
  proposedForgetView,
  readForgetAction,
  readForgetScope,
  readProposalId,
  readRequestingAccount,
  refusedForgetView,
  REASON_FORGET_FAILED,
  REASON_FORGET_FORBIDDEN,
  REASON_FORGET_NO_ACCOUNT,
  REASON_FORGET_NO_TARGET,
  REASON_FORGET_NOT_CONFIRMED,
  REASON_FORGET_PERMISSION_UNVERIFIED,
  REASON_FORGET_PROPOSAL_CHANGED,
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
import { forgetPressScope, writeForgetAudit } from '../../../../../src/data/kvsStore';
import { canReadPullRequest, readForgetRights } from '../../api/bitbucket';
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
   * Nothing is written. The proposal is a pure function of the scope and the
   * account, and its id is what the second click presents.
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
    const authority = await authorityFor(scope, request.context);
    if (!isForgetScopeAuthorised(scope.kind, authority)) {
      // Refused here as well as hidden in the page: a page is a suggestion,
      // and this is the only place a request can be asked of the app.
      return refusedForgetView(forgetRefusalFor(scope.kind, authority), authority);
    }
    return proposedForgetView(scope, proposalIdOf(scope, requestedBy), authority);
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
    const authority = await authorityFor(scope, request.context);
    if (!isForgetScopeAuthorised(scope.kind, authority)) {
      // The one gate that matters. A pull request is authorised by the
      // caller's own read of it; a repository and an installation are
      // authorised by the caller's administration of the workspace, and a
      // right that could not be read is not a right that is held.
      return refusedForgetView(forgetRefusalFor(scope.kind, authority), authority);
    }

    if (scope.kind === 'pull-request') {
      // The guard and the delete must name the same pull request, so the guard
      // is made against the context the scope was read from.
      const target = readPanelContextTarget(request.context);
      if (target === null) {
        return refusedForgetView(REASON_FORGET_NO_TARGET, authority);
      }
      const access = await canReadPullRequest({ uuid: target.repoUuid }, target.prId);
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

    const proposalId = readProposalId(request.payload);
    if (proposalId === null || proposalId !== proposalIdOf(scope, requestedBy)) {
      // What would be forgotten is not what was proposed: nothing is removed.
      return refusedForgetView(REASON_FORGET_PROPOSAL_CHANGED, authority);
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
        return refusedForgetView(REASON_FORGET_FAILED, authority);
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
  const rights = await readForgetRights({ uuid: target.repoUuid });
  if (!rights.ok) {
    return { administrator: 'unknown' };
  }
  return rights.value;
}

/**
 * The rights the scope needs.
 *
 * A pull request needs no administrator right: the read that matters there
 * is the caller's own read of the pull request, and it is made at the second
 * click. The wider scopes need the administrator right, and it is read before
 * either of them is proposed or confirmed.
 *
 * @param scope what would be forgotten
 * @param context the context the platform delivered
 * @returns what the app could learn
 */
async function authorityFor(scope: ForgetScope, context: unknown): Promise<ForgetAuthority> {
  if (scope.kind === 'pull-request') {
    return { administrator: 'unknown' };
  }
  return authorityOf(context);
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
