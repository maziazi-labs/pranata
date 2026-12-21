import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  approvePullRequest,
  createPullRequestTask,
  listRepositoryPaths,
  postPullRequestComment,
  readForgetRights,
  readPullRequest,
  readPullRequestAuthor,
  readPullRequestCommits,
  readPullRequestDiff,
  readPullRequestDiffstat,
  readPullRequestOwnership,
  readPullRequestTasks,
  resolveRepository,
  setPullRequestTaskState,
} from './bitbucket';
import { repositoryRefOfEvent } from './repositoryRef';
import type { RepositoryRef } from './bitbucket';

/**
 * The stand-in for `@forge/api`.
 *
 * The client is asked for one path at a time, so the stand-in answers with
 * one queued body per call, in the order the calls come. A call that was not
 * queued throws: a test that does not expect a call should fail rather than
 * read an answer it never arranged.
 *
 * The stand-in for `route` behaves like the real one: a path is written as
 * it is, a query is written as it is encoded, and a parameter that would
 * change the path is refused — by throwing, as the real one does. A test
 * therefore sees the path the platform would see, and a client that sends an
 * unsafe path fails its own test.
 *
 * The real `route` (`@forge/api`'s `safeUrl.js`) writes a **path** parameter
 * into the path **as it is** — only a **query** parameter is encoded — so a
 * segment that goes into a path is encoded by the caller that writes it. A
 * stand-in that encoded the path as well would encode what the client had
 * already encoded: the path would carry `%257B` where the platform expects
 * `%7B`, and the test would pass while the platform answered a path nobody
 * asked for.
 */
const fake = vi.hoisted(() => {
  const calls: {
    method: string;
    url: string;
    init: { method?: string; body?: unknown } | undefined;
    /** Who the call was made as: the app, or the person it acts for. */
    as: 'app' | 'user';
  }[] = [];
  const queues = new Map<string, { status: number; body: string }[]>();
  const handlers = new Map<string, (url: string) => { status: number; body: string }>();
  return { calls, queues, handlers };
});

vi.mock('@forge/api', () => {
  const asRoute = (value: unknown): { value: string } | null => {
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as { value?: unknown };
    return typeof candidate.value === 'string' ? { value: candidate.value } : null;
  };

  // The three lists the real `route` refuses a path parameter with. They are
  // the real ones, item for item: the real one refuses `.%2e` as well as
  // `..`, and a stand-in that refused less would let a path through that the
  // platform refuses.
  const DOUBLE_DOT = ['..', '.%2e', '%2e.', '%2e%2e', '.%2E', '.%2E.', '%2E%2e'];
  const DIRECTORY_PATH = ['/', '\\'];
  const ENDS_PATH = ['?', '#'];

  const containsOneOf = (needles: readonly string[], haystack: string): boolean =>
    needles.some((needle) => haystack.includes(needle));

  const buildRoute = (
    template: TemplateStringsArray,
    ...parameters: unknown[]
  ): { value: string } => {
    let mode: 'path' | 'query' = 'path';
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      const fragment = template[index] ?? '';
      if (containsOneOf(ENDS_PATH, fragment)) mode = 'query';
      result += fragment;
      if (index >= parameters.length) break;

      const parameter = parameters[index];
      const route = asRoute(parameter);
      if (mode === 'query') {
        // The query is written encoded — and only the query is.
        if (route !== null) {
          result += encodeURIComponent(route.value);
        } else if (parameter instanceof URLSearchParams) {
          result += parameter.toString();
        } else {
          result += encodeURIComponent(String(parameter));
        }
        continue;
      }
      if (route !== null) {
        result += route.value;
        continue;
      }

      // The path is written as it is: the real `route` does not encode a
      // path parameter, so the caller has to write a segment it can go
      // into. A parameter that would change the path is refused — by
      // throwing, as the real one does.
      const text = String(parameter);
      if (
        containsOneOf(DOUBLE_DOT, text) ||
        containsOneOf(ENDS_PATH, text) ||
        containsOneOf(DIRECTORY_PATH, text)
      ) {
        throw new Error('Disallowing path manipulation attempt.');
      }
      result += text;
    }
    return { value: result };
  };

  const respond = async (
    method: string,
    url: string,
    init?: { method?: string; body?: unknown },
    as: 'app' | 'user' = 'app',
  ) => {
    fake.calls.push({ method, url, init, as });
    const handler = fake.handlers.get(method);
    if (handler !== undefined) {
      const answer = handler(url);
      return {
        ok: answer.status >= 200 && answer.status < 300,
        status: answer.status,
        text: async () => answer.body,
        headers: { get: () => null },
      };
    }
    const queue = fake.queues.get(method);
    const next = queue?.shift();
    if (next === undefined) {
      throw new Error(`unexpected ${method} call: ${url}`);
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => next.body,
      headers: { get: () => null },
    };
  };

  const urlOf = (path: { value: string } | string): string =>
    typeof path === 'string' ? path : path.value;

  return {
    default: {
      asApp: () => ({
        requestBitbucket: (path: { value: string } | string, init?: { method?: string; body?: unknown }) =>
          respond('bitbucket', urlOf(path), init),
        requestJira: (path: { value: string } | string) => respond('jira', urlOf(path)),
        requestConfluence: (path: { value: string } | string) =>
          respond('confluence', urlOf(path)),
      }),
      asUser: () => ({
        requestBitbucket: (path: { value: string } | string, init?: { method?: string; body?: unknown }) =>
          respond('bitbucket', urlOf(path), init, 'user'),
      }),
    },
    route: buildRoute,
  };
});

const repository: RepositoryRef = { uuid: 'repo-uuid-1' };

/** Queues one answer for the next call of a method. */
function queue(method: string, status: number, body: string): void {
  const list = fake.queues.get(method) ?? [];
  list.push({ status, body });
  fake.queues.set(method, list);
}

/** The body of a pull request as the platform spells it. */
function pullRequestBody(): string {
  return JSON.stringify({
    id: 7,
    title: 'Export respects the timezone',
    description: 'PROJ-114',
    source: { branch: { name: 'feature/PROJ-114' }, commit: { hash: 'abc123' } },
    destination: { branch: { name: 'main' } },
  });
}

/** The body of a repository, in the workspace the platform says it is in. */
function repositoryBodyOf(workspace: string): string {
  return JSON.stringify({
    type: 'repository',
    slug: 'repo-a',
    workspace: { type: 'workspace', slug: workspace, uuid: '{ws-uuid-1}' },
  });
}

