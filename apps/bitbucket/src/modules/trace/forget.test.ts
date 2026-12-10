import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetTrail } from './forget';

/**
 * The stand-in of the store.
 *
 * The store is used as it is — what it removes and how much of it there
 * was are the behaviour this test is about — and only the three deletes
 * are stood in for, so that the test can see what the module asked for.
 *
 * The stand-in answers with the two halves of the answer of the store: the
 * rows that went, and what could not go. A failure is a normal answer of
 * the store, not a crash.
 */
const store = vi.hoisted(() => ({
  pullRequests: [] as string[],
  repositories: [] as string[],
  installations: 0,
  failure: null as string | null,
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../../../src/data/ownershipRepo',
  );
  const failed = () => (store.failure === null ? [] : [store.failure]);
  return {
    ...actual,
    deleteTrailOfPullRequest: async (prKey: string) => {
      store.pullRequests.push(prKey);
      return {
        removed: { prOwnership: 1, prOwnershipFile: 2, deliveryEvent: 3, fileBugHistory: 0 },
        failed: failed(),
      };
    },
    deleteTrailOfRepository: async (repoUuid: string) => {
      store.repositories.push(repoUuid);
      return {
        removed: { prOwnership: 5, prOwnershipFile: 6, deliveryEvent: 7, fileBugHistory: 0 },
        failed: failed(),
      };
    },
    deleteTrailOfInstallation: async () => {
      store.installations += 1;
      return {
        removed: { prOwnership: 9, prOwnershipFile: 10, deliveryEvent: 11, fileBugHistory: 12 },
        failed: failed(),
      };
    },
  };
});

beforeEach(() => {
  store.pullRequests.length = 0;
  store.repositories.length = 0;
  store.installations = 0;
  store.failure = null;
});

describe('forgetTrail', () => {
  it('forgets the trail of one pull request', async () => {
    const report = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });

    expect(store.pullRequests).toEqual(['repo-uuid:42']);
    expect(report.scope).toBe('pull-request');
    expect(report.forgotten).toBe('the pull request repo-uuid:42');
    expect(report.requestedBy).toBe('author-1');
    expect(report.removed).toEqual({
      prOwnership: 1,
      prOwnershipFile: 2,
      deliveryEvent: 3,
      fileBugHistory: 0,
    });
    expect(report.failed).toEqual([]);
  });

  it('takes the braces off the uuid of the repository', async () => {
    await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: '{repo-uuid}', prId: 42 },
      requestedBy: 'author-1',
    });

    expect(store.pullRequests).toEqual(['repo-uuid:42']);
  });

  it('forgets the trail of one repository', async () => {
    const report = await forgetTrail({
      scope: { kind: 'repository', repoUuid: '{repo-uuid}' },
      requestedBy: 'author-1',
    });

    expect(store.repositories).toEqual(['repo-uuid']);
    expect(report.scope).toBe('repository');
    expect(report.forgotten).toBe('the repository repo-uuid');
  });

  it('forgets the trail of the whole installation', async () => {
    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    expect(store.installations).toBe(1);
    expect(report.scope).toBe('installation');
    expect(report.forgotten).toBe('every row of the installation');
  });

  it('refuses a request that does not say who asked for it', async () => {
    await expect(
      forgetTrail({
        scope: { kind: 'installation' },
        requestedBy: '   ',
      }),
    ).rejects.toThrow(/who asked for it/);

    expect(store.installations).toBe(0);
  });

  it('refuses a pull request without a number', async () => {
    await expect(
      forgetTrail({
        scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 0 },
        requestedBy: 'author-1',
      }),
    ).rejects.toThrow(/positive number/);

    expect(store.pullRequests).toEqual([]);
  });

  it('refuses a request that is not a request', async () => {
    await expect(forgetTrail('forget everything')).rejects.toThrow(/has to be an object/);
    await expect(forgetTrail(null)).rejects.toThrow(/has to be an object/);
  });

  it('refuses a request that names no scope', async () => {
    await expect(forgetTrail({ requestedBy: 'author-1' })).rejects.toThrow(
      /what is to be forgotten/,
    );
  });

  it('refuses a scope the app does not know', async () => {
    await expect(
      forgetTrail({ scope: { kind: 'everything' }, requestedBy: 'author-1' }),
    ).rejects.toThrow(/scope the app knows/);

    expect(store.installations).toBe(0);
    expect(store.pullRequests).toEqual([]);
    expect(store.repositories).toEqual([]);
  });

  it('says what could not be removed, instead of reporting a delete that was not', async () => {
    store.failure = 'the store refused the delete';

    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    expect(report.failed).toEqual(['the store refused the delete']);
  });

  it('says what the request did not touch', async () => {
    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    expect(report.notRemoved.join(' ')).toMatch(/pull request itself/);
    expect(report.notRemoved.join(' ')).toMatch(/ticket/);
    expect(report.notRemoved.join(' ')).toMatch(/do not share a database/);
  });

  it('says that the counter of the files is not part of the trail of a pull request', async () => {
    const report = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });

    // The rows of the bug history are keyed by the path of a file and
    // belong to the file, so the trail of one pull request cannot take
    // them with it.
    expect(report.notRemoved.join(' ')).toMatch(/counter of the files/);
  });

  it('does not say that the counter of the files is missing, when the whole installation goes', async () => {
    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    // The installation is every file there is, so the counter of the files
    // goes with it.
    expect(report.notRemoved.join(' ')).not.toMatch(/counter of the files/);
  });
});
