import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readAssignedWorkItems, readTeamMembers } from './twgClient';

/**
 * The stand-in for `@forge/api`.
 *
 * The client asks the graph and Jira REST for different things, and each of
 * them is answered from its own queue: the graph answers with a body the
 * test prepared, and Jira REST answers with a body the test prepared. A
 * call that was not queued throws, so a test that did not expect a call
 * fails rather than read an answer nobody arranged.
 *
 * The stand-in for `route` behaves like the real one: a path is written as
 * it is, a query is written as it is encoded, and a parameter that would
 * change the path is refused — by throwing, as the real one does.
 */
const fake = vi.hoisted(() => {
  interface RecordedCall {
    runner: 'user' | 'app';
    kind: 'twg' | 'jira';
    url: string;
    query: string | null;
    variables: unknown;
    operationName: string | null;
  }

  const calls: RecordedCall[] = [];
  const graph: { status: number; body: string }[] = [];
  const jira: { status: number; body: string }[] = [];

  return { calls, graph, jira };
});

vi.mock('@forge/api', () => {
  const buildRoute = (
    template: TemplateStringsArray,
    ...parameters: unknown[]
  ): { value: string } => {
    let mode: 'path' | 'query' = 'path';
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      const fragment = template[index] ?? '';
      if (fragment.includes('?') || fragment.includes('#')) mode = 'query';
      result += fragment;
      if (index >= parameters.length) break;

      const parameter = parameters[index];
      if (parameter instanceof URLSearchParams) {
        result += parameter.toString();
        continue;
      }

      const text = String(parameter);
      if (mode === 'query') {
        result += encodeURIComponent(text);
        continue;
      }
      if (/[/?#\\]/.test(text) || text.includes('..')) {
        throw new Error('Disallowing path manipulation attempt.');
      }
      result += text;
    }
    return { value: result };
  };

  const respond = async (
    runner: 'user' | 'app',
    kind: 'twg' | 'jira',
    url: string,
  ): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> => {
    const queue = kind === 'twg' ? fake.graph : fake.jira;
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(`unexpected ${kind} call: ${url}`);
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => next.body,
    };
  };

  return {
    default: {
      asUser: () => ({
        requestTeamworkGraph: (
          query: string,
          variables: unknown,
          operationName: string | undefined,
        ) => {
          fake.calls.push({
            runner: 'user',
            kind: 'twg',
            url: query,
            query,
            variables,
            operationName: operationName ?? null,
          });
          return respond('user', 'twg', query);
        },
        requestJira: (path: { value: string }) => {
          fake.calls.push({
            runner: 'user',
            kind: 'jira',
            url: path.value,
            query: null,
            variables: null,
            operationName: null,
          });
          return respond('user', 'jira', path.value);
        },
      }),
      asApp: () => ({
        requestJira: (path: { value: string }) => {
          fake.calls.push({
            runner: 'app',
            kind: 'jira',
            url: path.value,
            query: null,
            variables: null,
            operationName: null,
          });
          return respond('app', 'jira', path.value);
        },
      }),
    },
    route: buildRoute,
  };
});

/** The account id of a person, in the shape the platform gives it. */
const ACCOUNT_ID = '602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8';

/** The object id of a team. */
const TEAM_ID = 'team-object-id';

/** The name Jira names the group of the team by. */
const TEAM_NAME = 'Platform Crew';

/** A body the graph answers with. */
function graphBody(value: unknown): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(value) };
}

/** A body Jira REST answers with. */
function jiraBody(value: unknown): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(value) };
}

/** The connection of the graph, holding the given nodes. */
function connection(nodes: unknown[]): unknown {
  return {
    edges: nodes.map((node) => ({ node })),
    pageInfo: { hasNextPage: false, endCursor: null },
  };
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.graph.length = 0;
  fake.jira.length = 0;
});

