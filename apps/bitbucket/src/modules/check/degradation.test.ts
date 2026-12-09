import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeCheck } from './mergeCheck';
import { onPullRequest } from './onPullRequest';
import { runCheck } from './pipeline';
import {
  REASON_BUG_HISTORY_UNREADABLE,
  REASON_CHECKED_WITH_GAPS,
  REASON_DECISION_PAGE_UNREADABLE,
  REASON_MERGE_CLEARED,
} from './reasons';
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

/**
 * The message the model was asked with, for a pull request of a given size.
 *
 * Every run is made under a pull request of its own number, so that the
 * burst of pushes does not hold the second run back: the run has to reach
 * the model for the packing of the diff to be seen at all.
 *
 * The sizes are the ones that land on each tier of the packer with the
 * budget of the audit as it is written down today. A change of that budget
 * moves them, and the test says so when it does.
 *
 * @param files how many files the pull request changes
 * @param lines how many lines each of them changes
 * @param prId the number of the pull request the run is made for
 * @returns the user message of the call the model was asked with
 */
async function askedMessage(files: number, lines: number, prId: number): Promise<string> {
  const giant = giantPullRequest(files, lines);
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
  model.chatCalls.length = 0;

  await runCheck({
    repository: { uuid: 'repo-uuid' },
    pr: { repoUuid: 'repo-uuid', prId },
    scope: scope(),
  });

  const asked = model.chatCalls[model.chatCalls.length - 1] as
    | { messages: Array<{ role: string; content: string }> }
    | undefined;
  return asked?.messages.find((message) => message.role === 'user')?.content ?? '';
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

afterEach(() => {
  vi.restoreAllMocks();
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

  it('says out loud what the trigger could not tell', async () => {
    // The trigger handler does not return the verdict, so the line the run
    // leaves is the only place where the degradation is visible before the
    // panel exists.
    model.error = {
      status: 403,
      code: 'MODULE_NOT_FOUND',
      message: "the llm module is not enabled on this site",
    };

    await onPullRequest(payload() as { eventType: string });

    expect(said.some((line) => line.includes('Rovo'))).toBe(true);
  });

  it('neither blocks the merge nor clears it when the model is unavailable', async () => {
    // The guardrail of the module: an unavailable dependency never produces
    // a silent pass and never produces a hold. The gate reads the state the
    // check wrote, and that state is the one of a run that could not answer.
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

    const gate = await mergeCheck(payload());

    // The merge is not held: a check that could not tell holds nothing.
    expect(gate.success).toBe(true);
    // The merge is not cleared either: only a check that answered may say
    // that it found nothing to fix.
    expect(gate.message).toContain(REASON_CHECKED_WITH_GAPS);
    expect(gate.message).not.toContain(REASON_MERGE_CLEARED);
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

  it('says that the check did not apply, and holds the pull request back from a clearance', async () => {
    // The ticket links to a page, and this app may not read Confluence at
    // all: the platform does not let one app hold a pull request scope and a
    // site scope at the same time.
    clients.links = {
      ok: true,
      value: {
        links: [{ url: 'https://pranata.atlassian.net/wiki/spaces/OPS/pages/7/Export+decisions' }],
        complete: true,
      },
      status: 200,
    };
    clients.page = { ok: false, failure: { code: 'forbidden', status: null } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The degradation is `skipped`: the drift from the written decisions did
    // not apply on this app — there is nothing to drift from — and that is
    // not the same as a check that could not be performed.
    const degradation = result.degradations.find(
      (entry) => entry.reason === REASON_DECISION_PAGE_UNREADABLE,
    );
    expect(degradation?.status).toBe('skipped');

    // The audit itself never ran, so it never answered: the outcome is
    // `unknown` and not a clean one.
    const audit = result.verdict.heuristics.find(
      (heuristic) => heuristic.heuristic === 'context-audit',
    );
    expect(audit?.outcome).toBe('unknown');
    expect(audit?.degraded?.status).toBe('skipped');

    // The state the run writes does not move: a check that could not answer
    // is not a pass, and it is not a hold either.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(writtenState()?.status).toBe('CHECKED_WITH_GAPS');

    // The gate neither holds the merge nor clears it.
    const gate = await mergeCheck(payload());
    expect(gate.success).toBe(true);
    expect(gate.message).toContain(REASON_CHECKED_WITH_GAPS);
    expect(gate.message).not.toContain(REASON_MERGE_CLEARED);
  });

  it('says that the page could not be named as an unknown, and not as a check that did not apply', async () => {
    // The site of the ticket could not be named, so the page is not known
    // either: the run does not know what it would have checked against, and
    // a check that could not be performed is `unknown`.
    clients.links = {
      ok: true,
      value: {
        links: [{ url: 'https://pranata.atlassian.net/wiki/spaces/OPS/pages/7/Export+decisions' }],
        complete: true,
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
        siteHost: null,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const degradation = result.degradations.find(
      (entry) => entry.reason === REASON_DECISION_PAGE_UNREADABLE,
    );
    expect(degradation?.status).toBe('unknown');
    expect(result.status).toBe('CHECKED_WITH_GAPS');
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

  it('carries no degradation at all when the history is empty', async () => {
    // The store answered the read and it held no row. An empty history is
    // not a missing history: nothing was lost, so the run has nothing to
    // say and says it.
    expect(database.historyRows).toEqual([]);

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.degradations).toEqual([]);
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

  it('keeps the whole diff when it fits, and shortens it when it does not', async () => {
    // Tier 1: the whole change is in the message, and nothing is said about
    // what is missing — because nothing is.
    const whole = await askedMessage(2, 3, 2);
    expect(whole).not.toContain('[ELIDED');
    expect(whole).not.toContain('[COMPACTED');

    // Tier 1 again, shortened: every changed file is still there, and the
    // marker says how much of each one is not.
    const shortened = await askedMessage(24, 160, 3);
    expect(shortened).toMatch(/\[ELIDED: \d+ lines\]/);
    expect(shortened).not.toContain('[COMPACTED');
  });

  it('falls back to the diffstat, and then to the file list alone', async () => {
    // Tier 2: the diffstat carries the file list and the riskiest files
    // carry the content, and the files that are only summarised say so.
    const second = await askedMessage(37, 200, 4);
    expect(second).toContain('other files summarized in diffstat');

    // Tier 3: not even the diffstat and the riskiest files fit, so the
    // message keeps the file list and says plainly that the content of the
    // diff is missing. It does not claim a summary that is not there.
    const third = await askedMessage(45, 200, 5);
    expect(third).toContain('other files not listed');
    expect(third).not.toContain('summarized in diffstat');
  });

  it('never sends a message that does not fit the budget, whatever the size', async () => {
    const sizes: ReadonlyArray<readonly [number, number]> = [
      [2, 3],
      [24, 160],
      [37, 200],
      [45, 200],
    ];

    for (const [files, lines] of sizes) {
      const message = await askedMessage(files, lines, 10 + files);

      // The message fits the budget of one call, and the model was asked
      // with it — a pull request that is too big is shortened, never
      // refused. The message is empty when the model was not asked at all.
      expect(estimateTokens(message)).toBeLessThanOrEqual(auditUserMessageBudget());
      expect(message.length).toBeGreaterThan(0);
    }
  });
});
