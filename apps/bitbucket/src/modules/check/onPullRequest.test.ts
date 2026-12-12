import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { onPullRequest } from './onPullRequest';
import type { PullRequestEvent } from './onPullRequest';
import { prClaimKey, prLastLlmRunAtKey } from '../../../../../src/data/kvsStore';
import { unwrapUuid } from '../../../../../src/core/uuid';

/**
 * The payload of the trigger.
 *
 * The payload is **held in a file**, not built here: the file is what a
 * payload copied from the platform's own event log would replace, and the
 * test reads it rather than writes it out.
 *
 * The file holds a hand-written payload in the shape the platform sends. It
 * is not a recording of a live trigger — see the README of the directory.
 */
const PAYLOAD_FILE = fileURLToPath(
  new URL('./__fixtures__/pullrequest-created.json', import.meta.url),
);

/** The payload of the trigger, as the file holds it. */
const PAYLOAD = JSON.parse(readFileSync(PAYLOAD_FILE, 'utf8')) as PullRequestEvent;

/** The uuid of the repository of the payload, as the handler reads it. */
const REPO_UUID = unwrapUuid(PAYLOAD.repository?.uuid ?? '');

/** The number of the pull request of the payload. */
const PR_ID = PAYLOAD.pullrequest?.id ?? 0;

/**
 * The stand-ins of the boundary.
 *
 * The clients have their own tests, and the store and the reasoning layer
 * are used **as they are** — the cache, the claim and the cooldown are the
 * behaviour this test is about, so they are not stood in for.
 */

/** What the clients answer, and what they were asked. */
const clients = vi.hoisted(() => ({
  calls: [] as string[],
  repository: null as unknown,
  pullRequest: null as unknown,
  diffstat: null as unknown,
  diff: null as unknown,
  commits: null as unknown,
  tree: null as unknown,
  issue: null as unknown,
  comments: null as unknown,
  links: null as unknown,
  page: null as unknown,
  bugHistory: [] as unknown[],
}));

/** What the model answers, and what it was asked. */
const model = vi.hoisted(() => ({
  chatCalls: [] as unknown[],
  response: null as unknown,
  error: null as unknown,
  models: [] as unknown[],
}));

/** The store of the app, as the tests see it. */
const store = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  setCalls: [] as { key: string; value: unknown }[],
  /** The key the platform refuses to write, when it refuses one. */
  refuse: null as string | null,
}));

vi.mock('../../api/bitbucket', () => ({
  resolveRepository: async () => {
    clients.calls.push('resolveRepository');
    return clients.repository;
  },
  readPullRequest: async () => {
    clients.calls.push('readPullRequest');
    return clients.pullRequest;
  },
  readPullRequestDiffstat: async () => {
    clients.calls.push('readPullRequestDiffstat');
    return clients.diffstat;
  },
  readPullRequestDiff: async () => {
    clients.calls.push('readPullRequestDiff');
    return clients.diff;
  },
  readPullRequestCommits: async () => {
    clients.calls.push('readPullRequestCommits');
    return clients.commits;
  },
  listRepositoryPaths: async () => {
    clients.calls.push('listRepositoryPaths');
    return clients.tree;
  },
}));

vi.mock('../../api/jira', async () => {
  const actual = await vi.importActual('../../api/jira');
  return {
    ...(actual as object),
    readJiraIssue: async () => {
      clients.calls.push('readJiraIssue');
      return clients.issue;
    },
    readJiraComments: async () => {
      clients.calls.push('readJiraComments');
      return clients.comments;
    },
    readJiraRemoteLinks: async () => {
      clients.calls.push('readJiraRemoteLinks');
      return clients.links;
    },
  };
});

vi.mock('../../api/confluence', () => ({
  readConfluencePage: async () => {
    clients.calls.push('readConfluencePage');
    return clients.page;
  },
}));