describe('the work items of a person', () => {
  it('reads them from the graph when the graph answers', async () => {
    fake.graph.push(
      graphBody({
        data: {
          atlassianUserAssignedJiraWorkItems: connection([
            { id: '1', key: 'PROJ-1', summary: 'First', webUrl: 'https://site/PROJ-1' },
            { id: '2', key: 'PROJ-2', summary: 'Second', webUrl: null },
          ]),
        },
      }),
    );

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('teamwork-graph');
    expect(outcome.failure).toBeNull();
    expect(outcome.complete).toBe(true);
    expect(outcome.value).toEqual([
      { key: 'PROJ-1', summary: 'First', webUrl: 'https://site/PROJ-1' },
      { key: 'PROJ-2', summary: 'Second', webUrl: null },
    ]);
  });

  it('asks the graph under an operation name of the app, for the curated field', async () => {
    fake.graph.push(
      graphBody({ data: { atlassianUserAssignedJiraWorkItems: connection([]) } }),
    );

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    const call = fake.calls[0];
    expect(call?.kind).toBe('twg');
    expect(call?.operationName).toBe('pranata_assignedWorkItems');
    expect(call?.query).toContain('query pranata_assignedWorkItems');
    expect(call?.query).toContain('atlassianUserAssignedJiraWorkItems');
  });

  it('passes the account id as a variable, and not as text in the query', async () => {
    fake.graph.push(
      graphBody({ data: { atlassianUserAssignedJiraWorkItems: connection([]) } }),
    );

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    const call = fake.calls[0];
    expect(call?.variables).toEqual({ userId: `ari:cloud:identity::user/${ACCOUNT_ID}` });
    expect(call?.query).not.toContain(ACCOUNT_ID);
  });

  it('falls back to Jira REST when the graph answers 200 with errors', async () => {
    fake.graph.push(
      graphBody({
        errors: [{ message: 'Not authorised to view this user.' }],
        data: null,
      }),
    );
    fake.jira.push(
      jiraBody({
        issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }],
      }),
    );

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value).toEqual([{ key: 'PROJ-9', summary: 'From Jira', webUrl: null }]);
    expect(outcome.degradations[0]?.reason).toContain('Not authorised to view this user.');
  });

  it('falls back to Jira REST when the graph denies the read with 403', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push(jiraBody({ issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }] }));

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value?.[0]?.key).toBe('PROJ-9');
  });

  it('falls back to Jira REST when the graph answers with a body that does not parse', async () => {
    fake.graph.push({ status: 200, body: 'not json at all' });
    fake.jira.push(jiraBody({ issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }] }));

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value?.[0]?.key).toBe('PROJ-9');
  });

  it('runs the fallback as the app when the caller says so', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push(jiraBody({ issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }] }));

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    const jira = fake.calls.filter((call) => call.kind === 'jira');
    expect(jira).toHaveLength(1);
    expect(jira[0]?.runner).toBe('app');
  });

  it('runs the fallback as the user when the caller says so', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push(jiraBody({ issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }] }));

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'user' });

    const jira = fake.calls.filter((call) => call.kind === 'jira');
    expect(jira).toHaveLength(1);
    expect(jira[0]?.runner).toBe('user');
  });

  it('reads the fallback by the assignee, and asks for the key and the summary', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push(jiraBody({ issues: [] }));

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    const jira = fake.calls.find((call) => call.kind === 'jira');
    expect(jira?.url).toContain('/rest/api/3/search/jql?');
    expect(jira?.url).toContain('jql=assignee%3D%22');
    expect(jira?.url).toContain('fields=key%2Csummary');
    expect(jira?.url).toContain('maxResults=25');
  });

  it('fails, and says why, when the graph and the fallback both fail', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 500, body: '' });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(false);
    expect(outcome.value).toBeNull();
    expect(outcome.source).toBeNull();
    expect(outcome.failure?.code).toBe('server');
    expect(outcome.failure?.status).toBe(500);
    expect(outcome.failure?.reason).toContain('The Teamwork Graph answered 403.');
  });

  it('fails as unreadable when neither the graph nor the fallback answers', async () => {
    fake.graph.push({ status: 200, body: 'not json' });
    fake.jira.push({ status: 200, body: 'not json either' });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(false);
    expect(outcome.failure?.code).toBe('unreadable');
    expect(outcome.value).toBeNull();
  });

  it('reads an empty connection as an empty list, and not as a failure', async () => {
    fake.graph.push(
      graphBody({ data: { atlassianUserAssignedJiraWorkItems: connection([]) } }),
    );

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.value).toEqual([]);
    expect(outcome.failure).toBeNull();
    expect(outcome.complete).toBe(true);
  });

  it('drops a node it cannot read, and says that the list is a part of one', async () => {
    fake.graph.push(
      graphBody({
        data: {
          atlassianUserAssignedJiraWorkItems: connection([
            { id: '1', key: 'PROJ-1', summary: 'First' },
            { id: '2', summary: 'No key here' },
            { id: '3', key: 'PROJ-3', summary: 'Third' },
          ]),
        },
      }),
    );

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.value?.map((item) => item.key)).toEqual(['PROJ-1', 'PROJ-3']);
    expect(outcome.complete).toBe(false);
    expect(outcome.degradations[0]?.reason).toContain('1 of the entries');
  });

  it('says that the list is a part of one when the graph holds more', async () => {
    fake.graph.push({
      status: 200,
      body: JSON.stringify({
        data: {
          atlassianUserAssignedJiraWorkItems: {
            edges: [{ node: { id: '1', key: 'PROJ-1', summary: 'First' } }],
            pageInfo: { hasNextPage: true, endCursor: 'cursor' },
          },
        },
      }),
    });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.complete).toBe(false);
    expect(outcome.degradations[0]?.reason).toContain('more entries');
  });

  it('refuses an account id that does not fit, without asking anything', async () => {
    const outcome = await readAssignedWorkItems({
      accountId: 'not-an-account-id',
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.value).toBeNull();
    expect(outcome.source).toBeNull();
    expect(outcome.failure?.code).toBe('refused');
    expect(fake.calls).toHaveLength(0);
  });

  it('asks for no more than the bound of a curated field', async () => {
    fake.graph.push(
      graphBody({ data: { atlassianUserAssignedJiraWorkItems: connection([]) } }),
    );

    await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app', first: 500 });

    expect(fake.calls[0]?.query).toContain('first: 25');
  });
});

