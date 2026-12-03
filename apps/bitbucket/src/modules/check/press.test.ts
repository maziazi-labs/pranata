import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCheck } from './pipeline';
import { mergeCheck } from './mergeCheck';
import { DEFAULT_LLM_COOLDOWN_MS, eventScope, pressScope, readPrState } from '../../../../../src/data/kvsStore';
import { REASON_CUT_OFF } from '../../../../../src/llm/reasons';
import { REASON_MODEL_HELD } from './reasons';

/**
 * The press of the panel, through the pipeline.
 *
 * The store and the reasoning layer are used **as they are** — the claim,
 * the cooldown and the cache of the audit are the behaviour this test is
 * about, so they are not stood in for. The clients of the platform are stood
 * in for, and so is the model: what it is asked is what this test reads.
 */

/** What the clients answer. */
const clients = vi.hoisted(() => ({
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
}));

vi.mock('../../api/bitbucket', () => ({
  // The repository is answered with **the uuid it was given**, the way the
  // real one does — it keeps that uuid and adds the spelling of its path.
  // A stand-in that pinned one uuid would hold nothing: a run that wrote
  // the state under another uuid would still be answered with the one the
  // stand-in carries, and the test would stay green.
  resolveRepository: async (repository: { uuid: string }) => ({
    ok: true,
    value: { uuid: repository.uuid, root: `/2.0/repositories/${repository.uuid}` },
    status: 200,
  }),
  readPullRequest: async () => clients.pullRequest,
  readPullRequestDiffstat: async () => clients.diffstat,
  readPullRequestDiff: async () => clients.diff,
  readPullRequestCommits: async () => clients.commits,
  listRepositoryPaths: async () => clients.tree,
}));

vi.mock('../../api/jira', async () => {
  const actual = await vi.importActual('../../api/jira');
  return {
    ...(actual as object),
    readJiraIssue: async () => clients.issue,
    readJiraComments: async () => clients.comments,
    readJiraRemoteLinks: async () => clients.links,
  };
});

vi.mock('../../api/confluence', () => ({
  readConfluencePage: async () => clients.page,
}));

vi.mock('../../../../../src/data/ownershipRepo', () => ({
  readBugHistory: async () => clients.bugHistory,
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get(key: string) {
      return store.entries.get(key);
    },
    async set(key: string, value: unknown, options?: { keyPolicy?: string }) {
      // The platform fails a write that says "fail if the key is there" when
      // the key is there, and the claim of a run is taken that way.
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.entries.has(key)) {
        throw new Error('the key is already there');
      }
      store.entries.set(key, value);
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
                    reason: 'No timezone is read anywhere in the diff.',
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

/** The answer that was cut off in the middle. */
const CUT_OFF_RESPONSE = {
  choices: [
    {
      finish_reason: 'max_tokens',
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
              arguments: '{"coveredCriteria": [{"criterion": "The export writes one file',
            },
          },
        ],
      },
    },
  ],
};

/**
 * The moment every press of this test judges from.
 *
 * It is a clock of its own, and not the wall clock: the cache keeps the
 * moment a value was written, and a run that judges from another moment
 * would read its own answer as too old. The clock here is far ahead of the
 * wall clock on purpose — a value written with the wall clock would look
 * years old to a run that judges from here.
 */
const NOW = 4_000_000_000_000;

/** The event the platform delivers when a pull request is opened. */
const EVENT = {
  eventType: 'avi:bitbucket:created:pullrequest',
  repository: { uuid: '{repo-uuid}' },
  pullrequest: { id: 2 },
};

/** Press the button of the panel. */
async function pressTheCheck() {
  return runCheck({
    repository: { uuid: 'repo-uuid' },
    pr: { repoUuid: 'repo-uuid', prId: 2 },
    scope: pressScope({ payload: { panelAction: 'runCheck' } }),
    bypassCooldown: true,
    now: NOW,
  });
}

/** The state the check wrote, when it wrote one. */
function writtenState(): { status: string; failures: string[] } | null {
  const entry = [...store.entries.entries()].find(([key]) => key.endsWith(':state'));
  if (entry === undefined) return null;
  return entry[1] as { status: string; failures: string[] };
}

beforeEach(() => {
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
});

