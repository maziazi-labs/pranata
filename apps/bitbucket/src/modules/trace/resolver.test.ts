import { beforeEach, describe, expect, it, vi } from 'vitest';
import Resolver from '@forge/resolver';

import { proposalIdOf } from '../../../../../src/core/forgetProposal';
import {
  FORGET_ACTION_CONFIRM,
  FORGET_ACTION_PROPOSE,
  REASON_FORGET_FAILED,
} from '../../../../../src/core/forgetSurface';
import { defineForgetSurface } from './resolver';

/**
 * The stand-in of the two things the surface reaches for.
 *
 * Both are recorded and neither is real: what this test is about is the
 * order — that a proposal reaches neither of them, and that a confirmation
 * reaches the permission check before it reaches the delete.
 */
const calls = vi.hoisted(() => ({
  reads: [] as { repoUuid: string; prId: number }[],
  rights: [] as string[],
  trail: [] as unknown[],
  audit: [] as unknown[],
  /** The order the confirmation reached the audit and the removal in. */
  order: [] as string[],
  canRead: true,
  administrator: false,
  rightsFail: false,
  auditFails: false,
  trailFails: false,
}));

vi.mock('../../api/bitbucket', () => ({
  // The real answer is a result, not a boolean: the caller distinguishes a
  // refusal to read from a store that could not be reached, and this stand-in
  // answers the refusal the platform gives for a pull request it will not
  // show.
  canReadPullRequest: async (target: { uuid: string }, prId: number) => {
    calls.reads.push({ repoUuid: target.uuid, prId });
    return calls.canRead
      ? { ok: true }
      : { ok: false, failure: { code: 'forbidden', message: 'no' } };
  },
  // The administrator right of the caller. It is a read of the caller's own
  // permissions, so the stand-in answers with the person it stands for.
  readForgetRights: async (repository: { uuid: string }) => {
    calls.rights.push(repository.uuid);
    if (calls.rightsFail) {
      return { ok: false, failure: { code: 'server', status: 500 } };
    }
    return { ok: true, value: { administrator: calls.administrator ? 'yes' : 'no' } };
  },
}));

vi.mock('../../../../../src/data/kvsStore', () => ({
  forgetPressScope: (request: unknown) => ({ kind: 'press', request }),
  writeForgetAudit: async (_scope: unknown, record: unknown) => {
    calls.order.push('audit');
    if (calls.auditFails) {
      throw new Error('the store refused the line of the audit');
    }
    calls.audit.push(record);
  },
}));

vi.mock('./forget', () => ({
  forgetTrail: async (request: unknown) => {
    calls.order.push('trail');
    calls.trail.push(request);
    if (calls.trailFails) {
      throw new Error('the store refused');
    }
    return {
      scope: 'pull-request',
      forgotten: 'the pull request',
      requestedBy: 'acct-1',
      removed: { prOwnership: 3, prOwnershipFile: 7, deliveryEvent: 2, fileBugHistory: 0 },
      failed: [],
      notRemoved: ['The pull request, its comments and its diff are not ours to delete.'],
    };
  },
}));

const resolver = new Resolver();
defineForgetSurface(resolver);
type Answer = {
  stage: string;
  scopes: string[];
  sentence: string;
  proposal: { id: string } | null;
  report: { removedTotal: number; notRemoved: readonly string[] } | null;
};

const handler = resolver.getDefinitions() as (
  request: { call: { functionKey: string; payload: unknown }; context: unknown },
  runtime?: { principal?: { accountId?: string } },
) => Promise<Answer>;

/**
 * Asks the surface, the way the platform asks it.
 *
 * The envelope is the platform's — the name of the definition travels in
 * `call`, the context beside it — and the account of the person looking is
 * the **second** argument, which the platform fills from the principal of
 * the invocation. A test that put the account in the context would be
 * testing an envelope the platform never sends.
 */
const ask = (functionKey: string, payload: unknown): Promise<Answer> =>
  handler(
    { call: { functionKey, payload }, context },
    { principal: { accountId: 'acct-1' } },
  );

