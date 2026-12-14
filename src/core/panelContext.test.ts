import { describe, expect, it } from 'vitest';

import {
  PANEL_ACTION_RUN_CHECK,
  PANEL_PRESS_ACTIONS,
  isPanelPressAction,
  readPanelAction,
  readPanelContextTarget,
  readPanelPayloadTarget,
} from './panelContext';

/**
 * Reading the pull request a panel is about.
 *
 * The context of the platform was measured on the development site on
 * 2026-12-01: it carries the number of the pull request and the UUID of
 * the repository **wrapped in braces**. The rules here are pure functions,
 * so they are held without a tunnel and without a dev site.
 */

/** The repository, as the platform spells it. */
const BRACED = '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}';

/** The repository, as the store spells it. */
const BARE = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';

/** The workspace of the site, as the platform spells it. */
const WORKSPACE = '{11111111-2222-4333-8444-555555555555}';

/** The context of a pull request panel, as the platform delivered it. */
function context(prId: unknown = 7, uuid: unknown = BRACED): unknown {
  return {
    extension: {
      pullRequest: { id: prId },
      repository: { uuid },
    },
    accountId: 'account-id-of-the-person-looking',
    workspaceId: WORKSPACE,
    location: 'bitbucket.org',
  };
}

describe('the context of a panel', () => {
  it('names the pull request and takes the braces off the repository', () => {
    expect(readPanelContextTarget(context())).toEqual({
      repoUuid: BARE,
      prId: 7,
      workspace: WORKSPACE,
    });
  });

  it('names the workspace of the site', () => {
    // The platform answers a repository under its workspace and its slug and
    // never under the repository alone, so a panel that knows only the
    // repository cannot read it. The context names the workspace of the site.
    expect(readPanelContextTarget(context())?.workspace).toBe(WORKSPACE);
  });

  it('puts the braces back on a workspace that lost them', () => {
    // The trigger context carries the same id under the name of the cloud,
    // without the braces. A uuid that is read as a slug is a path of a
    // repository that is not there.
    const withoutBraces = {
      ...(context() as Record<string, unknown>),
      cloudId: '11111111-2222-4333-8444-555555555555',
    };
    expect(readPanelContextTarget(withoutBraces)?.workspace).toBe(WORKSPACE);
  });

  it('names no workspace when the context names none', () => {
    const bare = context() as Record<string, unknown>;
    delete bare.workspaceId;
    expect(readPanelContextTarget(bare)?.workspace).toBeUndefined();
  });

  it('takes the braces off only once', () => {
    // The braces are a wrapper of the platform's, not a part of the
    // repository: a repository that carries two of them is not a repository
    // the store knows either, and it is refused rather than guessed at.
    expect(readPanelContextTarget(context(7, `{{${BARE}}}`))).toBeNull();
  });

  it('reads the pull request under its own name when there is no extension', () => {
    expect(
      readPanelContextTarget({ pullRequest: { id: '12' }, repository: { uuid: BARE } }),
    ).toEqual({ repoUuid: BARE, prId: 12 });
  });

  it('reads past a candidate that names nothing', () => {
    // The context carries both spellings, and one of them may hold an object
    // that names no pull request: the first one that **names** a pull request
    // wins, not the first one that is an object.
    expect(
      readPanelContextTarget({
        extension: { pullRequest: {}, repository: { uuid: BRACED } },
        pullRequest: { id: 12 },
        repository: { uuid: BARE },
      }),
    ).toEqual({ repoUuid: BARE, prId: 12 });
    // And the two halves are read **independently**: the number of the
    // `extension` spelling and the repository of the other one are put
    // together, because a context that named the pull request under one
    // spelling and the repository under the other still names a pull
    // request — and a panel that could name it must not stay nameless.
    expect(
      readPanelContextTarget({
        extension: { pullRequest: { id: 7 }, repository: {} },
        pullRequest: { id: 12 },
        repository: { uuid: BARE },
      }),
    ).toEqual({ repoUuid: BARE, prId: 7 });
  });

  it('reads past a repository that is not a text', () => {
    // The two spellings of the repository are read one after the other, and
    // a spelling that holds something that is not a text names no
    // repository: the other spelling is read, and it may name one.
    expect(
      readPanelContextTarget({
        extension: { pullRequest: { id: 7 }, repository: { uuid: 42 } },
        repository: { uuid: BARE },
      }),
    ).toEqual({ repoUuid: BARE, prId: 7 });
  });

  it('names nothing when the context names no pull request', () => {
    expect(readPanelContextTarget({ extension: { repository: { uuid: BRACED } } })).toBeNull();
    expect(readPanelContextTarget({ extension: { pullRequest: { id: 7 } } })).toBeNull();
  });

  it('refuses a number that is not a pull request number', () => {
    expect(readPanelContextTarget(context(0))).toBeNull();
    expect(readPanelContextTarget(context(-1))).toBeNull();
    expect(readPanelContextTarget(context(1.5))).toBeNull();
    expect(readPanelContextTarget(context('seven'))).toBeNull();
  });

  it('refuses a repository that is nothing but braces and spaces', () => {
    expect(readPanelContextTarget(context(7, '{  }'))).toBeNull();
    expect(readPanelContextTarget(context(7, '{}'))).toBeNull();
    expect(readPanelContextTarget(context(7, ''))).toBeNull();
  });

  it('names nothing when the context is not an object at all', () => {
    expect(readPanelContextTarget(null)).toBeNull();
    expect(readPanelContextTarget(undefined)).toBeNull();
    expect(readPanelContextTarget('the context')).toBeNull();
    expect(readPanelContextTarget([{ extension: {} }])).toBeNull();
  });
});

