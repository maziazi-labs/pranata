import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeCheck } from './mergeCheck';
import { onPullRequest } from './onPullRequest';
import { runCheck } from './pipeline';
import { REASON_BUG_HISTORY_UNREADABLE, REASON_DECISION_PAGE_UNREADABLE } from './reasons';
import { REASON_AI_NOT_ENABLED } from '../../../../../src/llm/reasons';
import { auditUserMessageBudget } from '../../../../../src/llm/prompts';
import { estimateTokens } from '../../../../../src/core/contextPacker';
import { eventScope } from '../../../../../src/data/kvsStore';
import type { WriteScope } from '../../../../../src/data/kvsStore';

/**
 * The degradation regression suite of the Check module.
 *
 * The product promises one thing when a dependency is not there: the run
 * says so out loud, it never says "nothing to fix" and it never falls over.
 * This file holds the runs that prove it — the ones where Rovo is off, where
 * Confluence cannot be read, where the durable store holds no history (or
 * cannot be reached at all) and where the pull request is far too big for
 * one model call.
 *
 * Only the **platform** is stood in for. The store, the reasoning layer, the
 * repository of the durable history and the pipeline itself are the real
 * ones, because the degradation is the behaviour of the code that reads the
 * platform and writes the answer — and a stand-in for that code would prove
 * nothing.
 */

/** What the clients of the platform answer. */
const clients = vi.hoisted(() => ({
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
}));

/** What the model answers, and what it was asked. */
const model = vi.hoisted(() => ({
  chatCalls: [] as unknown[],
  response: null as unknown,
  /** What the platform throws when the call is refused. */
  error: null as unknown,
  models: [] as unknown[],
}));

/** The store of the app, as the tests see it. */
const store = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
}));

/** The durable store, as the tests see it. */
const database = vi.hoisted(() => ({
  /** Whether the engine cannot be reached at all. */
  unreachable: false,
  /** The rows the read of the bug history is answered with. */
  historyRows: [] as unknown[],
  /** The statements the repository ran. */
  statements: [] as string[],
}));