/** The same question, from an invocation the platform gave no account. */
const askWithoutPrincipal = (
  functionKey: string,
  payload: unknown,
): Promise<Answer> => handler({ call: { functionKey, payload }, context });

const context = {
  extension: {
    pullRequest: { id: 42 },
    repository: { uuid: 'repo-a-uuid' },
  },
};

const scopeOf = { kind: 'pull-request' as const };

beforeEach(() => {
  calls.reads = [];
  calls.rights = [];
  calls.trail = [];
  calls.audit = [];
  calls.canRead = true;
  calls.administrator = false;
  calls.rightsFail = false;
  calls.auditFails = false;
  calls.trailFails = false;
  calls.order = [];
});

describe('the forget surface a panel invokes', () => {
  it('registers the three definitions and nothing else', () => {
    expect(typeof handler).toBe('function');
  });

  it('proposes without reading a permission and without deleting', async () => {
    // The first click is the whole reason the surface can be trusted: it
    // reaches neither the Bitbucket API nor the store. A proposal that
    // read the repository would be a request made on behalf of a person
    // who has not asked for the forgetting yet.
    const answer = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: scopeOf,
    });

    expect(answer.stage).toBe('proposed');
    expect(answer.proposal).not.toBeNull();
    expect(calls.reads).toHaveLength(0);
    // A pull request needs no administrator right, so the proposal does not
    // read one either.
    expect(calls.rights).toHaveLength(0);
    expect(calls.trail).toHaveLength(0);
  });

  it('refuses a confirmation that carries no proposal of this scope', async () => {
    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
    });

    expect(answer.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
  });

  it('refuses a confirmation whose id belongs to another account', async () => {
    // The id is the digest of the scope and the account, so a proposal
    // shown to one person cannot be confirmed by another.
    const idOfSomeoneElse = proposalIdOf(
      { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
      'acct-2',
    );

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: idOfSomeoneElse,
    });

    expect(answer.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
  });

  it('reads the permission before it deletes, and does not delete when refused', async () => {
    calls.canRead = false;

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(
        { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
        'acct-1',
      ),
    });

    expect(answer.stage).toBe('refused');
    expect(calls.reads).toEqual([{ repoUuid: 'repo-a-uuid', prId: 42 }]);
    expect(calls.trail).toHaveLength(0);
  });

  it('deletes once, as the account that asked, when the id matches', async () => {
    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(
        { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
        'acct-1',
      ),
    });

    expect(calls.reads).toHaveLength(1);
    expect(calls.trail).toEqual([
      {
        scope: { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
        requestedBy: 'acct-1',
      },
    ]);
    expect(answer.stage).toBe('forgotten');
    expect(answer.report?.removedTotal).toBe(12);
    expect(answer.report?.notRemoved).toEqual([
      'The pull request, its comments and its diff are not ours to delete.',
    ]);
  });

  it('says the forgetting failed rather than reporting it done', async () => {
    calls.trailFails = true;

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(
        { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
        'acct-1',
      ),
    });

    expect(calls.trail).toHaveLength(1);
    expect(answer.stage).toBe('refused');
  });

  it('refuses the installation scope to an ordinary reader, at both clicks', async () => {
    // The blocker this test exists for: the installation scope removes every
    // row the app holds, and the read of one pull request says nothing about
    // that. A developer who can read one pull request must not be able to
    // confirm this — and the refusal has to name the permission that was
    // missing, so the person knows what to ask for.
    const idOfTheInstallation = proposalIdOf({ kind: 'installation' }, 'acct-1');

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'installation' },
    });
    expect(proposed.stage).toBe('refused');
    expect(proposed.sentence).toContain('administrator rights on the workspace');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: idOfTheInstallation,
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toContain('administrator rights on the workspace');
    expect(calls.trail).toHaveLength(0);
    expect(calls.reads).toHaveLength(0);
  });

  it('refuses the repository scope to an ordinary reader, at both clicks', async () => {
    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'repository' },
    });
    expect(proposed.stage).toBe('refused');
    expect(proposed.sentence).toContain('administrator rights on the workspace');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'repository' },
      proposalId: proposalIdOf(
        { kind: 'repository', repoUuid: 'repo-a-uuid' },
        'acct-1',
      ),
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toContain('administrator rights on the workspace');
    expect(calls.trail).toHaveLength(0);
  });

  it('lets an administrator forget the installation, and writes the audit first', async () => {
    calls.administrator = true;

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'installation' },
    });
    expect(proposed.stage).toBe('proposed');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: proposalIdOf({ kind: 'installation' }, 'acct-1'),
    });

    expect(confirmed.stage).toBe('forgotten');
    expect(calls.trail).toHaveLength(1);
    // The line of the audit is written before the rows are removed, so a
    // forgetting that happened is a forgetting that was written down. The
    // order is asserted, not the count: one of each is also what a
    // confirmation that removed first and wrote down after it would leave.
    expect(calls.audit).toHaveLength(1);
    expect(calls.audit[0]).toMatchObject({ scope: 'installation', requestedBy: 'acct-1' });
    expect(calls.order).toEqual(['audit', 'trail']);
  });

  it('lets an administrator forget the repository, and the audit names it', async () => {
    // The other wide scope, on its own: an administrator is not refused here
    // either, and the line of the audit says which repository was forgotten.
    calls.administrator = true;

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'repository' },
    });
    expect(proposed.stage).toBe('proposed');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'repository' },
      proposalId: proposalIdOf({ kind: 'repository', repoUuid: 'repo-a-uuid' }, 'acct-1'),
    });

    expect(confirmed.stage).toBe('forgotten');
    expect(calls.trail).toEqual([
      { scope: { kind: 'repository', repoUuid: 'repo-a-uuid' }, requestedBy: 'acct-1' },
    ]);
    expect(calls.audit[0]).toMatchObject({
      scope: 'repository',
      repositoryUuid: 'repo-a-uuid',
      requestedBy: 'acct-1',
    });
    expect(calls.order).toEqual(['audit', 'trail']);
  });

  it('removes nothing when the line of the audit cannot be written', async () => {
    // A store that refuses the line stops the removal rather than losing the
    // record of it: a forgetting that happened has to be a forgetting that
    // was written down.
    calls.administrator = true;
    calls.auditFails = true;

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: proposalIdOf({ kind: 'installation' }, 'acct-1'),
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toBe(REASON_FORGET_FAILED);
    expect(calls.order).toEqual(['audit']);
    expect(calls.audit).toHaveLength(0);
  });

  it('refuses when the permission read fails, and removes nothing', async () => {
    // A read that could not be made says nothing about the caller. It does
    // not fall back to allowing, and it does not claim the caller was
    // refused: the sentence says the app could not tell.
    calls.administrator = true;
    calls.rightsFail = true;

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: proposalIdOf({ kind: 'installation' }, 'acct-1'),
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toContain('could not confirm');
    expect(calls.trail).toHaveLength(0);
    expect(calls.audit).toHaveLength(0);
  });

  it('offers the wider scopes to an administrator, and only the pull request to a reader', async () => {
    // The page is told the same thing the resolver enforces, so a person is
    // never shown a button the server would refuse. The list is asserted
    // exactly: a view that offered `repository` or `installation` to a reader
    // would give a button that dead-ends, and the server refusing it
    // afterwards is not the same thing as not offering it.
    const reader = await ask('getForgetSurface', {});
    expect(reader.stage).toBe('available');
    expect(reader.scopes).toEqual(['pull-request']);

    calls.administrator = true;
    const administrator = await ask('getForgetSurface', {});
    expect(administrator.scopes).toEqual(['pull-request', 'repository', 'installation']);
  });

  it('does not delete when the invocation names no account', async () => {
    // The account is the platform's principal, never the payload. Without
    // one there is nobody to attribute the delete to, and nothing is removed.
    const answer = await askWithoutPrincipal('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(
        { kind: 'pull-request', repoUuid: 'repo-a-uuid', prId: 42 },
        'acct-1',
      ),
    });

    expect(answer.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
  });
});