vi.mock('../../../../../src/data/ownershipRepo', () => ({
  readBugHistory: async () => {
    clients.calls.push('readBugHistory');
    return clients.bugHistory;
  },
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get(key: string) {
      return store.entries.get(key);
    },
    async set(key: string, value: unknown) {
      if (store.refuse === key) {
        throw new Error('the platform refused the write');
      }
      store.entries.set(key, value);
      store.setCalls.push({ key, value });
    },
    async delete(key: string) {
      store.entries.delete(key);
    },
  },
}));

vi.mock('@forge/llm', () => ({
  chat: async (prompt: unknown) => {
    model.chatCalls.push(prompt);
    if (model.error !== null) throw model.error;
    return model.response;
  },
  list: async () => ({ models: model.models }),
}));

/** The diff the platform answers with. */
const DIFF = [
  'diff --git a/src/export/report.ts b/src/export/report.ts',
  'index 1111111..2222222 100644',
  '--- a/src/export/report.ts',
  '+++ b/src/export/report.ts',
  '@@ -1,3 +1,4 @@',
  ' export function report() {',
  '+  const timezone = "UTC";',
  '   return timezone;',
  ' }',
  'diff --git a/src/export/report.test.ts b/src/export/report.test.ts',
  'index 3333333..4444444 100644',
  '--- a/src/export/report.test.ts',
  '+++ b/src/export/report.test.ts',
  '@@ -1,2 +1,4 @@',
  ' import { report } from "./report";',
  '+it("writes the timezone", () => {',
  '+  expect(report()).toContain("UTC");',
  '+});',
  '',
].join('\n');

/** The answer the model gives. */
const CHAT_RESPONSE = {
  choices: [
    {
      finish_reason: 'tool_calls',
      index: 0,
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            index: 0,
            function: {
              name: 'submit_pr_audit',
              arguments: {
                coveredCriteria: [
                  {
                    criterion: 'The export writes one file per invoice.',
                    evidence: 'report.ts writes one file per invoice.',
                    files: ['src/export/report.ts'],
                  },
                ],
                uncoveredCriteria: [
                  {
                    criterion: "The export respects the user's timezone.",
                    reason: "No timezone is read anywhere in the diff.",
                  },
                ],
                mixedIntent: {
                  mixed: false,
                  reason: 'The diff only changes how the report is written.',
                  files: [],
                },
                contradictions: [],
                summary: 'The export writes one file per invoice.',
              },
            },
          },
        ],
      },
    },
  ],
};

/** The models the platform offers. */
const CATALOGUE = [
  {
    model: 'claude-haiku-4-5-20251001',
    status: 'active',
    class: 'haiku',
    pricing: { inputCreditsPerMillionTokens: 10, outputCreditsPerMillionTokens: 5 },
  },
];

/**
 * The event the platform delivers when a pull request is opened.
 *
 * The base of the event is the payload of the file; the overrides are the
 * few shapes a test needs to ask about.
 */
function event(overrides: Partial<PullRequestEvent> = {}): PullRequestEvent {
  return { ...PAYLOAD, ...overrides };
}

/** The state the check wrote, when it wrote one. */
function writtenState(): { status: string; failures: string[] } | null {
  const entry = [...store.entries.entries()].find(([key]) => key.endsWith(':state'));
  if (entry === undefined) return null;
  const value = entry[1] as { status: string; failures: string[] };
  return value;
}

/** The lines the runs left in the log of the app. */
const said: string[] = [];

