import { describe, expect, it } from 'vitest';
import { readPanelTarget } from './panelContext';

const PR_PAGE = 'https://bitbucket.org/my-team/repo.slug-1/pull-requests/5/overview';

describe('readPanelTarget', () => {
  it('reads the documented fields: the pull request id, and a workspace id that is a slug', () => {
    expect(
      readPanelTarget({
        workspaceId: 'my-team',
        pullRequest: { id: 5 },
        repository: { uuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}' },
        location: PR_PAGE,
      }),
    ).toEqual({ workspace: 'my-team', repoSlug: 'repo.slug-1', pullRequestId: 5 });
  });

  it('takes the slugs from the documented location when the context carries no usable ones', () => {
    // The documented context carries the repository as a wrapped UUID, which is not a slug.
    expect(
      readPanelTarget({
        workspaceId: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}',
        pullRequest: { id: 5 },
        repository: { uuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}' },
        location: PR_PAGE,
      }),
    ).toEqual({ workspace: 'my-team', repoSlug: 'repo.slug-1', pullRequestId: 5 });
  });

  it('reads the id from the location when the context carries no pull request object', () => {
    expect(readPanelTarget({ location: PR_PAGE })).toEqual({
      workspace: 'my-team',
      repoSlug: 'repo.slug-1',
      pullRequestId: 5,
    });
  });

  it('leaves every field absent, and never throws, when the context carries none of it', () => {
    const absent = { workspace: undefined, repoSlug: undefined, pullRequestId: undefined };
    expect(readPanelTarget(undefined)).toEqual(absent);
    expect(readPanelTarget(null)).toEqual(absent);
    expect(readPanelTarget('text')).toEqual(absent);
    expect(readPanelTarget({})).toEqual(absent);
    expect(readPanelTarget({ workspaceId: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}' })).toEqual(absent);
    expect(readPanelTarget({ pullRequest: { id: 'abc' }, repository: { uuid: '{15a31549}' } })).toEqual(absent);
  });

  it('reads a location that is not a pull request page as absent', () => {
    expect(readPanelTarget({ location: 'https://bitbucket.org/my-team/repo.slug-1/branch/main' })).toEqual({
      workspace: undefined,
      repoSlug: undefined,
      pullRequestId: undefined,
    });
    expect(readPanelTarget({ location: 'not a url' })).toEqual({
      workspace: undefined,
      repoSlug: undefined,
      pullRequestId: undefined,
    });
    expect(readPanelTarget({ location: 42 })).toEqual({
      workspace: undefined,
      repoSlug: undefined,
      pullRequestId: undefined,
    });
  });

  it('never reads a value that would not validate as a route segment', () => {
    expect(readPanelTarget({ workspaceId: '../other', location: 'https://x.org/a/b/pull-requests/5' })).toEqual({
      workspace: 'a',
      repoSlug: 'b',
      pullRequestId: 5,
    });
    expect(readPanelTarget({ pullRequest: { id: 1.5 } })).toEqual({
      workspace: undefined,
      repoSlug: undefined,
      pullRequestId: undefined,
    });
  });
});