describe('the Bitbucket client', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('reads what the pull request is', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual({
      id: 7,
      title: 'Export respects the timezone',
      description: 'PROJ-114',
      sourceBranch: 'feature/PROJ-114',
      destinationBranch: 'main',
      headCommit: 'abc123',
      createdOn: null,
    });
  });

  it('reads the moment the pull request was created', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: 'PROJ-114',
        source: { branch: { name: 'feature/PROJ-114' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
        created_on: '2026-11-20T10:00:00.000000+00:00',
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.createdOn).toBe('2026-11-20T10:00:00.000000+00:00');
  });

  it('refuses a pull request whose moment of creation is not a moment', async () => {
    // The site answered with a field, and the field does not say when the
    // pull request was created. That is not a pull request without a moment:
    // it is a pull request this app could not read.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: 'PROJ-114',
        source: { branch: { name: 'feature/PROJ-114' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
        created_on: 20261120,
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
  });

  it('refuses a pull request whose moment of creation is empty', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: 'PROJ-114',
        source: { branch: { name: 'feature/PROJ-114' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
        created_on: '',
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
  });

  it('addresses the repository by its uuid when no slug is known', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest(repository, 7);

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
  });

  it('addresses the repository by its slugs when they are known', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest({ uuid: 'repo-uuid-1', workspace: 'pranata-demo', slug: 'pranata-demo' }, 7);

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/pranata-demo/pranata-demo/pullrequests/7');
  });

  it('addresses the repository by its workspace and its braced uuid when the slug is not known', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest({ uuid: 'repo-uuid-1', workspace: 'pranata-demo' }, 7);

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/pranata-demo/%7Brepo-uuid-1%7D/pullrequests/7');
  });

  it('addresses the repository by the uuid of its workspace when the workspace is a uuid', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest({ uuid: 'repo-uuid-1', workspace: '{workspace-uuid-1}' }, 7);

    expect(fake.calls[0]?.url).toBe(
      '/2.0/repositories/%7Bworkspace-uuid-1%7D/%7Brepo-uuid-1%7D/pullrequests/7',
    );
  });

  it('writes the braces of the uuid into the path encoded exactly once', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest({ uuid: 'repo-uuid-1', workspace: '{workspace-uuid-1}' }, 7);

    const url = fake.calls[0]?.url ?? '';
    // The braces are encoded **once**: `%7B` and `%7D`, and never `%25` —
    // which is what the encoding of an encoding looks like. A path that
    // carried `%257B` would name nothing the platform knows.
    expect(url).toContain('%7Bworkspace-uuid-1%7D');
    expect(url).toContain('%7Brepo-uuid-1%7D');
    expect(url).not.toContain('%25');
    expect(url).not.toContain('{');
    expect(url).not.toContain('}');
  });

  it('refuses a repository whose uuid cannot go into a path', async () => {
    const answer = await readPullRequest({ uuid: '../other' }, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('tries the next spelling of the repository when the platform has no such thing', async () => {
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
    expect(fake.calls[1]?.url).toBe('/2.0/repositories/%7Brepo-uuid-1%7D/pullrequests/7');
  });

  it('reads a repository whose uuid the platform spells with braces', async () => {
    queue('bitbucket', 200, pullRequestBody());

    await readPullRequest({ uuid: '{repo-uuid-1}' }, 7);

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
  });

  it('resolves the spelling of the repository once for the other reads', async () => {
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue('bitbucket', 200, JSON.stringify({ uuid: '{repo-uuid-1}' }));

    const resolved = await resolveRepository(repository);

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.url).toBe('/2.0/repositories/%7Brepo-uuid-1%7D');

    // The read that follows asks only for the spelling that answered.
    queue('bitbucket', 200, pullRequestBody());
    const answer = await readPullRequest(resolved.value, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls[2]?.url).toBe('/2.0/repositories/%7Brepo-uuid-1%7D/pullrequests/7');
  });

  it('says there is no such thing when no spelling of the repository answers', async () => {
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue('bitbucket', 404, '{"message":"no such repository"}');

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'not_found', status: 404 } });
  });

  it('refuses a pull request number that is not one', async () => {
    const answer = await readPullRequest(repository, 0);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('says the platform forbade the read when it answers 403', async () => {
    queue('bitbucket', 403, '{"message":"Your credentials lack one or more required privilege scopes."}');

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });

  it('says the platform had a bad day when it answers 500', async () => {
    queue('bitbucket', 500, 'oops');

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('says the call never arrived when the platform throws', async () => {
    // Nothing is queued, so the stand-in throws: the call never arrived.
    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreachable', status: null } });
  });

  it('refuses a body it cannot read, rather than believing it', async () => {
    queue('bitbucket', 200, '{"id":"seven"}');

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a pull request that has no title', async () => {
    queue('bitbucket', 200, JSON.stringify({ id: 7 }));

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a body that is not a diff, rather than believing it', async () => {
    queue('bitbucket', 200, '<html>not a diff</html>');

    const answer = await readPullRequestDiff(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('reads an empty diff as an empty diff', async () => {
    queue('bitbucket', 200, '');

    const answer = await readPullRequestDiff(repository, 7);

    expect(answer).toEqual({ ok: true, value: '', status: 200 });
  });

  it('reads the diff as the text it is', async () => {
    queue('bitbucket', 200, 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-a\n+b');

    const answer = await readPullRequestDiff(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toContain('diff --git a/src/a.ts b/src/a.ts');
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7/diff');
  });

  it('reads every page of the diffstat', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        page: 1,
        pagelen: 100,
        size: 2,
        values: [
          {
            status: 'modified',
            lines_added: 2,
            lines_removed: 1,
            old: { path: 'a.ts' },
            new: { path: 'a.ts' },
          },
        ],
        next: 'https://api.bitbucket.org/2.0/next',
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        page: 2,
        pagelen: 100,
        size: 2,
        values: [
          {
            status: 'removed',
            lines_added: 0,
            lines_removed: 9,
            old: { path: 'b.ts' },
            new: { path: '' },
          },
        ],
      }),
    );

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.files).toEqual([
      { path: 'a.ts', status: 'modified', linesAdded: 2, linesRemoved: 1 },
      { path: 'b.ts', status: 'removed', linesAdded: 0, linesRemoved: 9 },
    ]);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/pullrequests/7/diffstat?pagelen=100&page=1',
    );
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/pullrequests/7/diffstat?pagelen=100&page=2',
    );
  });

  it('takes the old path of a file that was removed', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ status: 'removed', lines_added: 0, lines_removed: 9, old: { path: 'gone.ts' } }],
      }),
    );

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.files[0]?.path).toBe('gone.ts');
  });

  it('calls a status the app does not model unknown', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ status: 'chmodded', lines_added: 1, lines_removed: 0, new: { path: 'a.ts' } }],
      }),
    );

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.files[0]?.status).toBe('unknown');
  });

  it('says the diffstat was cut off when the pages run out', async () => {
    for (let page = 0; page < 20; page += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({
          values: [
            {
              status: 'modified',
              lines_added: 1,
              lines_removed: 0,
              new: { path: `a${page}.ts` },
            },
          ],
          next: 'https://api.bitbucket.org/2.0/next',
        }),
      );
    }

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.files).toHaveLength(20);
  });

  it('reads the commits, and takes the first line of a message', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ hash: 'abc123', message: { raw: 'fix: the invoice\n\nA long body.' } }],
      }),
    );

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.commits).toEqual([{ hash: 'abc123', title: 'fix: the invoice' }]);
  });

  it('lists the files of the repository, level by level', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'src', type: 'commit_directory' },
          { path: 'README.md', type: 'commit_file' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'core', type: 'commit_directory' },
          { path: 'index.ts', type: 'commit_file' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ path: 'client.test.ts', type: 'commit_file' }],
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.paths).toEqual(['README.md', 'src/index.ts', 'src/core/client.test.ts']);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/?pagelen=100');
    expect(fake.calls[1]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/src/?pagelen=100');
    expect(fake.calls[2]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/src/core/?pagelen=100',
    );
  });

  it('asks the path without the slash once, and goes on with the shape that answered', async () => {
    // The platform answers `404` to the path of a directory that ends in a
    // slash, and answers the path without one. The shape that answered is the
    // shape the next calls are asked in: the shape is asked once, and not
    // once per directory.
    fake.handlers.set('bitbucket', (url: string) => {
      if (url.endsWith('/src/abc123/?pagelen=100')) {
        return { status: 404, body: '{"message":"no such thing"}' };
      }
      if (url.endsWith('/src/abc123?pagelen=100')) {
        return {
          status: 200,
          body: JSON.stringify({
            values: [
              { path: 'src', type: 'commit_directory' },
              { path: 'tests', type: 'commit_directory' },
            ],
          }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ values: [{ path: 'a.ts', type: 'commit_file' }] }),
      };
    });

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    // Four reads: the root in the shape that is not there, the root in the
    // shape that is, and the two directories below it in that shape.
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/?pagelen=100');
    expect(fake.calls[1]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123?pagelen=100');
    expect(fake.calls[2]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/src?pagelen=100');
    expect(fake.calls[3]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/tests?pagelen=100');
  });

  it('says the listing was a part of the tree when the tree is bigger than the bounds', async () => {
    const directories = Array.from({ length: 20 }, (_, index) => ({
      path: `dir-${index}`,
      type: 'commit_directory',
    }));
    queue('bitbucket', 200, JSON.stringify({ values: directories }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
  });

  it('refuses a commit that cannot go into a path', async () => {
    const answer = await listRepositoryPaths(repository, 'abc/123');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });
  it('reads a pull request without a description as one with no description', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: null,
        source: { branch: { name: 'feature' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.description).toBe('');
  });

  it('refuses a pull request whose description it cannot read', async () => {
    // The description is a text, or it is null: the platform spells a pull
    // request without one as null. A description in any other shape is a
    // description this client could not read, and a pull request that cannot
    // be read is refused — the same way the title, the branches and the
    // commit are.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: 42,
        source: { branch: { name: 'feature' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a pull request whose description the platform did not carry', async () => {
    // The platform did not carry the description: whether the pull request
    // has one is not known, and a caller that is handed an empty description
    // would read a pull request without one where the truth is that it could
    // not be read.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        source: { branch: { name: 'feature' }, commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a diffstat page that is not a page', async () => {
    queue('bitbucket', 200, JSON.stringify({ error: { message: 'not a page' } }));

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('says the diffstat is a part of one when an entry cannot be read', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { status: 'modified', lines_added: 1, lines_removed: 0, new: { path: 'a.ts' } },
          { status: 'modified', new: { path: 'b.ts' } },
        ],
      }),
    );

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.files).toHaveLength(1);
  });

  it('says the whole read failed when a page after the first cannot be read', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [], next: 'https://api.bitbucket.org/next' }));
    queue('bitbucket', 500, 'oops');

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('reads a commit whose message is a plain string', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [{ hash: 'abc123', message: 'fix: one' }] }));

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.commits).toEqual([{ hash: 'abc123', title: 'fix: one' }]);
  });

  it('says the commits are a part of one when a commit cannot be read', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [{ message: 'fix: one' }] }));

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.commits).toHaveLength(0);
  });

  it('says the commits were cut off when the pages run out', async () => {
    for (let page = 0; page < 20; page += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({
          values: [{ hash: `abc${page}`, message: { raw: 'fix: one' } }],
          next: `https://api.bitbucket.org/2.0/next?page=cursor${page}`,
        }),
      );
    }

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.commits).toHaveLength(20);
    expect(answer.status).toBe(200);
  });

  it('asks for the commits without a cursor, and for the next page with the cursor the answer named', async () => {
    // The commits of a pull request are addressed by a cursor: the first page
    // is asked for without one, and the next page carries the cursor of the
    // `next` link of the answer before it.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ hash: 'abc1', message: { raw: 'fix: one' } }],
        next: 'https://api.bitbucket.org/2.0/next?page=67Fg',
      }),
    );
    queue('bitbucket', 200, JSON.stringify({ values: [{ hash: 'abc2', message: { raw: 'fix: two' } }] }));

    const answer = await readPullRequestCommits(repository, 7);

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7/commits?pagelen=100');
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/pullrequests/7/commits?pagelen=100&page=67Fg',
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.commits).toHaveLength(2);
    expect(answer.value.complete).toBe(true);
  });

  it('says the commits are a part of the list when the answer names a next page without a cursor', async () => {
    // The answer names a next page and does not say how to ask for it: the
    // commits are a part of the list, and the listing says so.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ hash: 'abc1', message: { raw: 'fix: one' } }],
        next: 'https://api.bitbucket.org/2.0/next',
      }),
    );

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.commits).toHaveLength(1);
    expect(fake.calls).toHaveLength(1);
  });

  it('says the whole read failed when a page of commits after the first cannot be read', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [], next: 'https://api.bitbucket.org/next?page=cursor1' }),
    );
    queue('bitbucket', 500, 'oops');

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('reads every page of a directory', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ path: 'a.ts', type: 'commit_file' }],
        next: 'https://api.bitbucket.org/next?page=cursor1',
      }),
    );
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'b.ts', type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.paths).toEqual(['a.ts', 'b.ts']);
    expect(fake.calls).toHaveLength(2);
  });

  it('asks for a directory without a cursor, and for the next page with the cursor the answer named', async () => {
    // The listing of a directory is addressed by a cursor, the same way the
    // commits of a pull request are.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ path: 'a.ts', type: 'commit_file' }],
        next: 'https://api.bitbucket.org/next?page=67Fg',
      }),
    );
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'b.ts', type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/?pagelen=100');
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/?pagelen=100&page=67Fg',
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.paths).toEqual(['a.ts', 'b.ts']);
  });

  it('says the listing is a part of the tree when the answer names a next page without a cursor', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ path: 'a.ts', type: 'commit_file' }],
        next: 'https://api.bitbucket.org/next',
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toEqual(['a.ts']);
    // The directory is a part of one, and it is named.
    expect(answer.value.unreadDirectories).toEqual(['.']);
    expect(fake.calls).toHaveLength(1);
  });

  it('says the listing is a part of the tree when a directory has more pages than the bound', async () => {
    for (let page = 0; page < 20; page += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({
          values: [{ path: `a${page}.ts`, type: 'commit_file' }],
          next: `https://api.bitbucket.org/next?page=cursor${page}`,
        }),
      );
    }

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toHaveLength(20);
  });

  it('says the listing is a part of the tree when the tree is deeper than the bound', async () => {
    // The bound of the walk is ten levels, so a tree of eleven levels is
    // deeper than the walk may go.
    for (let level = 0; level <= 10; level += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({ values: [{ path: `level-${level}`, type: 'commit_directory' }] }),
      );
    }

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
  });

  it('walks a tree that is nested deeper than three levels', async () => {
    // The repository of this app is nested deeper than three levels: the
    // walk has to reach the fourth one, or the test-evidence check is asked
    // about a tree that was never whole.
    for (let level = 1; level <= 3; level += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({ values: [{ path: `level-${level}`, type: 'commit_directory' }] }),
      );
    }
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'index.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.paths).toEqual(['level-1/level-2/level-3/index.ts']);
  });

  it('says the listing is a part of the tree when a directory cannot go into a path', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'a/../b', type: 'commit_directory' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toHaveLength(0);
  });

  it('asks for a directory whose name has a space in it, written into the path', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'my folder', type: 'commit_directory' }] }));
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'a.ts', type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['my folder/a.ts']);
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/my%20folder/?pagelen=100',
    );
  });

  it('says the listing is a part of the tree when the calls run out', async () => {
    // The repository answers with sixteen directories, each of them with two
    // pages and a directory of its own: the walk asks for 1 + 32 + 16 calls
    // and the listing may make 40 of them.
    const directories = Array.from({ length: 16 }, (_, index) => ({
      path: `dir-${index}`,
      type: 'commit_directory',
    }));
    fake.handlers.set('bitbucket', (url: string) => {
      if (url.includes('/src/abc123/?')) {
        return { status: 200, body: JSON.stringify({ values: directories }) };
      }
      const match = /\/src\/abc123\/([^?]*)\?/.exec(url);
      // The path of a directory ends in a slash, and the slash is not a
      // segment of the path.
      const path = (match === null ? '' : decodeURIComponent(match[1] ?? '')).replace(/\/$/, '');
      // The name of the directory is the last segment of the path: a
      // directory of a directory is named by its own name.
      const name = path.split('/').pop() ?? '';
      // The listing is addressed by a cursor: a request that carries none is
      // the first page of the directory, and one that carries one is a page
      // after it.
      const first = /[?&]page=/.test(url) === false;
      if (name.startsWith('dir-')) {
        if (first) {
          return {
            status: 200,
            body: JSON.stringify({
              values: [{ path: `${name}.ts`, type: 'commit_file' }],
              next: `https://api.bitbucket.org/next?page=cursor-${name}`,
            }),
          };
        }
        return {
          status: 200,
          body: JSON.stringify({
            values: [{ path: `sub-${name.slice('dir-'.length)}`, type: 'commit_directory' }],
          }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ values: [{ path: `${name}.ts`, type: 'commit_file' }] }),
      };
    });

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    // The bound is the bound: the listing asks for 1 + 32 + 16 reads and
    // makes 40 of them.
    expect(fake.calls).toHaveLength(40);
  });

  it('carries the status of the last answer of the listing', async () => {
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'a.ts', type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.status).toBe(200);
  });

  it('says the listing is a part of the tree when a name cannot be written into a path', async () => {
    // A name with a lone surrogate cannot be written into a path: the
    // encoding of it throws, and a throw is not a thing that happens here.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: '\ud800', type: 'commit_directory' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toEqual([]);
  });

  it('resolves the spelling of the repository once for the whole listing', async () => {
    // The first spelling is asked in both of its shapes, and neither of them
    // is there; the second spelling answers.
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src', type: 'commit_directory' }] }),
    );
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'a.ts', type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['src/a.ts']);
    // The spelling is resolved once: the directory below is asked for under
    // the spelling that answered, and not under the one that did not.
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls[2]?.url).toBe(
      '/2.0/repositories/%7Brepo-uuid-1%7D/src/abc123/?pagelen=100',
    );
    expect(fake.calls[3]?.url).toBe(
      '/2.0/repositories/%7Brepo-uuid-1%7D/src/abc123/src/?pagelen=100',
    );
  });

  it('says the whole listing failed when a directory page is not a page', async () => {
    queue('bitbucket', 200, JSON.stringify({ error: { message: 'not a page' } }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('reads a nested listing whose paths are spelled from the root', async () => {
    // The platform spells the path of every entry of a listing from the root
    // of the repository — in every listing, and not only in the listing of
    // the root. A listing of `tests` answers `tests/test_project` and
    // `tests/__init__.py`, and the walk reads them the way they were
    // spelled: a path from the root is the way the platform names a thing,
    // and not an anomaly.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'tests', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'tests/test_project', type: 'commit_directory' },
          { path: 'tests/__init__.py', type: 'commit_file' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ path: 'tests/test_project/test_one.py', type: 'commit_file' }],
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    // The tree was read whole: nothing of it was left out.
    expect(answer.value.complete).toBe(true);
    expect(answer.value.unreadDirectories).toEqual([]);
    expect(answer.value.paths).toEqual([
      'tests/__init__.py',
      'tests/test_project/test_one.py',
    ]);
    // The directory is asked at the path the platform spelled it.
    expect(fake.calls[1]?.url).toBe('/2.0/repositories/repo-uuid-1/src/abc123/tests/?pagelen=100');
    expect(fake.calls[2]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/tests/test_project/?pagelen=100',
    );
  });

  it('takes the path of a file of a nested listing as the platform spells it', async () => {
    // The path of a file is the path from the root of the repository, and it
    // is taken as it is given: the file of `src/billing` is
    // `src/billing/invoice.ts`, and the listing holds it as it was spelled.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src/billing', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src/billing/invoice.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.unreadDirectories).toEqual([]);
    expect(answer.value.paths).toEqual(['src/billing/invoice.ts']);
  });

  it('names the directory it never read when the platform named something deeper', async () => {
    // The answer of a listing holds the direct contents of the directory
    // that was read. A path that is deeper than a direct child means that a
    // directory in between was never read: the tree is a part of the tree,
    // and that directory is named — a run that read the tree in part said
    // nothing at all when it named no directory.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src/index.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    // The directory the walk never reached is named.
    expect(answer.value.unreadDirectories).toEqual(['src']);
    expect(answer.value.paths).toEqual(['src/index.ts']);
  });

  it('names the entry of a listing that carries no path by what it carries', async () => {
    // An entry the reader cannot name is the one thing of a listing that
    // cannot be named by a path: it is named by what it carries. A run that
    // read the tree in part and named nothing at all said nothing about the
    // tree it did not read.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'README.md', type: 'commit_file' },
          { type: 'commit_file', commit: { hash: 'abc123' } },
        ],
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toHaveLength(1);
    expect(answer.value.unreadDirectories[0]).toContain('carries no path');
    expect(answer.value.unreadDirectories[0]).toContain('type, commit');
    // The entries that could be read are still read.
    expect(answer.value.paths).toEqual(['README.md']);
  });

  it('names every entry of a listing that carries no path by where it stands', async () => {
    // Two entries the reader cannot name are two entries: each one is named
    // by where it stands in the listing, and the two names are two names.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { type: 'commit_file', commit: { hash: 'abc123' } },
          { path: 'README.md', type: 'commit_file' },
          { type: 'commit_file', commit: { hash: 'def456' } },
        ],
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toHaveLength(2);
    expect(answer.value.unreadDirectories[0]).toContain('the entry 1 of the listing');
    expect(answer.value.unreadDirectories[1]).toContain('the entry 3 of the listing');
    expect(answer.value.paths).toEqual(['README.md']);
  });

  it('names the directory of a listing whose name is empty', async () => {
    // A directory whose name is empty is a directory whose name cannot go
    // into a path, and an empty name says nothing: the directory is named by
    // what it is.
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: '', type: 'commit_directory' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toHaveLength(1);
    expect(answer.value.unreadDirectories[0]).toContain('whose name is empty');
  });

  it('keeps a file whose name cannot go into a path', async () => {
    // A file is only named: it is never written into the path of a call, so
    // its name is not checked. A file may be called `C#.md` or
    // `release..notes.md`, and a listing that drops it is a part of the tree
    // for a name that is a name.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'C#.md', type: 'commit_file' },
          { path: 'release..notes.md', type: 'commit_file' },
          { path: 'README.md', type: 'commit_file' },
        ],
      }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.unreadDirectories).toEqual([]);
    expect(answer.value.paths).toEqual(['C#.md', 'release..notes.md', 'README.md']);
  });

  it('keeps a file of a nested listing whose name cannot go into a path', async () => {
    // The file of `src` is named `src/C#.md`, and the listing holds it as
    // the platform spelled it.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'C#.md', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.unreadDirectories).toEqual([]);
    expect(answer.value.paths).toEqual(['src/C#.md']);
  });

  it('says the listing is a part of the tree when a name is a path from the root', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src/index.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toEqual(['src/index.ts']);
  });

  it('walks into a directory the platform named as a path from the root', async () => {
    // The platform spelled the directory as a path from the root: the walk
    // goes on with it, so that the subtree under it is not lost, and the
    // listing stays a part of the tree.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src/api', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'client.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['src/api/client.ts']);
    expect(answer.value.complete).toBe(false);
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/src/api/?pagelen=100',
    );
  });

  it('names a path that names a directory outside the one that was read', async () => {
    // The platform spelled a path that is not in the directory that was
    // read: it is not a child of it, it is not walked, and it is named.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'src', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'other/api', type: 'commit_directory' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toEqual(['other/api']);
  });

  it('leaves out an entry whose type it cannot read', async () => {
    // The entry does not say whether it is a file or a directory: it is left
    // out, it is named, and the listing is a part of the tree.
    queue('bitbucket', 200, JSON.stringify({ values: [{ path: 'notes.md' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual([]);
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toEqual(['notes.md']);
  });

  it('names an entry whose path it cannot read', async () => {
    // The entry has no path: it is left out and the listing says that it is
    // a part of the tree. It is named as well — by what it carries, because
    // it has no path to be named by.
    queue('bitbucket', 200, JSON.stringify({ values: [{ type: 'commit_file' }] }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual([]);
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toHaveLength(1);
    expect(answer.value.unreadDirectories[0]).toContain('carries no path');
  });

  it('names a directory that was left out once', async () => {
    // The platform named the same entry twice, and neither of them says
    // whether it is a file or a directory: the name is named once, because
    // the same name twice says nothing new.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'notes.md' }, { path: 'notes.md' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadDirectories).toEqual(['notes.md']);
  });

  it('walks a directory that is named twice once', async () => {
    // The platform named `src/api` twice: once by its name under `src` and
    // once as a path from the root. The subtree under it is read once, and
    // its files are listed once.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'src', type: 'commit_directory' },
          { path: 'src/api', type: 'commit_directory' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'api', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'client.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['src/api/client.ts']);
    // The root, `src` and `src/api` — and nothing twice.
    expect(fake.calls).toHaveLength(3);
  });

  it('says the listing is a part of the tree when a directory is named twice', async () => {
    // The platform named `src` twice in the same listing. The directory is
    // read once — the two namings may name two different directories, and
    // only one of them was read — so the listing says that it is a part of
    // the tree, and the naming that was not read is named.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'src', type: 'commit_directory' },
          { path: 'src', type: 'commit_directory' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'client.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['src/client.ts']);
    expect(answer.value.complete).toBe(false);
    // The directory the walk never reached is named.
    expect(answer.value.unreadDirectories).toEqual(['src']);
    // The root and `src` — and nothing twice.
    expect(fake.calls).toHaveLength(2);
  });

  it('names the directory the platform named twice, by its path from the root', async () => {
    // The platform named `src/api` twice: once as a path from the root and
    // once by its name under `src`. The directory is read once, and the
    // naming that was not read is named as well.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { path: 'src/api', type: 'commit_directory' },
          { path: 'src', type: 'commit_directory' },
        ],
      }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'client.ts', type: 'commit_file' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'api', type: 'commit_directory' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['src/api/client.ts']);
    expect(answer.value.complete).toBe(false);
    // The naming that was not read is named, once.
    expect(answer.value.unreadDirectories).toEqual(['src/api']);
  });

  it('walks a path from the root that reaches deeper than one level', async () => {
    // The platform spelled the directory as a path of three levels: the walk
    // goes on with it, however deep it is.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'a/b/c', type: 'commit_directory' }] }),
    );
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: 'client.ts', type: 'commit_file' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.paths).toEqual(['a/b/c/client.ts']);
    expect(fake.calls[1]?.url).toBe(
      '/2.0/repositories/repo-uuid-1/src/abc123/a/b/c/?pagelen=100',
    );
  });

  it('names the directories the listing did not read', async () => {
    // Twenty directories are more than one round may read: the level is not
    // read at all, and every one of them is named.
    const directories = Array.from({ length: 20 }, (_, index) => ({
      path: `dir-${index}`,
      type: 'commit_directory',
    }));
    queue('bitbucket', 200, JSON.stringify({ values: directories }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toHaveLength(20);
    expect(answer.value.unreadDirectories[0]).toBe('dir-0');
  });

  it('names the directory whose name could not be written into a path', async () => {
    // A name with a lone surrogate cannot be written into a path: the
    // encoding of it throws, and a throw is not a thing that happens here.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ values: [{ path: '\ud800', type: 'commit_directory' }] }),
    );

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toEqual(['\ud800']);
  });

  it('names the directory the walk never reached', async () => {
    // The walk is bound to ten rounds, so the directory of the tenth level
    // is never read — and it is named.
    fake.handlers.set('bitbucket', (url: string) => {
      const match = /\/src\/abc123\/([^?]*)\?/.exec(url);
      // The path of a directory ends in a slash, and the slash is not a
      // segment of the path.
      const path = (match === null ? '' : decodeURIComponent(match[1] ?? '')).replace(/\/$/, '');
      const depth = path === '' ? 0 : path.split('/').length;
      return {
        status: 200,
        body: JSON.stringify({ values: [{ path: `level-${depth}`, type: 'commit_directory' }] }),
      };
    });

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.unreadDirectories).toEqual([
      'level-0/level-1/level-2/level-3/level-4/level-5/level-6/level-7/level-8/level-9',
    ]);
  });

  it('says the list is a part of one when a page came back full and named no next page', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        page: 1,
        pagelen: 2,
        size: 2,
        values: [
          { status: 'modified', lines_added: 1, lines_removed: 0, new: { path: 'a.ts' } },
          { status: 'modified', lines_added: 1, lines_removed: 0, new: { path: 'b.ts' } },
        ],
      }),
    );

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    // The page was full and the platform named no next page: the list may
    // be a part of one.
    expect(answer.value.complete).toBe(false);
    expect(answer.value.files).toHaveLength(2);
  });

  it('says the list is a part of one when a page came back full and named no length', async () => {
    // The platform names no length of the page: the length that was asked
    // for answers whether the page was full, and a full page that names no
    // next page is a page the platform may have cut short.
    const values = Array.from({ length: 100 }, (_, index) => ({
      status: 'modified',
      lines_added: 1,
      lines_removed: 0,
      new: { path: `a${index}.ts` },
    }));
    queue('bitbucket', 200, JSON.stringify({ page: 1, values }));

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.files).toHaveLength(100);
  });

  it('says a list that came back short and named no length is whole', async () => {
    // A page that holds fewer entries than one page may hold is the last
    // page of a list that was read whole.
    const values = Array.from({ length: 3 }, (_, index) => ({
      status: 'modified',
      lines_added: 1,
      lines_removed: 0,
      new: { path: `a${index}.ts` },
    }));
    queue('bitbucket', 200, JSON.stringify({ page: 1, values }));

    const answer = await readPullRequestDiffstat(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.files).toHaveLength(3);
  });

  it('says the commits are a part of the list when a page named no length', async () => {
    // The commits endpoint shares the reader of the page with the diffstat:
    // a page that holds as many entries as one page may hold is full, and a
    // full page that names no next page is a page the platform may have cut
    // short.
    const values = Array.from({ length: 100 }, (_, index) => ({
      hash: `hash${index}`,
      message: { raw: `fix: the invoice ${index}` },
    }));
    queue('bitbucket', 200, JSON.stringify({ page: 1, values }));

    const answer = await readPullRequestCommits(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.commits).toHaveLength(100);
  });

  it('says the tree is a part of the tree when a page named no length', async () => {
    // The source endpoint shares the reader of the page with the diffstat
    // as well: the length that was asked for answers whether the page was
    // full.
    const values = Array.from({ length: 100 }, (_, index) => ({
      path: `a${index}.ts`,
      type: 'commit_file',
    }));
    queue('bitbucket', 200, JSON.stringify({ page: 1, values }));

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.paths).toHaveLength(100);
  });

  it('refuses a pull request that has no head commit', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        source: { branch: { name: 'feature/PROJ-114' } },
        destination: { branch: { name: 'main' } },
      }),
    );

    const answer = await readPullRequest(repository, 7);

    // The commit is what the checks are made against: a pull request that
    // answers with nothing for it is not read as one with an empty commit.
    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a pull request that has no branch', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        source: { commit: { hash: 'abc123' } },
        destination: { branch: { name: 'main' } },
      }),
    );

    const answer = await readPullRequest(repository, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('names the directory whose pages ran out', async () => {
    for (let page = 0; page < 20; page += 1) {
      queue(
        'bitbucket',
        200,
        JSON.stringify({
          values: [{ path: `a${page}.ts`, type: 'commit_file' }],
          next: `https://api.bitbucket.org/next?page=cursor${page}`,
        }),
      );
    }

    const answer = await listRepositoryPaths(repository, 'abc123');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    // The directory is a part of one, and it is named.
    expect(answer.value.unreadDirectories).toEqual(['.']);
  });

  it('refuses a repository whose uuid is not a text', async () => {
    const answer = await readPullRequest({ uuid: undefined as unknown as string }, 7);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses a commit that is not a text', async () => {
    const answer = await listRepositoryPaths(repository, undefined as unknown as string);

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the repository an event is about', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('addresses the repository of the event by its workspace and its slug', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const ref = repositoryRefOfEvent({
      repository: { uuid: '{repo-uuid-1}', slug: 'pranata-demo' },
      workspace: { uuid: '{workspace-uuid-1}' },
    });
    expect(ref).not.toBeNull();
    if (ref === null) return;

    await readPullRequest(ref, 7);

    // The workspace is a uuid in the event, so the path is the braced
    // workspace and the slug.
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/%7Bworkspace-uuid-1%7D/pranata-demo/pullrequests/7');
  });

  it('keeps the address the repository answered with', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        uuid: '{repo-uuid-1}',
        slug: 'pranata-demo',
        full_name: 'pranata-demo/pranata-demo',
        workspace: { slug: 'pranata-demo', uuid: '{workspace-uuid-1}' },
      }),
    );

    const resolved = await resolveRepository({
      uuid: 'repo-uuid-1',
      workspace: '{workspace-uuid-1}',
      slug: 'pranata-demo',
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.workspace).toBe('pranata-demo');
    expect(resolved.value.slug).toBe('pranata-demo');
    expect(resolved.value.root).toBe('{workspace-uuid-1}/pranata-demo');
  });
});

