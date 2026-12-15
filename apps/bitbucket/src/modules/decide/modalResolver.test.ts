import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handler } from './modalResolver';
import { LEAD_ACTION_FIELD, REASON_MODAL_NO_ACCESS, REASON_MODAL_NO_TARGET } from '../../../../../src/core/decideModal';
import type { LeadModalView } from '../../../../../src/core/decideModal';

/** A stand-in for `@forge/kvs`, so the store module loads outside the platform. */
const fake = vi.hoisted(() => ({
  kvs: {
    async get<T>(): Promise<T | undefined> {
      return undefined;
    },
    async set(): Promise<void> {
      return undefined;
    },
    async delete(): Promise<void> {
      return undefined;
    },
    query(): never {
      throw new Error('the query API is not available on this install');
    },
  },
}));

vi.mock('@forge/kvs', () => ({
  kvs: fake.kvs,
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
  },
}));

/** The modal module, stood in for. */
/**
 * The access guard, stood in for.
 *
 * The guard asks the platform — **as the person** — whether the person may
 * read the pull request. The stand-in answers what the test arranged, so
 * the resolver's own rule (ask before anything is read) is what is under
 * test here.
 */
const access = vi.hoisted(() => ({
  result: 'allowed' as 'allowed' | 'refused' | 'unverified',
  workspace: undefined as string | undefined,
}));

/**
 * The workspace of the site, as the context of the platform spells it.
 */
const WORKSPACE = vi.hoisted(() => '{11111111-2222-4333-8444-555555555555}');

vi.mock('../readAccess', () => ({
  readAccessOf: async (_repoUuid: string, _prId: number, workspace?: string) => {
    access.workspace = workspace;
    return access.result;
  },
}));

const modal = vi.hoisted(() => ({
  reads: [] as unknown[],
  proposals: [] as unknown[],
  confirmations: [] as unknown[],
  guides: [] as unknown[],
}));

vi.mock('./modal', () => ({
  readLeadModal: async (target: unknown) => {
    modal.reads.push(target);
    return viewOf('reading');
  },
  proposeLeadAction: async (input: unknown) => {
    modal.proposals.push(input);
    return viewOf('draft');
  },
  confirmLeadAction: async (input: unknown) => {
    modal.confirmations.push(input);
    return viewOf('done');
  },
  generateReadingGuide: async (target: unknown, scope: unknown) => {
    modal.guides.push({ target, scope });
    return viewOf('reading');
  },
}));

/** The read of the pull request, stood in for. */
const access = vi.hoisted(() => ({ allowed: true }));

vi.mock('../../api/bitbucket', () => ({
  canReadPullRequest: async () =>
    access.allowed
      ? { ok: true, value: true, status: 200 }
      : { ok: false, failure: { code: 'forbidden', status: 403 } },
}));

/**
 * A view of the modal, as the module answers with.
 *
 * @param stage the stage the modal is in
 * @returns the view
 */
function viewOf(stage: LeadModalView['stage']): LeadModalView {
  return {
    stage,
    status: null,
    headline: 'What would you like to do with this pull request?',
    guide: { kind: 'unknown', reason: 'No reading guide yet.' },
    drift: { notices: [], reason: null, criteria: [], read: true },
    failures: [],
    draft: null,
    sentence: null,
  };
}

/** The request the platform delivers to a resolver. */
function request(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): { call: { functionKey: string; payload?: unknown }; context: Record<string, unknown> } {
  return { call: { functionKey, payload }, context };
}

/** The context of a pull request. */
function context(prId: number = 7): Record<string, unknown> {
  return {
    workspaceId: WORKSPACE,
    extension: {
      pullRequest: { id: prId },
      repository: { uuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}' },
    },
  };
}

/**
 * Asks the resolver and returns what it answered.
 *
 * @param functionKey the name of the definition
 * @param payload what the page sent
 * @param context the context of the platform
 * @returns the answer of the resolver
 */