describe('the members of a team', () => {
  it('reads them from the graph when the graph answers', async () => {
    fake.graph.push(
      graphBody({
        data: {
          atlassianTeamMembers: connection([
            { accountId: ACCOUNT_ID, displayName: 'Ada' },
            { accountId: '702587424:2f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', displayName: 'Grace' },
          ]),
        },
      }),
    );

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('teamwork-graph');
    expect(outcome.value).toEqual([
      { accountId: ACCOUNT_ID, displayName: 'Ada' },
      { accountId: '702587424:2f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', displayName: 'Grace' },
    ]);
  });

  it('asks the graph for the curated field, under the name of the app', async () => {
    fake.graph.push(graphBody({ data: { atlassianTeamMembers: connection([]) } }));

    await readTeamMembers({ teamId: TEAM_ID, teamName: TEAM_NAME, fallbackRunner: 'app' });

    const call = fake.calls[0];
    expect(call?.operationName).toBe('pranata_teamMembers');
    expect(call?.query).toContain('query pranata_teamMembers');
    expect(call?.query).toContain('atlassianTeamMembers');
    expect(call?.variables).toEqual({ teamAri: `ari:cloud:identity::team/${TEAM_ID}` });
  });

  it('falls back to Jira REST when the graph denies the read', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push(
      jiraBody({ members: [{ accountId: ACCOUNT_ID, displayName: 'Ada' }], total: 1 }),
    );

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value).toEqual([{ accountId: ACCOUNT_ID, displayName: 'Ada' }]);
    const jira = fake.calls.find((call) => call.kind === 'jira');
    expect(jira?.url).toContain('/rest/api/3/group?');
    expect(jira?.url).toContain('groupname=Platform+Crew');
    expect(jira?.url).toContain('expand=members');
  });

  it('fails, and says why, when the graph and the fallback both fail', async () => {
    fake.graph.push({ status: 401, body: '' });
    fake.jira.push({ status: 404, body: '' });

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.value).toBeNull();
    expect(outcome.source).toBeNull();
    expect(outcome.failure?.code).toBe('not_found');
    expect(outcome.failure?.reason).toContain('The Teamwork Graph answered 401.');
  });

  it('refuses a team id that does not fit, without asking anything', async () => {
    const outcome = await readTeamMembers({
      teamId: 'a team id with spaces',
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.failure?.code).toBe('refused');
    expect(fake.calls).toHaveLength(0);
  });

  it('reads an empty connection as an empty list, and not as a failure', async () => {
    fake.graph.push(graphBody({ data: { atlassianTeamMembers: connection([]) } }));

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.value).toEqual([]);
    expect(outcome.failure).toBeNull();
  });
});

describe('the bound of the client', () => {
  const APP = fileURLToPath(new URL('../../', import.meta.url));
  const MODULES = path.join(APP, 'src', 'modules');

  /** Every file of the modules of the app, read as text. */
  function sourcesOf(directory: string): { file: string; source: string }[] {
    const files: { file: string; source: string }[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(...sourcesOf(full));
        continue;
      }
      if (!entry.name.endsWith('.ts')) continue;
      files.push({ file: full, source: readFileSync(full, 'utf8') });
    }
    return files;
  }

  /**
   * Whether a source imports this client.
   *
   * The rule is about the modules of the app, and the modules are the files
   * under `src/modules` — so the rule is asked of a source, not of a path.
   * That keeps the check honest about what it looks at.
   */
  function importsTheClient(source: string): boolean {
    return /from\s+['"][^'"]*twgClient(\.js)?['"]/.test(source);
  }

  it('is never imported by a module of the app', () => {
    // The graph runs as the person who is looking, and a trigger has no
    // person: a module that imported this client would call a method that
    // does not exist there. The check reads the sources of every module, so
    // a module added later is covered as well.
    const offenders = sourcesOf(MODULES)
      .filter((file) => importsTheClient(file.source))
      .map((file) => path.relative(APP, file.file));

    expect(offenders).toEqual([]);
  });

  it('looks at the modules of the app, and at the trigger handlers among them', () => {
    const files = sourcesOf(MODULES).map((file) => path.relative(APP, file.file));

    // The scan is not vacuous: it reads the modules of the app, and the
    // trigger handlers are among them. A trigger handler that is added
    // later is covered by the same scan, without this list having to
    // name it.
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain(path.join('src', 'modules', 'check', 'onPullRequest.ts'));
    expect(files).toContain(path.join('src', 'modules', 'trace', 'onMergedFanout.ts'));
  });

  it('would catch a module that imported it', () => {
    expect(importsTheClient("import { readTeamMembers } from '../../data/twgClient';")).toBe(
      true,
    );
    expect(importsTheClient("import { readTeamMembers } from '../../data/otherClient';")).toBe(
      false,
    );
  });
});