describe('the spelling of the repository the caller carries', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('carries the spelling as text, so that it survives a round trip', async () => {
    queue('bitbucket', 404, '{"message":"no such repository"}');
    queue('bitbucket', 200, JSON.stringify({ uuid: '{repo-uuid-1}' }));

    const resolved = await resolveRepository(repository);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    // The spelling is text, and text is what a caller may carry.
    expect(typeof resolved.value.root).toBe('string');
    const carried = JSON.parse(JSON.stringify(resolved.value)) as RepositoryRef;

    queue('bitbucket', 200, pullRequestBody());
    const answer = await readPullRequest(carried, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls[2]?.url).toBe('/2.0/repositories/%7Brepo-uuid-1%7D/pullrequests/7');
  });

  it('falls back to the spellings it knows by name when the carried one cannot be written', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest({ uuid: 'repo-uuid-1', root: '../other' }, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
  });

  it('asks for the spelling it carries and for no other', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest({ uuid: 'repo-uuid-1', root: '{repo-uuid-1}' }, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/%7Brepo-uuid-1%7D/pullrequests/7');
  });

  it('falls back to the spellings it knows by name when the carried uuid walks up the path', async () => {
    // `route` refuses a segment that walks up the path by throwing, and a
    // throw is not a thing that happens at a boundary: the uuid inside the
    // braces is checked like any other segment.
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest({ uuid: 'repo-uuid-1', root: '{a..b}' }, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
  });

  it('falls back to the spellings it knows by name when the carried spelling has too many parts', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequest({ uuid: 'repo-uuid-1', root: 'a/b/c' }, 7);

    expect(answer.ok).toBe(true);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
  });

  it('falls back to the spellings it knows by name when the braces are not a pair', async () => {
    // The braces of the uuid are checked like any other segment: a spelling
    // that opens without closing, one that closes without opening and one
    // that holds nothing are three spellings that cannot be written.
    for (const root of ['{}', '{a}b', 'a}']) {
      fake.calls.length = 0;
      fake.queues.clear();
      queue('bitbucket', 200, pullRequestBody());

      const answer = await readPullRequest({ uuid: 'repo-uuid-1', root }, 7);

      expect(answer.ok).toBe(true);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7');
    }
  });
  it('approves a pull request as the person who asked', async () => {
    queue('bitbucket', 200, JSON.stringify({ id: 7 }));

    const answer = await approvePullRequest(repository, 7, 'user');

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7/approve');
    expect(fake.calls[0]?.init?.method).toBe('POST');
    // The approval is the Lead's own act, so it is made as the Lead: the
    // platform holds it against the person, not against the app.
    expect(fake.calls[0]?.as).toBe('user');
  });

  it('says why a pull request could not be approved', async () => {
    queue('bitbucket', 403, JSON.stringify({ error: 'forbidden' }));

    const answer = await approvePullRequest(repository, 7, 'user');

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('forbidden');
  });

  it('posts a comment on a pull request as the person who asked', async () => {
    queue('bitbucket', 201, JSON.stringify({ id: 3 }));

    const answer = await postPullRequestComment(repository, 7, 'Sent back — here is the plan.', 'user');

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.url).toBe('/2.0/repositories/repo-uuid-1/pullrequests/7/comments');
    expect(fake.calls[0]?.init?.method).toBe('POST');
    expect(fake.calls[0]?.init?.body).toBe(
      JSON.stringify({ content: { raw: 'Sent back — here is the plan.' } }),
    );
    expect(fake.calls[0]?.as).toBe('user');
  });

  it('says why a comment could not be posted', async () => {
    queue('bitbucket', 500, JSON.stringify({ error: 'server' }));

    const answer = await postPullRequestComment(repository, 7, 'A comment.', 'user');

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('server');
  });

  it('refuses a write to a pull request that has no number', async () => {
    const answer = await approvePullRequest(repository, 0, 'user');

    expect(answer.ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the people of a pull request', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('reads who wrote the pull request and who approved it', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        description: 'PROJ-114',
        author: { uuid: 'account-1' },
        participants: [
          { approved: false, user: { uuid: 'account-1' } },
          { approved: true, user: { uuid: 'account-2' } },
        ],
      }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.authorId).toBe('account-1');
    expect(answer.value.reviewerId).toBe('account-2');
    expect(answer.value.title).toBe('Export respects the timezone');
    expect(answer.value.description).toBe('PROJ-114');
  });

  it('says that there is no reviewer when nobody approved', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        author: { uuid: 'account-1' },
        participants: [{ approved: false, user: { uuid: 'account-2' } }],
      }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.reviewerId).toBeNull();
  });

  it('does not call the writer the reviewer of the pull request', async () => {
    // The platform lists the writer among the participants that approved,
    // and the reviewer of a pull request is somebody else.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        author: { uuid: 'account-1' },
        participants: [{ approved: true, user: { uuid: 'account-1' } }],
      }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.reviewerId).toBeNull();
  });

  it('says that there is no author when the platform names none', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({ id: 7, title: 'Export respects the timezone' }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.authorId).toBeNull();
    expect(answer.value.reviewerId).toBeNull();
  });

  it('leaves out a participant whose account cannot be read', async () => {
    // A participant that approved and whose account cannot be read leaves
    // the reviewer unknown — the author is not thrown away with it.
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        author: { uuid: 'account-1' },
        participants: [{ approved: true, user: { uuid: 7 } }],
      }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.authorId).toBe('account-1');
    expect(answer.value.reviewerId).toBeNull();
  });

  it('reads the moment the platform last changed the pull request', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        title: 'Export respects the timezone',
        updated_on: '2026-12-01T10:00:00.000000+00:00',
      }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.updatedOn).toBe('2026-12-01T10:00:00.000000+00:00');
  });

  it('says that the moment is unknown when the platform names none', async () => {
    queue('bitbucket', 200, pullRequestBody());

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.updatedOn).toBeNull();
  });

  it('refuses a pull request without a title', async () => {
    queue('bitbucket', 200, JSON.stringify({ id: 7 }));

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(false);
  });

  it('refuses a pull request whose author cannot be read', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({ id: 7, title: 'Export respects the timezone', author: { uuid: 7 } }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(false);
  });

  it('refuses a pull request whose moment of change is not a moment', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({ id: 7, title: 'Export respects the timezone', updated_on: 20261201 }),
    );

    const answer = await readPullRequestOwnership(repository, 7);

    expect(answer.ok).toBe(false);
  });
});

