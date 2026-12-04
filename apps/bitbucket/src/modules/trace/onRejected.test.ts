import { beforeEach, describe, expect, it, vi } from 'vitest';

import { onRejected } from './onRejected';
import type { RejectedEvent } from './onRejected';

/** What the store was asked to clean, and what it answered. */
const store = vi.hoisted(() => ({
  cleanups: [] as { repoUuid: string; prId: number }[],
  survivors: [] as string[],
  listingComplete: true,
  error: null as unknown,
}));

/** What the database was asked to write. */
const database = vi.hoisted(() => ({
  ownership: [] as unknown[],
  events: [] as unknown[],
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/data/ownershipRepo');
  return {
    ...actual,
    saveOwnership: async (record: unknown) => {
      database.ownership.push(record);
    },
    recordDeliveryEvent: async (event: unknown) => {
      database.events.push(event);
    },
  };
});

vi.mock('../../../../../src/data/kvsStore', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/data/kvsStore');
  return {
    ...actual,
    cleanupPullRequest: async (_scope: unknown, repoUuid: string, prId: number) => {
      if (store.error !== null) throw store.error;
      store.cleanups.push({ repoUuid, prId });
      return {
        deletedKeys: [],
        failedKeys: [],
        survivors: store.survivors,
        listingComplete: store.listingComplete,
        attempts: 1,
      };
    },
  };
});

/** The event the platform delivers when a pull request is declined. */
function event(overrides: Partial<RejectedEvent> = {}): RejectedEvent {
  return {
    eventType: 'avi:bitbucket:rejected:pullrequest',
    repository: { uuid: '{repo-uuid-1}' },
    pullrequest: { id: 42 },
    ...overrides,
  };
}

beforeEach(() => {
  store.cleanups = [];
  store.survivors = [];
  store.listingComplete = true;
  store.error = null;
  database.ownership = [];
  database.events = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('the handler of the rejected event', () => {
  it('stops the event the app itself caused', async () => {
    await onRejected(event({ selfGenerated: true }));

    expect(store.cleanups).toEqual([]);
  });

  it('removes everything the pull request left in the store', async () => {
    await onRejected(event());

    expect(store.cleanups).toEqual([{ repoUuid: 'repo-uuid-1', prId: 42 }]);
  });

  it('writes nothing down: a declined pull request delivered nothing', async () => {
    await onRejected(event());

    expect(database.ownership).toEqual([]);
    expect(database.events).toEqual([]);
  });

  it('cleans nothing when the event carries no repository', async () => {
    await onRejected({
      eventType: 'avi:bitbucket:rejected:pullrequest',
      pullrequest: { id: 42 },
    });

    expect(store.cleanups).toEqual([]);
  });

  it('cleans nothing when the event carries no pull request number', async () => {
    await onRejected(event({ pullrequest: { id: -1 } }));

    expect(store.cleanups).toEqual([]);
  });

  it('cleans nothing when the event is not about a pull request', async () => {
    await onRejected(event({ eventType: 'avi:bitbucket:created:repository' }));

    expect(store.cleanups).toEqual([]);
  });

  it('does not throw when the cleanup failed', async () => {
    store.error = new Error('the store is away');

    await expect(onRejected(event())).resolves.toBeUndefined();
  });

  it('says that a key of the pull request survived the cleanup', async () => {
    store.survivors = ['pr:repo-uuid-1:42:files'];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await onRejected(event());

    expect(warn).toHaveBeenCalled();
  });

  it('says that the cleanup could not look at every key of the pull request', async () => {
    store.listingComplete = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await onRejected(event());

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not look at every key of the pull request'),
    );
  });
});