describe('the press of the panel', () => {
  it('asks the model for an answer that is not there', async () => {
    const result = await pressTheCheck();

    expect(result.status).toBe('READY_FOR_LEAD');
    expect(model.chatCalls).toHaveLength(1);
    expect(writtenState()?.status).toBe('READY_FOR_LEAD');
  });

  it('asks the model nothing when the answer is already in the cache', async () => {
    // The answer of the first press is in the cache of the audit, and the
    // second press is the same diff: the model is not asked again, and the
    // press answers from what the first press found.
    await pressTheCheck();
    expect(model.chatCalls).toHaveLength(1);

    const second = await pressTheCheck();

    expect(model.chatCalls).toHaveLength(1);
    expect(second.status).toBe('READY_FOR_LEAD');
    expect(writtenState()?.status).toBe('READY_FOR_LEAD');
  });

  it('asks the model again when the change is different', async () => {
    // The cache is keyed by the change and not by the run: a change that the
    // cache has never seen is asked for again, however soon the press was.
    await pressTheCheck();
    expect(model.chatCalls).toHaveLength(1);

    clients.diff = {
      ok: true,
      value: DIFF.replace('+  const timezone = "UTC";', '+  const timezone = "Europe/Paris";'),
      status: 200,
    };
    await pressTheCheck();

    expect(model.chatCalls).toHaveLength(2);
  });

  it('writes a state the merge gate holds the merge for', async () => {
    // The press changes a source file and no test: the deterministic check
    // fails, the state says so, and the merge gate — which reads the store
    // and nothing else — holds the merge on that state. The state a press
    // writes is the state the gate reads.
    clients.diff = { ok: true, value: DIFF.split('diff --git a/src/export/report.test.ts')[0], status: 200 };
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
      status: 200,
    };

    const pressed = await pressTheCheck();

    expect(pressed.status).toBe('NEEDS_FIX');
    expect(writtenState()?.status).toBe('NEEDS_FIX');

    const gate = await mergeCheck({
      repository: { uuid: '{repo-uuid}' },
      pullrequest: { id: 2 },
    });

    expect(gate.success).toBe(false);
    expect(gate.message).toContain('Blocked by Pranata');
  });

  it('writes the state under the uuid the panel reads', async () => {
    // The panel reads the state under the uuid it knows, and the run writes
    // it under the uuid the repository answers with. `resolveRepository`
    // keeps the uuid it was given, so the two cannot drift apart — and the
    // panel's own read finds the state the run wrote, under that key.
    clients.diff = { ok: true, value: DIFF.split('diff --git a/src/export/report.test.ts')[0], status: 200 };
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
      status: 200,
    };

    await pressTheCheck();

    expect(store.entries.has('pr:repo-uuid:2:state')).toBe(true);
    const read = await readPrState('repo-uuid', 2);
    expect(read.kind).toBe('found');
    expect(read.kind === 'found' && read.state.status).toBe('NEEDS_FIX');
  });

  it('writes the changed paths, so that the Watch module learns them', async () => {
    // The press runs the whole pipeline, and the pipeline writes down what
    // the pull request changed: the Watch module reads that list, and a
    // pull request that was checked by a press is watched like any other.
    await pressTheCheck();

    expect(store.entries.get('pr:repo-uuid:2:files')).toEqual([
      'src/export/report.ts',
      'src/export/report.test.ts',
    ]);
  });

  it('tells the press that the run is held while another run holds the claim', async () => {
    // Another run is asking the model right now: its claim is warm, and the
    // press does not take that claim away. The press is told that the run is
    // held, and the model is not asked — the run that is in flight is the one
    // that will write the answer.
    store.entries.set('pr:repo-uuid:2:claim', {
      id: 'the-run',
      at: NOW,
      diffHash: null,
      contextDigest: null,
    });

    const pressed = await pressTheCheck();

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(pressed.status).toBe('CHECKED_WITH_GAPS');
    expect(pressed.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODEL_HELD,
    );
    expect(model.chatCalls).toHaveLength(0);
  });

  it('marks an answer that was cut off, and the events do not pay for it again', async () => {
    // The answer was cut off: the marker says so under a key of its own, and
    // the events read it — the next run answers "it was cut off" instead of
    // paying for the same cut-off answer twice. A person asking is not held
    // back by the marker, and the press is what marked it.
    model.response = CUT_OFF_RESPONSE;

    const pressed = await pressTheCheck();

    // The answer was cut off, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(pressed.status).toBe('CHECKED_WITH_GAPS');
    expect(pressed.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CUT_OFF,
    );
    expect(model.chatCalls).toHaveLength(1);

    // An event a moment later — after the cooldown, inside the hour the
    // marker lives — asks nothing: the answer was cut off, and the marker
    // says so.
    const event = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: eventScope(EVENT),
      now: NOW + DEFAULT_LLM_COOLDOWN_MS + 1_000,
    });

    expect(model.chatCalls).toHaveLength(1);
    expect(event.status).toBe('CHECKED_WITH_GAPS');
    expect(event.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CUT_OFF,
    );
  });
});