describe('the author of a pull request, as Jira names them', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('reads the account id and the name of the author', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        id: 7,
        author: { uuid: 'account-1', account_id: '5b10a2844c20165700ede21g', display_name: 'Sam Lee' },
      }),
    );

    const answer = await readPullRequestAuthor(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.accountId).toBe('5b10a2844c20165700ede21g');
    expect(answer.value.displayName).toBe('Sam Lee');
  });

  it('says that the author has no Atlassian account when the platform carries none', async () => {
    // The account id is not always there: an author of an account that was
    // never linked to an Atlassian account has none, and the caller is told
    // so rather than given an empty one.
    queue(
      'bitbucket',
      200,
      JSON.stringify({ id: 7, author: { uuid: 'account-1', display_name: 'Sam Lee' } }),
    );

    const answer = await readPullRequestAuthor(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.accountId).toBeNull();
    expect(answer.value.displayName).toBe('Sam Lee');
  });

  it('says that the author could not be read when the platform names none', async () => {
    // Every pull request has an author, so a body without one is not a shape
    // this app reads: the caller is told that the author could not be read,
    // not that the pull request has no author.
    queue('bitbucket', 200, JSON.stringify({ id: 7 }));

    const answer = await readPullRequestAuthor(repository, 7);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
    expect(answer.failure.status).toBe(200);
  });

  it('does not call the platform for a pull request that has no number', async () => {
    const answer = await readPullRequestAuthor(repository, 0);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the rights of the person asking to forget', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('reads whether the person administers the workspace as the person, never as the app', async () => {
    // The app's own read would answer "yes" to everybody and guard nothing.
    // The repository is resolved as the app, to learn the workspace it is
    // in; the one read that decides anything is made as the person.
    queue('bitbucket', 200, repositoryBodyOf('team-a'));
    queue('bitbucket', 200, '{"pagelen": 10, "values": []}');

    const rights = await readForgetRights(repository);

    expect(rights).toEqual({ ok: true, value: { administrator: 'yes' }, status: 200 });
    expect(fake.calls.map((call) => [call.as, call.url])).toEqual([
      ['app', '/2.0/repositories/repo-uuid-1'],
      ['user', '/2.0/workspaces/team-a/permissions/repositories'],
    ]);
  });

  it('takes the 403 of the platform for the answer: the person is not an administrator', async () => {
    queue('bitbucket', 200, repositoryBodyOf('team-a'));
    queue('bitbucket', 403, '{"type":"error","error":{"message":"Access denied."}}');

    const rights = await readForgetRights(repository);

    expect(rights).toEqual({ ok: true, value: { administrator: 'no' }, status: 403 });
  });

  it('says nothing about the person when the platform answers 401', async () => {
    // The 403 alone is the platform refusing a person it knows. A 401 is a
    // call that was not let in, and it says nothing about the person:
    // reported as a refusal, it would tell an administrator that their own
    // account holds no rights.
    queue('bitbucket', 200, repositoryBodyOf('team-a'));
    queue('bitbucket', 401, '{"type":"error","error":{"message":"Authentication required."}}');

    const rights = await readForgetRights(repository);

    expect(rights).toEqual({ ok: false, failure: { code: 'forbidden', status: 401 } });
  });

  it('says nothing about the person when the platform had a bad day', async () => {
    queue('bitbucket', 200, repositoryBodyOf('team-a'));
    queue('bitbucket', 500, 'oops');

    const rights = await readForgetRights(repository);

    expect(rights).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });
});

