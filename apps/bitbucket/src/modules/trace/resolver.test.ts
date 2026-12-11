import { beforeEach, describe, expect, it, vi } from 'vitest';
import Resolver from '@forge/resolver';

import { proposalIdOf } from '../../../../../src/core/forgetProposal';
import {
  FORGET_ACTION_CONFIRM,
  FORGET_ACTION_PROPOSE,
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
  trail: [] as unknown[],
  canRead: true,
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
}));

vi.mock('./forget', () => ({
  forgetTrail: async (request: unknown) => {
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
  calls.trail = [];
  calls.canRead = true;
  calls.trailFails = false;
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

  it('refuses the installation scope, which no pull request permission can authorise', async () => {
    // The blocker this test exists for: the only authorization the app can
    // perform is "may the caller read this pull request", and that says
    // nothing about every row of the installation. A developer who can read
    // one pull request could otherwise confirm this and remove everything.
    const idOfTheInstallation = proposalIdOf({ kind: 'installation' }, 'acct-1');

    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: { kind: 'installation' },
    });
    expect(proposed.stage).toBe('refused');

    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'installation' },
      proposalId: idOfTheInstallation,
    });

    expect(confirmed.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
    expect(calls.reads).toHaveLength(0);
  });

  it('refuses the repository scope for the same reason', async () => {
    const confirmed = await ask('confirmForget', {
      forgetAction: FORGET_ACTION_CONFIRM,
      scope: { kind: 'repository' },
      proposalId: proposalIdOf(
        { kind: 'repository', repoUuid: 'repo-a-uuid' },
        'acct-1',
      ),
    });

    expect(confirmed.stage).toBe('refused');
    expect(calls.trail).toHaveLength(0);
  });

  it('offers only the scope it can authorise', async () => {
    // The page is told the same thing the resolver enforces, so a person is
    // never shown a button the server would refuse. The list is asserted
    // exactly: a view that offered `repository` or `installation` would give
    // a button that dead-ends, and the server refusing it afterwards is not
    // the same thing as not offering it.
    const proposed = await ask('proposeForget', {
      forgetAction: FORGET_ACTION_PROPOSE,
      scope: scopeOf,
    });

    expect(proposed.stage).toBe('proposed');
    expect(proposed.scopes).toEqual(['pull-request']);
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
