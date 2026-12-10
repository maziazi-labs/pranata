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

  it('says that the counter of the files is not removed, whatever the scope is', async () => {
    const pullRequest = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });
    const repository = await forgetTrail({
      scope: { kind: 'repository', repoUuid: 'repo-uuid' },
      requestedBy: 'author-1',
    });
    const installation = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    // The counter of the files belongs to the file, and the counter a
    // customer has is written by the other app, in its own database. It
    // is not removed here — not by a pull request, not by a repository,
    // and not by the whole installation.
    for (const report of [pullRequest, repository, installation]) {
      expect(report.notRemoved.join(' ')).toMatch(/counter of the files/);
      expect(report.notRemoved.join(' ')).toMatch(/the site/);
    }
  });

  it('says that the rows this app holds went with the installation', async () => {
    const installation = await forgetTrail({
      scope: { kind: 'installation' },
      requestedBy: 'author-1',
    });

    // The installation is every file there is, so the rows of this app's
    // own table go with it — what is left is the counter of the other app.
    expect(installation.notRemoved.join(' ')).toMatch(/went with the installation/);
    expect(installation.notRemoved.join(' ')).not.toMatch(/not to the installation/);
  });

  it('names the cached verdicts, the guides and the cut-off markers as things that are not removed', async () => {
    const report = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });

    // The caches are keyed by the hash of a diff, so a request cannot name
    // them and a forget cannot remove them.
    expect(report.notRemoved.join(' ')).toMatch(/cached verdicts/);
    expect(report.notRemoved.join(' ')).toMatch(/reading guides/);
    expect(report.notRemoved.join(' ')).toMatch(/cut-off markers/);
    expect(report.notRemoved.join(' ')).toMatch(/seven days/);
    expect(report.notRemoved.join(' ')).toMatch(/an hour/);
  });

  it('names the subject of the counter of the files, for the scope it names', async () => {
    const pullRequest = await forgetTrail({
      scope: { kind: 'pull-request', repoUuid: 'repo-uuid', prId: 42 },
      requestedBy: 'author-1',
    });
    const repository = await forgetTrail({
      scope: { kind: 'repository', repoUuid: 'repo-uuid' },
      requestedBy: 'author-1',
    });

    expect(pullRequest.notRemoved.join(' ')).toMatch(/not to the pull request/);
    expect(repository.notRemoved.join(' ')).toMatch(/not to the repository/);
  });

  it('refuses a uuid that still carries braces after the braces are taken off', async () => {
    await expect(
      forgetTrail({
        scope: { kind: 'repository', repoUuid: '{{repo-uuid}}' },
        requestedBy: 'author-1',
      }),
    ).rejects.toThrow(/cannot carry braces/);

    expect(store.repositories).toEqual([]);
  });
});