describe('the tasks of a pull request', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
    fake.handlers.clear();
  });

  it('reads the tasks of the pull request', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [
          { id: 3, state: 'UNRESOLVED', content: { raw: '[Pranata] A blocker.' } },
          { id: 4, state: 'RESOLVED', content: { raw: 'A task of a person.' } },
        ],
        pagelen: 100,
        page: 1,
      }),
    );

    const answer = await readPullRequestTasks(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([
      { id: 3, state: 'UNRESOLVED', body: '[Pranata] A blocker.' },
      { id: 4, state: 'RESOLVED', body: 'A task of a person.' },
    ]);
    expect(fake.calls[0]?.url).toContain('/pullrequests/7/tasks');
  });

  it('leaves out a task it cannot read', async () => {
    queue(
      'bitbucket',
      200,
      JSON.stringify({
        values: [{ id: 3, content: { raw: '[Pranata] A blocker.' } }, { id: 4 }],
        pagelen: 100,
        page: 1,
      }),
    );

    const answer = await readPullRequestTasks(repository, 7);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([{ id: 3, state: 'UNRESOLVED', body: '[Pranata] A blocker.' }]);
  });

  it('creates a task and reads back its id', async () => {
    queue('bitbucket', 201, JSON.stringify({ id: 9, state: 'UNRESOLVED' }));

    const answer = await createPullRequestTask(repository, 7, '[Pranata] A blocker.');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toBe(9);
    expect(fake.calls[0]?.init?.method).toBe('POST');
    expect(fake.calls[0]?.init?.body).toBe(
      JSON.stringify({ content: { raw: '[Pranata] A blocker.' } }),
    );
  });

  it('sets the state of a task', async () => {
    queue('bitbucket', 200, JSON.stringify({ id: 9, state: 'RESOLVED' }));

    const answer = await setPullRequestTaskState(repository, 7, 9, 'RESOLVED');

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.init?.method).toBe('PUT');
    expect(fake.calls[0]?.init?.body).toBe(JSON.stringify({ state: 'RESOLVED' }));
    expect(fake.calls[0]?.url).toContain('/pullrequests/7/tasks/9');
  });

  it('refuses a task that has no id', async () => {
    const answer = await setPullRequestTaskState(repository, 7, 0, 'RESOLVED');

    expect(answer.ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});
