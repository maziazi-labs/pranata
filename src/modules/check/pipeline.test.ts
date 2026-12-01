import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runCheck } from './pipeline';
import { eventScope } from '../../data/kvsStore';
import type { WriteScope } from '../../data/kvsStore';
import type { LlmOutcome } from '../../llm/client';
import type { PrAudit } from '../../llm/schemas';
import {
  REASON_MODEL_HELD,
  REASON_NO_TICKET,
  REASON_TICKET_UNREADABLE,
} from './reasons';

/**
 * The stand-ins of the boundary.
 *
 * The clients and the reasoning layer have their own tests; what is tested
 * here is the **gate** of the pipeline: what it writes, what it does not
 * write, and what it says when it could not tell.
 */

/** What the clients answer. */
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
}));

/** What the reasoning layer answers. */
const reasoning = vi.hoisted(() => ({
  answer: null as unknown,
}));

/** The store of the app, as the tests see it. */
const store = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  setCalls: [] as { key: string; value: unknown }[],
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
  readConfluencePage: async () => ({ ok: false, failure: { code: 'not_found', status: 404 } }),
}));

vi.mock('../../data/ownershipRepo', () => ({
  readBugHistory: async () => [],
}));

vi.mock('../../llm/client', () => ({
  auditDiff: async () => reasoning.answer,
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    async get(key: string) {
      return store.entries.get(key);
    },
    async set(key: string, value: unknown) {
      store.entries.set(key, value);
      store.setCalls.push({ key, value });
    },
    async delete(key: string) {
      store.entries.delete(key);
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
  '',
].join('\n');

/** The answer the reasoning layer gives. */
const ANSWER: LlmOutcome<PrAudit> = {
  kind: 'answered',
  value: {
    coveredCriteria: [],
    uncoveredCriteria: [],
    mixedIntent: { mixed: false, couldNotTell: false, reason: 'The diff changes one thing.', files: [] },
    contradictions: [],
    summary: 'The export writes the timezone.',
  },
  model: 'claude-haiku-4-5-20251001',
  fromCache: false,
  cached: false,
  grounding: {
    audit: {
      coveredCriteria: [],
      uncoveredCriteria: [],
      mixedIntent: { mixed: false, couldNotTell: false, reason: 'The diff changes one thing.', files: [] },
      contradictions: [],
      summary: 'The export writes the timezone.',
    },
    droppedPaths: [],
    droppedFindings: 0,
    movedCoverage: 0,
    lostMixedClaim: false,
  },
};

/** The scope a run from a pull request event is made under. */
function scope(): WriteScope {
  return eventScope({
    eventType: 'avi:bitbucket:created:pullrequest',
    repository: { uuid: '{repo-uuid}' },
    pullrequest: { id: 2 },
  });
}

/** The state the pipeline wrote, when it wrote one. */
function writtenState(): { status: string; failures: string[] } | null {
  const entry = [...store.entries.entries()].find(([key]) => key.endsWith(':state'));
  if (entry === undefined) return null;
  return entry[1] as { status: string; failures: string[] };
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
    value: { commits: [{ hash: 'abc1234', title: 'fix: write the timezone of the user' }], complete: true },
    status: 200,
  };
  // The repository holds a test suite, so a source file without a test
  // alongside it is a finding and not a skip.
  clients.tree = {
    ok: true,
    value: {
      paths: [
        'src/export/report.ts',
        'src/export/report.test.ts',
        'src/billing/invoice.test.ts',
      ],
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

  reasoning.answer = ANSWER;

  store.entries.clear();
  store.setCalls.length = 0;
});

describe('the gate of the check', () => {
  it('holds a pull request whose test evidence failed', async () => {
    // The source file changed, and the test that covers it did not.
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
    expect(result.written).toBe(true);
    const state = writtenState();
    expect(state?.status).toBe('NEEDS_FIX');
    expect(state?.failures.length).toBeGreaterThan(0);
  });

  it('clears a pull request whose checks all answered', async () => {
    clients.diffstat = {
      ok: true,
      value: {
        files: [
          { path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
          { path: 'src/export/report.test.ts', status: 'modified', linesAdded: 3, linesRemoved: 0 },
        ],
        complete: true,
      },
    };
    clients.tree = {
      ok: true,
      value: {
        paths: ['src/export/report.ts', 'src/export/report.test.ts'],
        complete: true,
        unreadDirectories: [],
      },
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('READY_FOR_LEAD');
    expect(writtenState()?.status).toBe('READY_FOR_LEAD');
  });

  it('writes nothing when the audit could not tell', async () => {
    reasoning.answer = {
      kind: 'unknown',
      reason: "Couldn't check this one — the model could not be reached.",
      code: 'unreachable',
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBeNull();
    expect(result.written).toBe(false);
    expect(writtenState()).toBeNull();
    expect(result.degradations.length).toBeGreaterThan(0);
  });

  it('says that no ticket was found, and writes nothing', async () => {
    clients.pullRequest = {
      ok: true,
      value: {
        id: 2,
        title: 'Export the invoice timezone',
        description: '',
        sourceBranch: 'feature/export-timezone',
        destinationBranch: 'main',
        headCommit: 'abc1234',
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBeNull();
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_TICKET,
    );
  });

  it('says that the ticket could not be read, and writes nothing', async () => {
    clients.issue = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBeNull();
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_TICKET_UNREADABLE,
    );
  });

  it('holds the model back when a burst of pushes arrives', async () => {
    const first = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });
    expect(first.status).toBe('READY_FOR_LEAD');

    // A second push, a moment later, with a change the cache has never seen.
    clients.diff = {
      ok: true,
      value: `${DIFF}diff --git a/src/export/other.ts b/src/export/other.ts\n+const other = 1;\n`,
      status: 200,
    };
    const second = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(second.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODEL_HELD,
    );
  });
});