beforeEach(() => {
  // Every run of the pipeline leaves one line in the log. The lines are kept
  // here, so that the tests can read them and the output of the suite stays
  // quiet.
  said.length = 0;
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    said.push(args.map((arg) => String(arg)).join(' '));
  });

  clients.calls.length = 0;
  // The uuid the platform answers with is the uuid of the payload, read out
  // of the file: the store is keyed by it, so a payload that carries another
  // uuid has to be answered with that uuid.
  clients.repository = {
    ok: true,
    value: { uuid: REPO_UUID, root: `/2.0/repositories/${REPO_UUID}` },
    status: 200,
  };
  clients.pullRequest = {
    ok: true,
    value: {
      id: 2,
      title: 'PROJ-114 export the invoice timezone',
      description: 'The export must respect the timezone of the user.',
      sourceBranch: 'feature/PROJ-114-export',
      destinationBranch: 'main',
      headCommit: 'abc1234',
    },
    status: 200,
  };
  clients.diffstat = {
    ok: true,
    value: {
      files: [
        { path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
        { path: 'src/export/report.test.ts', status: 'modified', linesAdded: 3, linesRemoved: 0 },
      ],
      complete: true,
    },
    status: 200,
  };
  clients.diff = { ok: true, value: DIFF, status: 200 };
  clients.commits = {
    ok: true,
    value: { commits: [{ hash: 'abc1234', title: 'fix: write the timezone of the user' }], complete: true },
    status: 200,
  };
  clients.tree = {
    ok: true,
    value: {
      paths: ['src/export/report.ts', 'src/export/report.test.ts'],
      complete: true,
      unreadDirectories: [],
    },
    status: 200,
  };
  clients.issue = {
    ok: true,
    value: {
      issue: {
        key: 'PROJ-114',
        fields: {
          summary: 'Export the invoice',
          description: 'The export writes one file per invoice.',
          acceptanceCriteria: ['The export writes one file per invoice.'],
        },
      },
      refusedCriteriaFields: [],
      unreadableCriteriaFields: [],
      unreadableFields: [],
      siteHost: 'pranata.atlassian.net',
    },
    status: 200,
  };
  clients.comments = { ok: true, value: { comments: [], complete: true }, status: 200 };
  clients.links = { ok: true, value: { links: [], complete: true }, status: 200 };
  clients.page = { ok: false, failure: { code: 'not_found', status: 404 } };
  clients.bugHistory = [];

  model.chatCalls.length = 0;
  model.response = CHAT_RESPONSE;
  model.error = null;
  model.models = CATALOGUE;

  store.entries.clear();
  store.setCalls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the payload of the trigger', () => {
  it('carries the event the trigger is subscribed to', () => {
    expect(PAYLOAD.eventType).toBe('avi:bitbucket:created:pullrequest');
  });

  it('carries nothing the handler does not read', () => {
    expect(Object.keys(PAYLOAD).sort()).toEqual([
      'context',
      'eventType',
      'pullrequest',
      'repository',
      'selfGenerated',
      'workspace',
    ]);
  });

  it('carries the repository the handler reads', () => {
    // The uuid of the platform is spelled with braces, and the handler
    // unwraps it once, at the boundary.
    expect(PAYLOAD.repository?.uuid).toMatch(/^\{.+\}$/);
    expect(typeof PAYLOAD.repository?.slug).toBe('string');
    expect(typeof PAYLOAD.workspace?.uuid).toBe('string');
    expect(typeof PAYLOAD.context?.cloudId).toBe('string');
  });

  it('carries the number of the pull request the handler reads', () => {
    expect(Number.isSafeInteger(PAYLOAD.pullrequest?.id)).toBe(true);
    expect(PAYLOAD.pullrequest?.id).toBeGreaterThan(0);
  });

  it('is not an event the app caused itself', () => {
    expect(PAYLOAD.selfGenerated).not.toBe(true);
  });

  it('is a payload the handler acts on', async () => {
    await onPullRequest(PAYLOAD);

    expect(clients.calls).toContain('readPullRequest');
  });
});

