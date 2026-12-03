import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readPanelPayload } from './target';

/**
 * What the page of a panel sends to the server.
 *
 * The page reads its own context — the platform measured it on the
 * development site on 2026-12-01: `extension.pullRequest.id` and
 * `extension.repository.uuid`, the uuid wrapped in braces — and it sends
 * what it read.
 */

/** The context of the platform, stood in for. */
const bridge = vi.hoisted(() => ({
  context: null as unknown,
  fails: false,
}));

vi.mock('@forge/bridge', () => ({
  view: {
    getContext: async () => {
      if (bridge.fails) {
        throw new Error('the context could not be read');
      }
      return bridge.context;
    },
  },
}));

beforeEach(() => {
  bridge.context = {
    extension: {
      pullRequest: { id: 7 },
      repository: { uuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}' },
    },
  };
  bridge.fails = false;
});

describe('the payload of the page', () => {
  it('is what the page read from its own context', async () => {
    expect(await readPanelPayload()).toEqual({
      repositoryUuid: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789',
      prId: 7,
    });
  });

  it('is nothing when the context names no pull request', async () => {
    bridge.context = { extension: {} };
    expect(await readPanelPayload()).toBeNull();
  });

  it('is nothing when the context could not be read', async () => {
    bridge.fails = true;
    expect(await readPanelPayload()).toBeNull();
  });
});