describe('the payload of a panel', () => {
  it('names the pull request the page sent', () => {
    expect(readPanelPayloadTarget({ repositoryUuid: BRACED, prId: 7 })).toEqual({
      repoUuid: BARE,
      prId: 7,
    });
  });

  it('reads a number that came as a string', () => {
    expect(readPanelPayloadTarget({ repositoryUuid: BARE, prId: '7' })).toEqual({
      repoUuid: BARE,
      prId: 7,
    });
  });

  it('ignores the name of the action that was pressed', () => {
    // The marker is what tells the write path that a person asked. It does
    // not name the pull request, and a payload that names the action and no
    // pull request still names nothing.
    expect(
      readPanelPayloadTarget({ repositoryUuid: BARE, prId: 7, panelAction: 'runCheck' }),
    ).toEqual({ repoUuid: BARE, prId: 7 });
    expect(readPanelPayloadTarget({ panelAction: 'runCheck' })).toBeNull();
  });

  it('names nothing when the payload names no pull request', () => {
    expect(readPanelPayloadTarget({ prId: 7 })).toBeNull();
    expect(readPanelPayloadTarget({ repositoryUuid: BRACED })).toBeNull();
    expect(readPanelPayloadTarget({ repositoryUuid: BRACED, prId: 0 })).toBeNull();
    expect(readPanelPayloadTarget(null)).toBeNull();
  });

  it('refuses a repository that carries the braces twice', () => {
    // The braces are taken off **once**, and what is left still carries
    // them: that is not a spelling of a uuid, and guessing at it would name
    // a pull request that does not exist. The context path says the same,
    // and the payload path has to say it as well.
    expect(readPanelPayloadTarget({ repositoryUuid: `{${BRACED}}`, prId: 7 })).toBeNull();
    expect(readPanelContextTarget(context(7, `{${BRACED}}`))).toBeNull();
  });
});

describe('the action a request names', () => {
  it('is the name of the action that was pressed', () => {
    expect(readPanelAction({ panelAction: PANEL_ACTION_RUN_CHECK })).toBe(PANEL_ACTION_RUN_CHECK);
  });

  it('is nothing when the request names no action', () => {
    // A panel that renders is not a person asking, and the write path may
    // not be reached by accident.
    expect(readPanelAction({})).toBeNull();
    expect(readPanelAction({ panelAction: '' })).toBeNull();
    expect(readPanelAction({ panelAction: 42 })).toBeNull();
    expect(readPanelAction(null)).toBeNull();
    expect(readPanelAction('runCheck')).toBeNull();
  });
});

describe('the closed set of the actions a panel presses', () => {
  it('holds every action of the panel', () => {
    // The set is the closed set of the panel's own buttons, and the guard
    // of it is the core's: the resolver that refuses a request and the
    // store that hands out the scope of a press read the same set, so the
    // two cannot drift apart.
    expect(PANEL_PRESS_ACTIONS.length).toBeGreaterThan(0);

    for (const action of PANEL_PRESS_ACTIONS) {
      expect(isPanelPressAction(action), action).toBe(true);
    }
  });

  it('refuses a name that is not one of them', () => {
    // A name that is a **prefix** of an action of the set is not an action
    // of the set: a request that names another action is not a press of the
    // panel's button, and it may not spend a credit.
    for (const action of PANEL_PRESS_ACTIONS) {
      expect(isPanelPressAction(action.slice(0, -1)), action).toBe(false);
    }
    expect(isPanelPressAction('')).toBe(false);
    expect(isPanelPressAction('somethingElse')).toBe(false);
  });
});
