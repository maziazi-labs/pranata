import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readAssignedWorkItems, readTeamMembers } from './twgClient';

/**
 * The degradation of a denied Teamwork Graph.
 *
 * The graph is a permission the app may not have: an Org Admin has to
 * approve the granular scopes, and a site that did not is a site where the
 * graph answers 403. The client then reads the same thing from Jira REST —
 * and the answer says where it came from, so that a caller may say that the
 * graph was not available rather than that the person has no work.
 *
 * This file is about the **shape of that answer**: the degradation it
 * carries is in the vocabulary of the product, a list that is a part of one
 * says so, and a failure of both sides is a failure and never an empty
 * list.
 */

/**
 * The stand-in for `@forge/api`.
 *
 * The graph and Jira REST are answered from their own queues, so a test can
 * deny one side and let the other answer. A call that was not queued throws,
 * so a test that did not expect a call fails rather than reads an answer
 * nobody arranged.
 */
const fake = vi.hoisted(() => {
  interface RecordedCall {
    runner: 'user' | 'app';
    kind: 'twg' | 'jira';
    url: string;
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
        requestTeamworkGraph: (query: string) => {
          fake.calls.push({ runner: 'user', kind: 'twg', url: query });
          return respond('twg', query);
        },
        requestJira: (path: { value: string }) => {
          fake.calls.push({ runner: 'user', kind: 'jira', url: path.value });
          return respond('jira', path.value);
        },
      }),
      asApp: () => ({
        requestJira: (path: { value: string }) => {
          fake.calls.push({ runner: 'app', kind: 'jira', url: path.value });
          return respond('jira', path.value);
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

beforeEach(() => {
  fake.calls.length = 0;
  fake.graph.length = 0;
  fake.jira.length = 0;
});

describe('the work items of a person, when the graph is denied', () => {
  it('answers from Jira REST and carries the denial as a degradation', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({
      status: 200,
      body: JSON.stringify({ issues: [{ key: 'PROJ-9', fields: { summary: 'From Jira' } }] }),
    });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    // The answer stands, and it says where it came from.
    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value?.[0]?.key).toBe('PROJ-9');
    expect(outcome.failure).toBeNull();

    // The degradation is in the vocabulary of the product: `unknown`, and
    // never a silent pass. It names what was denied and where the answer
    // came from.
    expect(outcome.degradations).toHaveLength(1);
    expect(outcome.degradations[0]?.status).toBe('unknown');
    expect(outcome.degradations[0]?.reason).toContain('The Teamwork Graph answered 403.');
    expect(outcome.degradations[0]?.reason).toContain('Jira REST');
  });

  it('says that the list is a part of one when Jira holds as many entries as the read asked for', async () => {
    // Jira answers with as many entries as the read asked for, so there may
    // be more: a caller that got a part of a list may not say that there is
    // none.
    const issues = Array.from({ length: 25 }, (_unused, index) => ({
      key: `PROJ-${index}`,
      fields: { summary: `Issue ${index}` },
    }));
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 200, body: JSON.stringify({ issues }) });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.complete).toBe(false);
    expect(outcome.value).toHaveLength(25);
  });

  it('fails, and never as an empty list, when Jira is denied as well', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 403, body: '' });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    // "There is none" and "it could not be read" are two different things.
    expect(outcome.ok).toBe(false);
    expect(outcome.value).toBeNull();
    expect(outcome.source).toBeNull();
    expect(outcome.failure?.code).toBe('forbidden');
    expect(outcome.failure?.status).toBe(403);
    // The failure names both sides, so a reader knows that neither answered.
    expect(outcome.failure?.reason).toContain('The Teamwork Graph answered 403.');
    expect(outcome.failure?.reason).toContain('Jira REST answered 403.');
  });

  it('answers with an empty list when Jira says there is none', async () => {
    // An empty list is an answer: the person has nothing assigned. The
    // denial of the graph is still said out loud.
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 200, body: JSON.stringify({ issues: [] }) });

    const outcome = await readAssignedWorkItems({ accountId: ACCOUNT_ID, fallbackRunner: 'app' });

    expect(outcome.ok).toBe(true);
    expect(outcome.value).toEqual([]);
    expect(outcome.failure).toBeNull();
    expect(outcome.degradations[0]?.status).toBe('unknown');
  });
});

describe('the members of a team, when the graph is denied', () => {
  it('answers from Jira REST and carries the denial as a degradation', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({
      status: 200,
      body: JSON.stringify({
        members: [{ accountId: ACCOUNT_ID, displayName: 'Ada' }],
        total: 1,
      }),
    });

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.source).toBe('jira-rest');
    expect(outcome.value).toEqual([{ accountId: ACCOUNT_ID, displayName: 'Ada' }]);
    expect(outcome.degradations[0]?.status).toBe('unknown');
    expect(outcome.degradations[0]?.reason).toContain('The Teamwork Graph answered 403.');
    expect(outcome.degradations[0]?.reason).toContain('Jira REST');
  });

  it('says that the list is a part of one when the group holds more members than were read', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({
      status: 200,
      body: JSON.stringify({
        members: [{ accountId: ACCOUNT_ID, displayName: 'Ada' }],
        total: 4,
      }),
    });

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.complete).toBe(false);
  });

  it('fails, and never as an empty list, when Jira is denied as well', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 403, body: '' });

    const outcome = await readTeamMembers({
      teamId: TEAM_ID,
      teamName: TEAM_NAME,
      fallbackRunner: 'app',
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.value).toBeNull();
    expect(outcome.source).toBeNull();
    expect(outcome.failure?.code).toBe('forbidden');
    expect(outcome.failure?.reason).toContain('Jira REST answered 403.');
  });

  it('asks the graph as the user, and the fallback as the caller says', async () => {
    fake.graph.push({ status: 403, body: '' });
    fake.jira.push({ status: 200, body: JSON.stringify({ members: [], total: 0 }) });

    await readTeamMembers({ teamId: TEAM_ID, teamName: TEAM_NAME, fallbackRunner: 'user' });

    const graph = fake.calls.find((call) => call.kind === 'twg');
    const jira = fake.calls.find((call) => call.kind === 'jira');
    // The graph only exists as the person who is looking.
    expect(graph?.runner).toBe('user');
    expect(jira?.runner).toBe('user');
  });
});