async function answerOf(
  functionKey: string,
  payload: unknown,
  context: Record<string, unknown> = {},
): Promise<LeadModalView> {
  return (await handler(request(functionKey, payload, context))) as LeadModalView;
}

beforeEach(() => {
  modal.reads.length = 0;
  modal.proposals.length = 0;
  modal.confirmations.length = 0;
  modal.guides.length = 0;
  access.allowed = true;
});

describe('reading the modal', () => {
  it('reads the pull request the platform names', async () => {
    const answer = await answerOf('getDecideModal', {}, context());

    expect(modal.reads).toHaveLength(1);
    expect(modal.reads[0]).toEqual({
      pr: { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 7 },
      repository: { uuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', workspace: WORKSPACE },
    });
    expect(answer.stage).toBe('reading');
  });

  it('does not read what the words of the page name', async () => {
    // The words of the page are not a fallback: the page is not trusted to
    // name a pull request, and a pull request named by it would be one the
    // app reads for a person who may not read it.
    const answer = await answerOf('getDecideModal', {
      repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
      prId: 3,
    });

    expect(modal.reads).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_NO_TARGET);
  });

  it('says that it could not tell when nothing names a pull request', async () => {
    const answer = await answerOf('getDecideModal', {}, {});

    expect(modal.reads).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_NO_TARGET);
  });
});

describe('the permission of the person', () => {
  it('is asked before the modal reads anything', async () => {
    access.result = 'refused';

    const answer = await answerOf('getDecideModal', {}, context());

    // The state of a pull request the person may not see is not read for
    // them, and the sentence names neither the pull request nor the cause.
    expect(modal.reads).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_REFUSED);
  });

  it('says that the app could not check the access when it could not', async () => {
    access.result = 'unverified';

    const answer = await answerOf('getDecideModal', {}, context());

    expect(modal.reads).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_UNVERIFIED);
  });

  it('keeps the write of the Lead from happening when the person may not read', async () => {
    access.result = 'refused';

    await answerOf(
      'confirmLeadAction',
      { [LEAD_ACTION_FIELD]: 'confirm', intent: 'split' },
      context(),
    );

    expect(modal.confirmations).toHaveLength(0);
    expect(modal.proposals).toHaveLength(0);
  });
});

describe('proposing a decision', () => {
  it('proposes a split when the request names that button', async () => {
    const answer = await answerOf(
      'proposeLeadAction',
      { [LEAD_ACTION_FIELD]: 'propose-split' },
      context(),
    );

    expect(modal.proposals).toHaveLength(1);
    expect(modal.proposals[0]).toMatchObject({ intent: 'split', lines: null, owner: null });
    expect(answer.stage).toBe('draft');
  });

  it('proposes a send back when the request names that button', async () => {
    await answerOf('proposeLeadAction', { [LEAD_ACTION_FIELD]: 'propose-fix' }, context());

    expect(modal.proposals[0]).toMatchObject({ intent: 'fix' });
  });

  it('proposes nothing when the request names another action', async () => {
    const answer = await answerOf(
      'proposeLeadAction',
      { [LEAD_ACTION_FIELD]: 'confirm' },
      context(),
    );

    expect(modal.proposals).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
    expect(answer.stage).toBe('reading');
  });
});

describe('saving the draft', () => {
  it('saves the draft the Lead changed', async () => {
    await answerOf(
      'saveLeadDraft',
      {
        [LEAD_ACTION_FIELD]: 'save-draft',
        intent: 'split',
        lines: ['The gate holds a merge'],
        owner: 'Rani',
      },
      context(),
    );

    expect(modal.proposals).toHaveLength(1);
    expect(modal.proposals[0]).toMatchObject({
      intent: 'split',
      lines: ['The gate holds a merge'],
      owner: 'Rani',
    });
  });

  it('saves nothing when the request names another action', async () => {
    await answerOf('saveLeadDraft', { [LEAD_ACTION_FIELD]: 'confirm' }, context());

    expect(modal.proposals).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });
});