vi.mock('../../api/bitbucket', () => ({
  resolveRepository: async () => clients.repository,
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

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get(key: string) {
      return store.entries.get(key);
    },
    async set(key: string, value: unknown) {
      store.entries.set(key, value);
    },
    async delete(key: string) {
      store.entries.delete(key);
    },
  },
  WhereConditions: {
    beginsWith: (value: string) => ({ condition: 'beginsWith', values: [value] }),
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

/**
 * The durable store.
 *
 * The schema is applied for nothing here — the tests are about the reads —
 * and the only read that is answered is the one of the bug history.
 */
vi.mock('@forge/sql', () => ({
  migrationRunner: {
    enqueue: () => undefined,
    run: async () => [],
  },
  sql: {
    prepare(query: string) {
      const statement = {
        bindParams(...params: unknown[]) {
          return { ...statement, params };
        },
        async execute() {
          database.statements.push(query);
          if (database.unreachable) {
            throw new Error('the durable store cannot be reached');
          }
          return { rows: database.historyRows };
        },
      };
      return statement;
    },
  },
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
                uncoveredCriteria: [],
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

/** The payload the platform delivers when a pull request is opened. */
function payload(): unknown {
  return {
    eventType: 'avi:bitbucket:created:pullrequest',
    repository: { uuid: '{repo-uuid}' },
    pullrequest: { id: 2 },
  };
}

/** The scope a run from that payload is made under. */
function scope(): WriteScope {
  return eventScope(payload());
}

/** The state the check wrote, when it wrote one. */
function writtenState(): { status: string; failures: string[] } | null {
  const entry = [...store.entries.entries()].find(([key]) => key.endsWith(':state'));
  if (entry === undefined) return null;
  return entry[1] as { status: string; failures: string[] };
}

/**
 * A pull request of a given size, as the platform answers with it.
 *
 * The files are the ones the filter keeps, and the last one of them is the
 * test of the first one — so the deterministic check has something to say.
 */
function giantPullRequest(files: number, lines: number): {
  diffstat: unknown;
  diff: unknown;
} {
  const changed = Array.from({ length: files }, (_unused, index) => ({
    path: `src/big/file-${index}.ts`,
    status: 'modified' as const,
    linesAdded: lines,
    linesRemoved: 0,
  }));

  const parts: string[] = [];
  for (const file of changed) {
    parts.push(`diff --git a/${file.path} b/${file.path}`);
    parts.push(`--- a/${file.path}`);
    parts.push(`+++ b/${file.path}`);
    parts.push(`@@ -1,1 +1,${lines + 1} @@`);
    parts.push(' a context line');
    for (let line = 0; line < lines; line += 1) {
      parts.push(`+an added line ${line}`);
    }
  }
  parts.push(
    'diff --git a/src/big/file-0.test.ts b/src/big/file-0.test.ts',
    '--- a/src/big/file-0.test.ts',
    '+++ b/src/big/file-0.test.ts',
    '@@ -1,1 +1,2 @@',
    '+it("holds", () => { expect(true).toBe(true); });',
  );

  return {
    diffstat: { ok: true, value: { files: changed, complete: true }, status: 200 },
    diff: { ok: true, value: parts.join('\n'), status: 200 },
  };
}

beforeEach(() => {
  clients.repository = {
    ok: true,
    value: { uuid: 'repo-uuid', root: '/2.0/repositories/repo-uuid' },
    status: 200,
  };
  clients.pullRequest = {
    ok: true,
    value: {
      id: 2,
      title: 'PROJ-114 export the invoice timezone',
      description: '',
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
    value: {
      commits: [{ hash: 'abc1234', title: 'fix: write the timezone of the user' }],
      complete: true,
    },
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

  model.chatCalls.length = 0;
  model.response = CHAT_RESPONSE;
  model.error = null;
  model.models = CATALOGUE;

  database.unreachable = false;
  database.historyRows = [];
  database.statements.length = 0;

  store.entries.clear();
});

describe('a site without Rovo', () => {
  it('answers with the deterministic checks and says that the AI could not tell', async () => {
    // The platform refuses the call because the module is off on this site.
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: "the llm module is not enabled on this site",
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The deterministic check answered, and it answered that nothing is
    // missing: the AI is not a check that may hold a pull request.
    const check = result.verdict.checks[0];
    expect(check?.outcome).toBe('pass');
    // The advisory one could not tell, and it says so in the words a person
    // reads — never as a silent pass.
    const audit = result.verdict.heuristics.find(
      (heuristic) => heuristic.heuristic === 'context-audit',
    );
    expect(audit?.outcome).toBe('unknown');
    expect(audit?.degraded?.status).toBe('unknown');
    expect(audit?.degraded?.reason).toBe(REASON_AI_NOT_ENABLED);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_AI_NOT_ENABLED,
    );
    // The run is neither a pass nor a hold: it answered what it could.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(writtenState()?.status).toBe('CHECKED_WITH_GAPS');
    expect(writtenState()?.failures).toEqual([]);
  });

  it('keeps the merge gate working, and asks the model nothing', async () => {
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: "the llm module is not enabled on this site",
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const asked = model.chatCalls.length;
    const gate = await mergeCheck(payload());

    // The gate reads the state the check wrote and holds nothing: a check
    // that could not tell is not a hold (R9).
    expect(gate.success).toBe(true);
    expect(gate.message).toContain('Checked with gaps');
    // The gate never asks the model: it reads the store and nothing else.
    expect(model.chatCalls.length).toBe(asked);
  });

  it('still holds a pull request whose deterministic check failed', async () => {
    // The AI is off, and the pull request changed a source file without its
    // test: the deterministic check is the one that may hold a pull request,
    // and it holds it without the model.
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: "the llm module is not enabled on this site",
    };
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('NEEDS_FIX');
    expect(writtenState()?.status).toBe('NEEDS_FIX');
    expect(writtenState()?.failures.length).toBeGreaterThan(0);

    // The gate holds the merge, and it holds it on the state alone.
    const gate = await mergeCheck(payload());
    expect(gate.success).toBe(false);
    expect(gate.message).toContain('Blocked by Pranata');
  });

  it('says out loud what the trigger could not tell', async () => {    // The trigger handler does not return the verdict, so the sentences it
    // says out loud are the only place where the degradation is visible
    // before the panel exists.
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: "the llm module is not enabled on this site",
    };
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await onPullRequest(payload() as { eventType: string });

    const lines = said.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.includes('Rovo'))).toBe(true);

    said.mockRestore();
  });
});

describe('a site without Confluence', () => {
  it('says that the decision page could not be read, and asks nothing', async () => {
    // The ticket links to a page, and the page cannot be read.
    clients.links = {
      ok: true,
      value: {
        links: [{ url: 'https://pranata.atlassian.net/wiki/spaces/OPS/pages/7/Export+decisions' }],
        complete: true,
      },
      status: 200,
    };
    clients.page = { ok: false, failure: { code: 'unreachable', status: null } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The page is not known, so the context is not known, and the model is
    // not asked about a context that is only half there.
    expect(model.chatCalls).toHaveLength(0);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_DECISION_PAGE_UNREADABLE,
    );
    // The deterministic checks still answered, and the run says what it could
    // decide.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
  });

  it('answers the pull request when the ticket names no page at all', async () => {
    // No page is named: there are no written decisions to check against, and
    // that is not a failure. The check still runs and still answers.
    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.degradations.map((degradation) => degradation.reason)).not.toContain(
      REASON_DECISION_PAGE_UNREADABLE,
    );
    expect(model.chatCalls).toHaveLength(1);
    expect(result.status).toBe('READY_FOR_LEAD');
  });
});

describe('a durable store with no history', () => {
  it('answers the pull request, and says nothing about the history', async () => {
    // The store answered the read of the bug history, and it holds no row:
    // a file that has never been blamed is a file with no recorded risk, and
    // that is not a degradation.
    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(database.statements.join(' ')).toContain('file_bug_history');
    expect(result.degradations.map((degradation) => degradation.reason)).not.toContain(
      REASON_BUG_HISTORY_UNREADABLE,
    );
    expect(result.status).toBe('READY_FOR_LEAD');
  });

  it('keeps the answer of the model, and says that the history could not be read', async () => {
    // The store cannot be reached at all: the history is a ranking input and
    // not a check, so the answer of the model stands and the run says what it
    // could not do.
    database.unreachable = true;

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(model.chatCalls).toHaveLength(1);
    const degradation = result.degradations.find(
      (entry) => entry.reason === REASON_BUG_HISTORY_UNREADABLE,
    );
    expect(degradation).toBeDefined();
    // The status of this degradation is `skipped`: the run ranked the files
    // without the history, and the history was not a check that could fail.
    expect(degradation?.status).toBe('skipped');
    expect(result.status).toBe('READY_FOR_LEAD');
  });
});

describe('a pull request that is far too big for one call', () => {
  it('packs the diff into the budget and says what it left out', async () => {
    const giant = giantPullRequest(24, 160);
    clients.diffstat = giant.diffstat;
    clients.diff = giant.diff;
    clients.tree = {
      ok: true,
      value: {
        paths: ['src/big/file-0.ts', 'src/big/file-0.test.ts'],
        complete: true,
        unreadDirectories: [],
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was asked, and the message it was asked with fits the budget
    // of one call — the packer shortens the diff instead of sending a message
    // the platform would refuse.
    expect(model.chatCalls).toHaveLength(1);
    const asked = model.chatCalls[0] as { messages: Array<{ role: string; content: string }> };
    const user = asked.messages.find((message) => message.role === 'user')?.content ?? '';
    expect(estimateTokens(user)).toBeLessThanOrEqual(auditUserMessageBudget());
    // The packer said what it left out, so the reader of the message knows
    // that it is not the whole change.
    expect(user).toMatch(/\[ELIDED: \d+ lines\]|\[COMPACTED/);
    // The run answered, and it did not fall over on the way.
    expect(result.verdict.heuristics.length).toBeGreaterThan(0);
    expect(result.status).not.toBeNull();
  });
});
