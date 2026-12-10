import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetTrail } from './forget';

/**
 * The stand-in of the store.
 *
 * The store is used as it is — what it removes and how much of it there
 * was are the behaviour this test is about — and only the three deletes
 * are stood in for, so that the test can see what the module asked for.
 */
const store = vi.hoisted(() => ({
  pullRequests: [] as string[],
  repositories: [] as string[],
  installations: 0,
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../../../src/data/ownershipRepo',
  );
  return {
    ...actual,
    deleteTrailOfPullRequest: async (prKey: string) => {
      store.pullRequests.push(prKey);
      return { prOwnership: 1, prOwnershipFile: 2, deliveryEvent: 3, fileBugHistory: 4 };
    },
    deleteTrailOfRepository: async (repoUuid: string) => {
      store.repositories.push(repoUuid);
      return { prOwnership: 5, prOwnershipFile: 6, deliveryEvent: 7, fileBugHistory: 8 };
    },
    deleteTrailOfInstallation: async () => {
      store.installations += 1;
      return { prOwnership: 9, prOwnershipFile: 10, deliveryEvent: 11, fileBugHistory: 12 };
    },
  };
});

beforeEach(() => {
  store.pullRequests.length = 0;
  store.repositories.length = 0;
  store.installations = 0;
});

describe('forgetTrail', () => {
  it('forgets the trail of one pull request', async () => {
    const report = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });

    expect(store.pullRequests).toEqual(['repo-uuid:42']);
    expect(report.scope).toBe('pull-request');
    expect(report.removed).toEqual({
      prOwnership: 1,
      prOwnershipFile: 2,
      deliveryEvent: 3,
      fileBugHistory: 4,
    });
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
  });

  it('forgets the trail of the whole installation', async () => {
    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    expect(store.installations).toBe(1);
    expect(report.scope).toBe('installation');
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

  it('says what the request did not touch', async () => {
    const report = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    expect(report.notRemoved.join(' ')).toMatch(/pull request itself/);
    expect(report.notRemoved.join(' ')).toMatch(/ticket/);
    expect(report.notRemoved.join(' ')).toMatch(/do not share a database/);
  });
});