describe('the trigger of the check', () => {
  it('does nothing when the app caused the event itself', async () => {
    await onPullRequest(event({ selfGenerated: true }));

    expect(clients.calls).toEqual([]);
    expect(store.setCalls).toEqual([]);
  });

  it('runs the check and clears the pull request when everything answers', async () => {
    await onPullRequest(event());

    expect(clients.calls).toContain('readPullRequest');
    expect(clients.calls).toContain('readJiraIssue');

    const state = writtenState();
    expect(state?.status).toBe('READY_FOR_LEAD');
    expect(model.chatCalls).toHaveLength(1);
  });

  it('spends nothing the second time the same change is checked', async () => {
    await onPullRequest(event());
    expect(model.chatCalls).toHaveLength(1);

    clients.calls.length = 0;
    await onPullRequest(event({ eventType: 'avi:bitbucket:updated:pullrequest' }));

    // The answer of the first run is still in the cache, so the second run
    // asks the model nothing — and the state it would write is the state it
    // already holds, so nothing is written either.
    expect(model.chatCalls).toHaveLength(1);
    expect(writtenState()?.status).toBe('READY_FOR_LEAD');
    expect(store.setCalls.filter((call) => call.key.endsWith(':state'))).toHaveLength(1);
  });

  it('holds the model back when a burst of pushes arrives', async () => {
    await onPullRequest(event());
    expect(model.chatCalls).toHaveLength(1);

    // A second push, a moment later, with a change the cache has never
    // seen: the claim of the first run is still warm, so the model is not
    // asked again.
    clients.diff = {
      ok: true,
      value: `${DIFF}diff --git a/src/export/other.ts b/src/export/other.ts\n+const other = 1;\n`,
      status: 200,
    };
    await onPullRequest(event({ eventType: 'avi:bitbucket:updated:pullrequest' }));

    expect(model.chatCalls).toHaveLength(1);
  });

  it('returns quietly when the event is not a pull request event', async () => {
    await onPullRequest(event({ eventType: 'avi:bitbucket:created:repository' }));

    expect(clients.calls).toEqual([]);
    expect(store.setCalls).toEqual([]);
  });

  it('says out loud what the check could not tell', async () => {
    // The run leaves one line, and the line carries the reason a check could
    // not give: before the panel of the pull request exists, the log is the
    // only place where a check that could not tell is visible.
    clients.comments = { ok: false, failure: { code: 'forbidden', status: 403 } };
    await onPullRequest(event());

    expect(said.some((line) => line.includes('the comments of the ticket could not be read'))).toBe(
      true,
    );
  });

  it('returns quietly when the pull request has no number', async () => {
    await onPullRequest(event({ pullrequest: {} }));

    expect(clients.calls).toEqual([]);
    expect(store.setCalls).toEqual([]);
  });

  it('returns quietly when the number of the pull request is not a number of a pull request', async () => {
    // Zero, a negative number, a number that does not fit in a JavaScript
    // number and a number that is not whole are none of them a pull request
    // this app can read.
    for (const id of [0, -1, 2 ** 53, 1.5]) {
      await onPullRequest(event({ pullrequest: { id } }));

      expect(clients.calls).toEqual([]);
      expect(store.setCalls).toEqual([]);
    }
  });

  it('says plainly that the model is not enabled, and writes what it could check', async () => {
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: 'the llm module is not enabled on this site',
    };

    await onPullRequest(event());

    // The model is not enabled, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check, and
    // the hold of an earlier run does not outlive the failure that caused it.
    const state = writtenState();
    expect(state?.status).toBe('CHECKED_WITH_GAPS');
  });

  it('does not throw when the store refuses a write, and says so', async () => {
    // The claim is taken and the record of it cannot be written: the run
    // never learns that it holds a claim, so the store that took it releases
    // it again — or the pull request would stay locked out of the model
    // until the claim goes cold.
    store.refuse = prLastLlmRunAtKey(REPO_UUID, PR_ID);

    await expect(onPullRequest(event())).resolves.toBeUndefined();

    expect(said.some((line) => line.includes('the app could not read what it remembers'))).toBe(
      true,
    );
    expect(store.entries.has(prClaimKey(REPO_UUID, PR_ID))).toBe(false);
    // The run does not know what the store remembers, and it does not spend
    // a credit as if it did.
    expect(model.chatCalls).toHaveLength(0);
  });
});