describe('cancelling', () => {
  it('writes nothing at all', async () => {
    const answer = await answerOf(
      'cancelLeadModal',
      { [LEAD_ACTION_FIELD]: 'cancel', intent: 'split' },
      context(),
    );

    expect(modal.proposals).toHaveLength(0);
    expect(modal.confirmations).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
    expect(answer.stage).toBe('reading');
  });
});

describe('confirming a decision', () => {
  it('carries the decision out when the request names the button', async () => {
    const answer = await answerOf(
      'confirmLeadAction',
      {
        [LEAD_ACTION_FIELD]: 'confirm',
        intent: 'split',
        lines: ['The gate holds a merge'],
        owner: 'Rani',
        proposalId: 'the-digest-of-the-plan',
      },
      context(),
    );

    expect(modal.confirmations).toHaveLength(1);
    expect(modal.confirmations[0]).toMatchObject({
      intent: 'split',
      lines: ['The gate holds a merge'],
      owner: 'Rani',
      proposalId: 'the-digest-of-the-plan',
      confirmed: true,
    });
    expect(answer.stage).toBe('done');
  });

  it('writes nothing when the request names another action', async () => {
    await answerOf(
      'confirmLeadAction',
      { [LEAD_ACTION_FIELD]: 'save-draft', intent: 'split' },
      context(),
    );

    expect(modal.confirmations).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });

  it('writes nothing when the request names no action', async () => {
    await answerOf('confirmLeadAction', { intent: 'split' }, context());

    expect(modal.confirmations).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });

  it('writes nothing when the request names an action the app does not know', async () => {
    await answerOf(
      'confirmLeadAction',
      { [LEAD_ACTION_FIELD]: 'runCheck', intent: 'split' },
      context(),
    );

    expect(modal.confirmations).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });

  it('writes nothing when the request names no decision', async () => {
    await answerOf('confirmLeadAction', { [LEAD_ACTION_FIELD]: 'confirm' }, context());

    expect(modal.confirmations).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });
});

describe('writing the reading guide', () => {
  it('writes the guide of the pull request the platform names', async () => {
    const answer = await answerOf(
      'generateReadingGuide',
      { [LEAD_ACTION_FIELD]: 'generate-guide' },
      context(),
    );

    expect(modal.guides).toHaveLength(1);
    expect(modal.guides[0]).toMatchObject({
      target: {
        pr: { repoUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789', prId: 7 },
      },
    });
    expect(answer.stage).toBe('reading');
  });

  it('takes the pull request from the context alone', async () => {
    // The press spends a credit and writes a cache: a page may not name the
    // pull request it writes for. The words of the page are not read at all.
    await answerOf(
      'generateReadingGuide',
      {
        [LEAD_ACTION_FIELD]: 'generate-guide',
        repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
        prId: 99,
      },
      context(),
    );

    expect(modal.guides[0]).toMatchObject({
      target: { pr: { prId: 7 } },
    });
  });

  it('writes nothing when the context names no pull request', async () => {
    const answer = await answerOf(
      'generateReadingGuide',
      {
        [LEAD_ACTION_FIELD]: 'generate-guide',
        repositoryUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
        prId: 3,
      },
      {},
    );

    expect(modal.guides).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_NO_TARGET);
  });

  it('writes nothing when the person may not read the pull request', async () => {
    access.allowed = false;

    const answer = await answerOf(
      'generateReadingGuide',
      { [LEAD_ACTION_FIELD]: 'generate-guide' },
      context(),
    );

    expect(modal.guides).toHaveLength(0);
    expect(answer.sentence).toBe(REASON_MODAL_NO_ACCESS);
  });

  it('writes nothing when the request names another action', async () => {
    await answerOf('generateReadingGuide', { [LEAD_ACTION_FIELD]: 'confirm' }, context());

    expect(modal.guides).toHaveLength(0);
    expect(modal.reads).toHaveLength(1);
  });
});
