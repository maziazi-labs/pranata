import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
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
  const SRC = path.join(APP, 'src');
  const MANIFEST = readFileSync(path.join(APP, 'manifest.yml'), 'utf8');
  const CLIENT = path.join(SRC, 'data', 'twgClient.ts');

  /**
   * The handler of every function of the app, by function key.
   *
   * @param manifest the manifest of the app
   * @returns the handler of every function it declares
   */
  function handlersByKey(manifest: string): Map<string, string> {
    const handlers = new Map<string, string>();
    for (const match of manifest.matchAll(/^\s*- key: (\S+)\n\s+handler: (\S+)/gm)) {
      handlers.set(match[1] ?? '', match[2] ?? '');
    }
    return handlers;
  }

  /**
   * The function keys the triggers of the app name.
   *
   * The triggers are the entries the platform calls on its own — the pull
   * request events, the bug event and the sweep. A trigger runs with no
   * person behind it, and the graph has no person to run as.
   *
   * @param manifest the manifest of the app
   * @returns the keys of the functions a trigger names
   */
  function triggerFunctionKeys(manifest: string): string[] {
    const lines = manifest.split('\n');
    const keys: string[] = [];
    for (const section of ['trigger', 'scheduledTrigger']) {
      const header = new RegExp(`^\\s*${section}:\\s*$`);
      const start = lines.findIndex((line) => header.test(line));
      if (start === -1) continue;
      const indent = lines[start]?.match(/^\s*/)?.[0].length ?? 0;
      for (const line of lines.slice(start + 1)) {
        const lineIndent = line.match(/^\s*/)?.[0].length ?? 0;
        if (line.trim() !== '' && lineIndent <= indent) break;
        const key = line.match(/^\s*function: (\S+)\s*$/)?.[1];
        if (key !== undefined) keys.push(key);
      }
    }
    return keys;
  }

  /**
   * The file a handler names.
   *
   * @param handler the handler of a function, as `path.export`
   * @returns the file of the handler
   */
  function fileOf(handler: string): string {
    const file = handler.split('.')[0] ?? '';
    return path.join(SRC, `${file}.ts`);
  }

  /**
   * The relative modules a file loads, read by the compiler's own parser.
   *
   * A pattern cannot tell a comment from a string from a real import, and
   * the two mistakes it makes are the two that matter: it hides an import
   * that is really there, and it fails over a sentence that is not.
   *
   * @param file the file to read
   * @returns the names of the modules it loads
   */
  function loadsOf(file: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const names: string[] = [];

    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier;
        if (specifier !== undefined && ts.isStringLiteral(specifier)) names.push(specifier.text);
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = node.arguments[0];
        if (specifier !== undefined && ts.isStringLiteral(specifier)) names.push(specifier.text);
      }
      ts.forEachChild(node, visit);
    };

    visit(source);
    return names;
  }

  /**
   * The file a relative import names.
   *
   * @param from the file that holds the import
   * @param specifier the name the import holds
   * @returns the file, or `null` when the name resolves to no file
   */
  function resolveRelative(from: string, specifier: string): string | null {
    const target = path.resolve(path.dirname(from), specifier);
    const candidates = [
      target,
      `${target}.ts`,
      `${target}.tsx`,
      path.join(target, 'index.ts'),
      path.join(target, 'index.tsx'),
    ];
    if (target.endsWith('.js')) candidates.unshift(`${target.slice(0, -'.js'.length)}.ts`);
    return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
  }

  /**
   * Every file a file reaches through its relative imports.
   *
   * @param file the file to walk from
   * @returns the files it reaches, itself among them
   */
  function reachableFiles(file: string): Set<string> {
    const seen = new Set<string>();
    const visit = (current: string): void => {
      if (seen.has(current)) return;
      seen.add(current);
      for (const specifier of loadsOf(current)) {
        if (!specifier.startsWith('.')) continue;
        const resolved = resolveRelative(current, specifier);
        if (resolved !== null) visit(resolved);
      }
    };
    visit(file);
    return seen;
  }

  it('is never reached from a trigger', () => {
    // The graph runs as the person who is looking, and a trigger has no
    // person: a trigger that reached this client would call a method that
    // does not exist there. The walk starts from the manifest, so a trigger
    // that is added later is covered as well, and it follows the imports,
    // so the client is caught even when a file in between names it.
    const handlers = handlersByKey(MANIFEST);
    const offenders: string[] = [];
    for (const key of triggerFunctionKeys(MANIFEST)) {
      const handler = handlers.get(key);
      if (handler === undefined) throw new Error(`the trigger of ${key} names no function`);
      for (const file of reachableFiles(fileOf(handler))) {
        if (file === CLIENT) offenders.push(`${key} → ${path.relative(APP, file)}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('is reached from the resolver of the panel', () => {
    // The scan is not vacuous: the resolver of the Bug Trace panel does
    // reach the client, through the module that reads the workload.
    const handlers = handlersByKey(MANIFEST);
    const handler = handlers.get('pranata-bug-resolver');
    if (handler === undefined) throw new Error('the resolver of the panel names no function');

    const reached = [...reachableFiles(fileOf(handler))];

    expect(reached).toContain(CLIENT);
  });

  it('sees the client in a file that imports it', () => {
    // The walk reads the imports with the compiler's parser, so it sees the
    // one in a file of its own and it does not see one in a sentence.
    const directory = mkdtempSync(path.join(tmpdir(), 'pranata-twg-'));
    const file = path.join(directory, 'sample.ts');
    writeFileSync(file, "import { readTeamMembers } from './client';\n", 'utf8');
    const client = path.join(directory, 'client.ts');
    writeFileSync(client, 'export const readTeamMembers = 1;\n', 'utf8');

    try {
      expect([...reachableFiles(file)]).toContain(client);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
