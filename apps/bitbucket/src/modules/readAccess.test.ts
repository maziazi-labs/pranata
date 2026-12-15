import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readPanelWorkspace } from '../../../../src/core/panelContext';
import { readAccessOf } from './readAccess';

/**
 * The guard of the pull request app.
 *
 * The guard asks the platform — **as the person** — whether the person may
 * read a pull request, and it is the only proof of permission there is: the
 * app holds the site's own read permission, so a read made as the app would
 * answer "yes" to everybody.
 *
 * The platform is stood in for here, so that the guard's own rules are what
 * is under test: what it answers when the platform answers, and — the rule
 * that is easy to get wrong — what it answers when the platform answers
 * about a repository it does not know.
 */

const platform = vi.hoisted(() => ({
  asked: [] as { uuid: string; workspace?: string }[],
  answer: { ok: true, value: true, status: 200 } as unknown,
}));

vi.mock('../api/bitbucket', () => ({
  canReadPullRequest: async (repository: { uuid: string; workspace?: string }) => {
    platform.asked.push(repository);
    return platform.answer;
  },
}));

/** The answer of the platform: the pull request was there and was read. */
const ALLOWED = { ok: true, value: true, status: 200 };

/** The answer of the platform: the person may not read it. */
const FORBIDDEN = { ok: false, failure: { code: 'forbidden', status: 403 } };

/** The answer of the platform: there is no such thing. */
const NOT_FOUND = { ok: false, failure: { code: 'not_found', status: 404 } };

/** The answer of the platform: it said nothing. */
const UNREADABLE = { ok: false, failure: { code: 'unreadable', status: null } };

/** The workspace of the site, as the context of the platform spells it. */
const WORKSPACE = '{11111111-2222-4333-8444-555555555555}';

describe('the guard of a pull request', () => {
  beforeEach(() => {
    platform.asked.length = 0;
    platform.answer = ALLOWED;
  });

  it('says that the person may read the pull request when the platform says so', async () => {
    platform.answer = ALLOWED;

    expect(await readAccessOf('repo-uuid', 7, WORKSPACE)).toBe('allowed');
  });

  it('asks the platform under the address it was given', async () => {
    platform.answer = ALLOWED;

    await readAccessOf('repo-uuid', 7, WORKSPACE);

    expect(platform.asked).toEqual([{ uuid: 'repo-uuid', workspace: WORKSPACE }]);
  });

  it('refuses a pull request the person may not see', async () => {
    platform.answer = FORBIDDEN;

    expect(await readAccessOf('repo-uuid', 7, WORKSPACE)).toBe('refused');
  });

  it('refuses a pull request that is not there, with the same sentence', async () => {
    // The two causes are one answer: an answer that named the cause would
    // tell the caller whether a pull request they cannot see exists.
    platform.answer = NOT_FOUND;

    expect(await readAccessOf('repo-uuid', 7, WORKSPACE)).toBe('refused');
  });

  it('does not accuse the person when the platform does not know the address', async () => {
    // The platform answers a repository under its workspace and its slug and
    // never under the repository alone, so a read that names the repository
    // alone asks about a repository that is not there, and the answer says
    // nothing about the person. The app says that it could not check.
    platform.answer = NOT_FOUND;

    expect(await readAccessOf('repo-uuid', 7)).toBe('unverified');
  });

  it('does not accuse the person when the platform says nothing at all', async () => {
    platform.answer = UNREADABLE;

    expect(await readAccessOf('repo-uuid', 7, WORKSPACE)).toBe('unverified');
  });
});

describe('the workspace of the context', () => {
  it('is the one the context names', () => {
    expect(readPanelWorkspace({ workspaceId: WORKSPACE })).toBe(WORKSPACE);
  });

  it('is the one the trigger context names, with the braces put back', () => {
    // The trigger context carries the same id under the name of the cloud,
    // without the braces. A uuid that is read as a slug is a path of a
    // repository that is not there.
    expect(readPanelWorkspace({ cloudId: '11111111-2222-4333-8444-555555555555' })).toBe(
      WORKSPACE,
    );
  });

  it('is the one the extension names', () => {
    expect(readPanelWorkspace({ extension: { workspace: { uuid: WORKSPACE } } })).toBe(WORKSPACE);
  });

  it('is none when the context names none', () => {
    expect(readPanelWorkspace({})).toBeNull();
    expect(readPanelWorkspace(null)).toBeNull();
    expect(readPanelWorkspace('not a context')).toBeNull();
  });
});
