import { beforeEach, describe, expect, it, vi } from 'vitest';
import Resolver from '@forge/resolver';

import { proposalIdOf } from '../../../../../src/core/forgetProposal';
import {
  FORGET_ACTION_CONFIRM,
  FORGET_ACTION_PROPOSE,
  REASON_FORGET_AUDIT_REFUSED,
  REASON_FORGET_FAILED,
  REASON_FORGET_FORBIDDEN,
  REASON_FORGET_NO_PROPOSAL,
} from '../../../../../src/core/forgetSurface';
import { defineForgetSurface } from './resolver';

/**
 * The stand-in of the three things the surface reaches for.
 *
 * All three are recorded and none of them is real: what this test is about
 * is the order — that a proposal removes nothing, that a confirmation
 * reaches the permission check before it reaches the delete, and that the
 * record of the proposal is what the second click is checked against.
 */
const calls = vi.hoisted(() => ({
  reads: [] as { repoUuid: string; prId: number }[],
  rights: [] as string[],
  trail: [] as unknown[],
  audit: [] as unknown[],
  /** The records of the proposals the store holds, by proposal id. */
  proposals: new Map<string, unknown>(),
  /** The order the confirmation reached the audit and the removal in. */
  order: [] as string[],
  canRead: true,
  administrator: false,
  rightsFail: false,
  auditFails: false,
  /** The store that would not keep the line of the audit for its year. */
  auditExpiryRefused: false,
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
  forgetProposalScope: (request: unknown) => ({ kind: 'proposal', request }),
  writeForgetAudit: async (_scope: unknown, record: unknown) => {
    calls.order.push('audit');
    if (calls.auditFails) {
      throw new Error('the store refused the line of the audit');
    }
    if (calls.auditExpiryRefused) {
      // The platform would not keep the line for the year it promises: the
      // store says so with its own code, and the resolver tells the two
      // refusals apart.
      throw Object.assign(new Error('the store would not keep the line for the year'), {
        code: 'expiry-refused',
      });
    }
    calls.audit.push(record);
  },
  writeForgetProposal: async (_scope: unknown, proposalId: string, record: unknown) => {
    calls.proposals.set(proposalId, record);
  },
  readForgetProposal: async (proposalId: string) => calls.proposals.get(proposalId) ?? null,
  spendForgetProposal: async (proposalId: string) => calls.proposals.delete(proposalId),
  isExpiryRefused: (error: unknown) =>
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'expiry-refused',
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
  proposal: { proposalId: string } | null;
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

/** The scopes the server's own context names, for each kind the page may ask for. */
const scopeFor = (kind: 'pull-request' | 'repository' | 'installation') =>
  kind === 'installation'
    ? ({ kind } as const)
    : kind === 'repository'
      ? ({ kind, repoUuid: 'repo-a-uuid' } as const)
      : ({ kind, repoUuid: 'repo-a-uuid', prId: 42 } as const);

/**
 * The first click, and the id the second click has to present.
 *
 * The proposal id is the digest of the scope and the account, so it is the
 * same for every person who asks for the same forgetting — which is why the
 * server keeps the record of it and not the id.
 */
const proposeOf = async (kind: 'pull-request' | 'repository' | 'installation'): Promise<string> => {
  await ask('proposeForget', {
    forgetAction: FORGET_ACTION_PROPOSE,
    scope: { kind },
  });
  return proposalIdOf(scopeFor(kind), 'acct-1');
};

beforeEach(() => {
  calls.reads = [];
  calls.rights = [];
  calls.trail = [];
  calls.audit = [];
  calls.proposals.clear();
  calls.canRead = true;
  calls.administrator = false;
  calls.rightsFail = false;
  calls.auditFails = false;
  calls.auditExpiryRefused = false;
  calls.trailFails = false;
  calls.order = [];
});

describe('the forget surface a panel invokes', () => {
  it('registers the three definitions and nothing else', () => {
    // The exact set, not "a handler is a function": a fourth definition
    // would be a button the panel could reach and the tests would not see.
    // The typings of `@forge/resolver` keep the registered functions to
    // themselves, so the spy on `define` is what says which definitions the
    // panel may reach.
    const own = new Resolver();
    const spy = vi.spyOn(own, 'define');
    defineForgetSurface(own);

    const registered = spy.mock.calls.map((call) => call[0] as string);
    expect([...registered].sort()).toEqual([
      'confirmForget',
      'getForgetSurface',
      'proposeForget',
    ]);
  });

  it('proposes without reading the pull request and without deleting', async () => {
    // The first click removes nothing: it writes the record of the proposal
    // and nothing else. It does not read the pull request either — that read
    // is the caller's own and it belongs to the second click.
    const answer = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: scopeOf,
    });

    expect(answer.stage).toBe('proposed');
    expect(answer.proposal).not.toBeNull();
    expect(calls.reads).toHaveLength(0);
    expect(calls.trail).toHaveLength(0);
  });

  it('keeps the record of the proposal on the server', async () => {
    // The record is what proves that the first click happened: the id alone
    // is a digest the caller could compute.
    await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: scopeOf,
    });

    expect([...calls.proposals.values()]).toEqual([
      {
        scope: 'pull-request',
        repositoryUuid: 'repo-a-uuid',
        prId: 42,
        requestedBy: 'acct-1',
        proposedAt: expect.any(String),
        proposalId: proposalIdOf(scopeFor('pull-request'), 'acct-1'),
      },
    ]);
  });

  it('refuses a confirmation the server knows no proposal for', async () => {
    // The blocker this test exists for: the id of a proposal is a digest of a
    // scope and an account the caller already holds, so a caller could
    // compute one and confirm without ever proposing.
    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(scopeFor('pull-request'), 'acct-1'),
    });

    expect(answer.stage).toBe('refused');
    expect(answer.sentence).toBe(REASON_FORGET_NO_PROPOSAL);
    expect(calls.trail).toHaveLength(0);
  });

  it('refuses a confirmation that carries no proposal at all', async () => {
    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
    });

    expect(answer.stage).toBe('refused');
    expect(answer.sentence).toBe(REASON_FORGET_NO_PROPOSAL);
    expect(calls.trail).toHaveLength(0);
  });

  it('refuses a confirmation whose id belongs to another account', async () => {
    // The id is the digest of the scope and the account, so a proposal
    // shown to one person cannot be confirmed by another — and the server
    // knows no proposal of that id either.
    const idOfSomeoneElse = proposalIdOf(scopeFor('pull-request'), 'acct-2');

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: idOfSomeoneElse,
    });

    expect(answer.stage).toBe('refused');
    expect(answer.sentence).toBe(REASON_FORGET_NO_PROPOSAL);
    expect(calls.trail).toHaveLength(0);
  });

  it('reads the permission before it deletes, and does not delete when refused', async () => {
    calls.canRead = false;
    const proposalId = await proposeOf('pull-request');

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
    });

    expect(answer.stage).toBe('refused');
    expect(answer.sentence).toBe(REASON_FORGET_FORBIDDEN);
    expect(calls.reads).toEqual([{ repoUuid: 'repo-a-uuid', prId: 42 }]);
    expect(calls.trail).toHaveLength(0);
  });

  it('deletes once, as the account that asked, when the id matches', async () => {
    const proposalId = await proposeOf('pull-request');

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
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

  it('spends the proposal, so the same proposal cannot be confirmed twice', async () => {
    // One proposal is one forgetting: the record is spent by the first
    // confirmation, and the second one finds nothing to spend.
    const proposalId = await proposeOf('pull-request');

    const first = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
    });
    expect(first.stage).toBe('forgotten');

    const second = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
    });
    expect(second.stage).toBe('refused');
    expect(second.sentence).toBe(REASON_FORGET_NO_PROPOSAL);
    expect(calls.trail).toHaveLength(1);
  });

  it('says the forgetting failed rather than reporting it done', async () => {
    calls.trailFails = true;
    const proposalId = await proposeOf('pull-request');

    const answer = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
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
    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'installation' },
    });
    expect(proposed.stage).toBe('refused');
    expect(proposed.sentence).toContain('administrator rights on the workspace');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: proposalIdOf(scopeFor('installation'), 'acct-1'),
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
      proposalId: proposalIdOf(scopeFor('repository'), 'acct-1'),
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toContain('administrator rights on the workspace');
    expect(calls.trail).toHaveLength(0);
  });

  it('lets an administrator forget the installation, and writes the audit first', async () => {
    calls.administrator = true;
    const proposalId = await proposeOf('installation');

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'installation' },
    });
    expect(proposed.stage).toBe('proposed');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId,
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
    const proposalId = await proposeOf('repository');

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'repository' },
    });
    expect(proposed.stage).toBe('proposed');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'repository' },
      proposalId,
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
    const proposalId = await proposeOf('installation');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId,
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toBe(REASON_FORGET_FAILED);
    expect(calls.order).toEqual(['audit']);
    expect(calls.audit).toHaveLength(0);
    expect(calls.trail).toHaveLength(0);
  });

  it('removes nothing when the store would not keep the audit for its year', async () => {
    // A different refusal, and the person is told which one it was: the
    // platform would not keep the line for the year the app promises, so
    // the app does not carry the forgetting out.
    calls.administrator = true;
    calls.auditExpiryRefused = true;
    const proposalId = await proposeOf('installation');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId,
    });

    expect(confirmed.stage).toBe('refused');
    expect(confirmed.sentence).toBe(REASON_FORGET_AUDIT_REFUSED);
    expect(calls.trail).toHaveLength(0);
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
      proposalId: proposalIdOf(scopeFor('installation'), 'acct-1'),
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

  it('still offers the wider scopes to an administrator after a pull-request answer', async () => {
    // The views carry the right of the **caller**, not the right of the
    // scope: a pull request needs no administrator right, and a view that
    // carried the right of the scope would take the wider scopes away from
    // an administrator after the first pull request answer.
    calls.administrator = true;

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: scopeOf,
    });
    expect(proposed.stage).toBe('proposed');
    expect(proposed.scopes).toEqual(['pull-request', 'repository', 'installation']);

    const refused = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
    });
    expect(refused.stage).toBe('refused');
    expect(refused.scopes).toEqual(['pull-request', 'repository', 'installation']);

    const proposalId = await proposeOf('pull-request');
    const forgotten = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId,
    });
    expect(forgotten.stage).toBe('forgotten');
    expect(forgotten.scopes).toEqual(['pull-request', 'repository', 'installation']);
  });

  it('does not delete when the invocation names no account', async () => {
    // The account is the platform's principal, never the payload. Without
    // one there is nobody to attribute the delete to, and nothing is removed.
    const answer = await askWithoutPrincipal('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: scopeOf,
      proposalId: proposalIdOf(scopeFor('pull-request'), 'acct-1'),
    });

    expect(answer.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
  });
});
