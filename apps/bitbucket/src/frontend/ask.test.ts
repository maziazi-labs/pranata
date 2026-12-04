import { beforeEach, describe, expect, it, vi } from 'vitest';

import { askRun, askStatus } from './ask';
import { PANEL_ACTION_FIELD, PANEL_ACTION_RUN_CHECK, readPanelAction } from '../../../../src/core/panelContext';

/**
 * What the page asks the server.
 *
 * The page asks the server **always**: a page that could not read its own
 * context has nothing of its own to send, so it sends an empty payload and
 * asks anyway — while the server reads the context of the platform itself
 * and answers from it.
 */

/** An answer the page can show. */
const ANSWER = {
  view: {
    outcome: 'pass',
    badge: 'Cleared',
    headline: 'Cleared for review',
    failures: [],
    checkedAt: null,
    status: 'READY_FOR_LEAD',
  },
  degradations: [],
};

/** The bridge of the platform, stood in for. */
const bridge = vi.hoisted(() => ({
  calls: [] as { key: string; payload: unknown }[],
  response: null as unknown,
  fails: false,
}));

vi.mock('@forge/bridge', () => ({
  invoke: async (key: string, payload: unknown) => {
    bridge.calls.push({ key, payload });
    if (bridge.fails) {
      throw new Error('the server could not answer');
    }
    return bridge.response;
  },
}));

beforeEach(() => {
  bridge.calls.length = 0;
  bridge.response = ANSWER;
  bridge.fails = false;
});

describe('asking the server what the check concluded', () => {
  it('asks with what the page read', async () => {
    const answer = await askStatus({ repositoryUuid: 'repo', prId: 7 });

    expect(bridge.calls[0]?.key).toBe('getCheckStatus');
    expect(bridge.calls[0]?.payload).toEqual({ repositoryUuid: 'repo', prId: 7 });
    expect(answer?.view.badge).toBe('Cleared');
  });

  it('asks even when the page read nothing', async () => {
    // The server reads the context of the platform itself: a page that could
    // not read its own context still has something to ask.
    const answer = await askStatus(null);

    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0]?.payload).toEqual({});
    expect(answer?.view.badge).toBe('Cleared');
  });

  it('says nothing when the answer is not one the page can show', async () => {
    bridge.response = { view: 'not a view' };

    expect(await askStatus(null)).toBeNull();
  });

  it('lets the failure through, so that the page can say that it failed', async () => {
    bridge.fails = true;

    await expect(askStatus(null)).rejects.toThrow();
  });
});

describe('asking the server to run the check', () => {
  it('names the action that was pressed', async () => {
    await askRun({ repositoryUuid: 'repo', prId: 7 });

    expect(bridge.calls[0]?.key).toBe('runCheckNow');
    expect(bridge.calls[0]?.payload).toEqual({
      repositoryUuid: 'repo',
      prId: 7,
      [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK,
    });
    // And the **core's own reader** finds it: the page and the server name
    // the field the same way. Two spellings of it would refuse every press,
    // and nothing would say why.
    expect(readPanelAction(bridge.calls[0]?.payload)).toBe(PANEL_ACTION_RUN_CHECK);
  });

  it('names the action even when the page read nothing', async () => {
    // The write path takes the pull request from the server's own context:
    // the only thing the page has to say is which button was pressed.
    await askRun(null);

    expect(bridge.calls[0]?.payload).toEqual({
      [PANEL_ACTION_FIELD]: PANEL_ACTION_RUN_CHECK,
    });
    expect(readPanelAction(bridge.calls[0]?.payload)).toBe(PANEL_ACTION_RUN_CHECK);
  });
});
