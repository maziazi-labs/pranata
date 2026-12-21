import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCheck } from './pipeline';
import {
  auditCacheKey,
  eventScope,
  prClaimKey,
  prLastLlmRunAtKey,
  prStateKey,
  pressScope,
} from '../../../../../src/data/kvsStore';
import type { LlmClaim, LlmClaimOptions, WriteScope } from '../../../../../src/data/kvsStore';
import type { LlmOutcome } from '../../../../../src/llm/client';
import type { PrAudit } from '../../../../../src/llm/schemas';
import {
  REASON_ANSWER_NOT_CACHED,
  REASON_BUG_HISTORY_UNREADABLE,
  REASON_CHANGES_UNREADABLE,
  REASON_COMMENTS_UNREADABLE,
  REASON_CRITERIA_UNREADABLE,
  REASON_DECISION_PAGE_UNREADABLE,
  REASON_LINKS_UNREADABLE,
  REASON_MODEL_HELD,
  REASON_NO_BRIEF,
  REASON_NO_TICKET,
  REASON_STORE_UNREADABLE,
  REASON_TICKET_UNREADABLE,
} from './reasons';
import {
  REASON_CACHE_UNREADABLE,
  REASON_NO_CHANGED_FILES,
  REASON_OUT_OF_BUDGET,
} from '../../../../../src/llm/reasons';
import { estimateTokens } from '../../../../../src/core/contextPacker';
import { rankByRisk } from '../../../../../src/core/riskRank';
import { criteriaDigest, formatPrBrief } from '../../../../../src/core/pranataBrief';
import { auditUserMessageBudget } from '../../../../../src/llm/prompts';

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
  page: null as unknown,
  /** How many times the ticket was read: the app may not read it at all. */
  issueReads: 0,
}));

/** What the reasoning layer answers, and what it was asked. */
const reasoning = vi.hoisted(() => ({
  answer: null as unknown,
  requests: [] as {
    prompt: { user: string };
    changedFiles: readonly string[];
    diffHash?: string;
    contextDigest?: string;
    now?: number;
  }[],
  /** Whether the reasoning layer falls over instead of answering. */
  fails: false,
  /** Whether the claim was held while the layer was asked. */
  claimHeld: [] as boolean[],
  /** What the cache of answers holds, and the clock it was read with. */
  cache: {
    read: 'answered' as 'answered' | 'missing' | 'unreadable',
    reads: [] as { now: number | undefined }[],
  },
}));

/** The store of the app, as the tests see it. */
const store = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  setCalls: [] as { key: string; value: unknown }[],
  /** The key the platform refuses to write, when it refuses one. */
  refuse: null as string | null,
}));

/** What the clearance of a pull request was asked to write. */
const clearance = vi.hoisted(() => ({
  calls: [] as {
    prId: number;
    input: {
      status: string;
      blockers: { message: string; files: string[] }[];
      criteria: string[];
      rules: { title: string; rule: string }[];
      bugHistory: { path: string; bugCount: number }[];
      degradations: string[];
    };
  }[],
}));

/** The history of the bugs a brief carries, when a test gives it one. */
const briefs = vi.hoisted(() => ({
  bugHistory: null as { path: string; bugCount: number; lastBugAt: string }[] | null,
}));

/** What the claim says, and how often the claim was released. */
const claims = vi.hoisted(() => ({
  mode: 'real' as 'real' | 'already-audited',
  released: 0,
}));

vi.mock('../../api/bitbucket', () => ({
  resolveRepository: async () => clients.repository,
  readPullRequest: async () => clients.pullRequest,
  readPullRequestDiffstat: async () => clients.diffstat,
  readPullRequestDiff: async () => clients.diff,
  readPullRequestCommits: async () => clients.commits,
  listRepositoryPaths: async () => clients.tree,
}));

vi.mock('./clearance', () => ({
  writeClearance: async (_repository: unknown, prId: number, input: unknown) => {
    clearance.calls.push({
      prId,
      input: input as (typeof clearance.calls)[number]['input'],
    });
    return { comment: true, tasks: 0 };
  },
}));

// The brief is read as it always was — and a test may give it the history
// of the bugs it carries, which is the part of the contract another wave
// adds to it.
vi.mock('../../../../../src/core/pranataBrief', async () => {
  const actual = (await vi.importActual('../../../../../src/core/pranataBrief')) as {
    parsePrBrief: (description: string) => unknown;
  };

  return {
    ...(actual as object),
    parsePrBrief: (description: string) => {
      const brief = actual.parsePrBrief(description) as
        | (Record<string, unknown> & { bugHistory?: unknown })
        | null;
      if (brief === null || briefs.bugHistory === null) return brief;
      return { ...brief, bugHistory: briefs.bugHistory };
    },
  };
});

vi.mock('../../api/jira', async () => {
  const actual = await vi.importActual('../../api/jira');
  return {
    ...(actual as object),
    readJiraIssue: async () => {
      clients.issueReads += 1;
      return clients.issue;
    },
    readJiraComments: async () => clients.comments,
    readJiraRemoteLinks: async () => clients.links,
  };
});

vi.mock('../../api/confluence', () => ({
  readConfluencePage: async () => clients.page,
}));

// The ranking of the files is watched: the history of the bugs that the brief
// carries has to reach it, because the ranking is where the weight of a file
// comes from.
vi.mock('../../../../../src/core/riskRank', async () => {
  const actual = (await vi.importActual('../../../../../src/core/riskRank')) as {
    rankByRisk: typeof rankByRisk;
  };
  return { ...actual, rankByRisk: vi.fn(actual.rankByRisk) };
});

/** What the history of the bugs answers, and whether it can be read. */
const history = vi.hoisted(() => ({
  entries: [] as unknown[],
  fails: false,
}));

vi.mock('../../../../../src/data/ownershipRepo', () => ({
  readBugHistory: async () => {
    if (history.fails) throw new Error('the database could not be reached');
    return history.entries;
  },
}));

vi.mock('../../../../../src/llm/audit', () => ({
  auditDiff: async (request: {
    prompt: { user: string };
    changedFiles: readonly string[];
    diffHash?: string;
    contextDigest?: string;
    now?: number;
  }) => {
    reasoning.requests.push(request);
    // Whether the claim of this run was held while the layer was asked: a
    // run that asks the model without a claim lets two runs pay at once.
    reasoning.claimHeld.push(store.entries.has(prClaimKey('repo-uuid', 2)));
    if (reasoning.fails) throw new Error('the reasoning layer fell over');
    return reasoning.answer;
  },
  // The read of the cache that a run that holds no claim comes through: it
  // may not ask the model, so the cache is all it has.
  readCachedAudit: async (request: { now?: number }) => {
    reasoning.cache.reads.push({ now: request.now });
    if (reasoning.cache.read === 'missing') return { kind: 'missing' };
    if (reasoning.cache.read === 'unreadable') {
      return { kind: 'unreadable', reason: REASON_CACHE_UNREADABLE };
    }
    const answer = reasoning.answer as LlmOutcome<PrAudit>;
    return {
      kind: 'answered',
      value: answer.kind === 'answered' ? answer.value : AUDIT,
    };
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

// The store is the real one, so the claim, the cache and the cooldown are the
// real ones. Only the two ends of the claim are watched: what the claim says,
// and how often the claim was released.
vi.mock('../../../../../src/data/kvsStore', async () => {
  const actual = (await vi.importActual('../../../../../src/data/kvsStore')) as {
    claimLlmRun: (scope: WriteScope, options: LlmClaimOptions) => Promise<LlmClaim>;
    completeLlmRun: (
      scope: WriteScope,
      repoUuid: string,
      prId: number | string,
      claimId: string,
    ) => Promise<boolean>;
  };

  return {
    ...(actual as object),
    async claimLlmRun(scope: WriteScope, options: LlmClaimOptions): Promise<LlmClaim> {
      if (claims.mode === 'already-audited') {
        return {
          allowed: false,
          reason: 'already-audited',
          claimId: null,
          retryAfterMs: 0,
          lastRunAt: options.now ?? Date.now(),
          lastRunDiffHash: options.diffHash ?? null,
          lastRunContextDigest: options.contextDigest ?? null,
          lastRunState: 'readable',
        };
      }
      return actual.claimLlmRun(scope, options);
    },
    async completeLlmRun(
      scope: WriteScope,
      repoUuid: string,
      prId: number | string,
      claimId: string,
    ): Promise<boolean> {
      claims.released += 1;
      return actual.completeLlmRun(scope, repoUuid, prId, claimId);
    },
  };
});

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

/** The diff of a pull request that touches a lockfile as well. */
const DIFF_WITH_LOCKFILE = [
  DIFF,
  'diff --git a/package-lock.json b/package-lock.json',
  'index 3333333..4444444 100644',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1,2 +1,2 @@',
  '-  "lockfileVersion": 2',
  '+  "lockfileVersion": 3',
  '',
].join('\n');

/** The diff of a pull request that touches a lockfile and nothing else. */
const LOCKFILE_DIFF = [
  'diff --git a/package-lock.json b/package-lock.json',
  'index 3333333..4444444 100644',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1,2 +1,2 @@',
  '-  "lockfileVersion": 2',
  '+  "lockfileVersion": 3',
  '',
].join('\n');

/**
 * The diff of a pull request whose path git had to quote.
 *
 * Git writes a path that holds a character outside ASCII in quotes, with the
 * character spelled as an octal number.
 */
const QUOTED_PATH_DIFF = [
  'diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"',
  'index 5555555..6666666 100644',
  '--- "a/src/caf\\303\\251.ts"',
  '+++ "b/src/caf\\303\\251.ts"',
  '@@ -1,1 +1,2 @@',
  '+const cafe = "caf\\303\\251";',
  '',
].join('\n');

/** The audit the reasoning layer gives. */
const AUDIT: PrAudit = {
  coveredCriteria: [],
  uncoveredCriteria: [],
  mixedIntent: { mixed: false, couldNotTell: false, reason: 'The diff changes one thing.', files: [] },
  contradictions: [],
  summary: 'The export writes the timezone.',
};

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

/**
 * The answer of a run that flagged a second intent.
 *
 * The flag is advisory: it names a file the diff did change, so the finding
 * is kept, and it never holds the pull request.
 */
const ADVISORY_ANSWER: LlmOutcome<PrAudit> = {
  kind: 'answered',
  value: {
    coveredCriteria: [],
    uncoveredCriteria: [],
    mixedIntent: {
      mixed: true,
      couldNotTell: false,
      reason: 'The diff changes a fix and a feature — a second intent.',
      files: ['src/export/report.ts'],
    },
    contradictions: [],
    summary: 'The export writes the timezone.',
  },
  model: 'claude-haiku-4-5-20251001',
  fromCache: false,
  cached: false,
  grounding: null,
};

/** The lines the runs left in the log of the app. */
const said: string[] = [];

/** The warnings the runs left in the log of the app. */
const warned: string[] = [];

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
  // Every run of the pipeline leaves one line in the log. The lines are kept
  // here, so that the tests can read them and the output of the suite stays
  // quiet.
  said.length = 0;
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    said.push(args.map((arg) => String(arg)).join(' '));
  });
  warned.length = 0;
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warned.push(args.map((arg) => String(arg)).join(' '));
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
  clients.page = { ok: false, failure: { code: 'not_found', status: 404 } };
  clients.issueReads = 0;

  reasoning.answer = ANSWER;
  reasoning.requests.length = 0;
  reasoning.fails = false;
  reasoning.claimHeld.length = 0;
  reasoning.cache.read = 'answered';
  reasoning.cache.reads.length = 0;

  history.entries = [];
  history.fails = false;

  clearance.calls.length = 0;
  briefs.bugHistory = null;

  store.entries.clear();
  store.setCalls.length = 0;
  store.refuse = null;
  claims.mode = 'real';
  claims.released = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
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

  it('does not tell whether the pull request is one change when the commits are a part of one', async () => {
    // The platform could not deliver the whole list of the commits: a title
    // that was not read may carry the second intent of the pull request. The
    // heuristic is given no titles at all, so that it says it could not tell
    // instead of telling from a part of the list.
    clients.commits = {
      ok: true,
      value: {
        commits: [{ hash: 'abc1234', title: 'fix: write the timezone of the user' }],
        complete: false,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const mixed = result.verdict.heuristics.find((h) => h.heuristic === 'mixed-intent');
    expect(mixed?.outcome).toBe('unknown');
    expect(mixed?.findings.map((finding) => finding.kind)).toContain('intent-unknown');
    // The run is neither a pass nor a hold: the deterministic checks answered
    // and found nothing to fix, and the advisory one could not tell.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(writtenState()?.status).toBe('CHECKED_WITH_GAPS');
  });

  it('clears a pull request whose only finding is advisory', async () => {
    // The model flagged a second intent and named a file the diff changed.
    // The flag is a note for the reviewer: it never holds the pull request,
    // and it never reaches the state. This is the half of the rule that the
    // merge gate relies on and cannot hold itself — the gate reads the
    // status, and the status is what this run writes.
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
    reasoning.answer = ADVISORY_ANSWER;

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('READY_FOR_LEAD');
    const state = writtenState();
    expect(state?.status).toBe('READY_FOR_LEAD');
    expect(state?.failures).toEqual([]);
    // The flag is really there, and it really is advisory: the test would
    // pass on a run that never flagged anything, and it would not hold.
    const findings = result.verdict.heuristics.flatMap((heuristic) => heuristic.findings);
    expect(findings.some((finding) => finding.message.includes('second intent'))).toBe(true);
    expect(findings.every((finding) => finding.blocking === false)).toBe(true);
  });

  it('writes only the findings that hold the pull request', async () => {
    // The test that covers the file did not change, and the model flagged a
    // second intent. The hold is the missing test; the flag is a note, and
    // the state holds the note's absence — the merge gate reads the state
    // and blocks on what it says.
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
    };
    reasoning.answer = ADVISORY_ANSWER;

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('NEEDS_FIX');
    const state = writtenState();
    expect(state?.status).toBe('NEEDS_FIX');
    expect(state?.failures.length).toBeGreaterThan(0);
    expect(state?.failures.join(' ')).not.toContain('second intent');
    // The flag is really there, or the assertion above would pass on a run
    // that never flagged anything.
    const findings = result.verdict.heuristics.flatMap((heuristic) => heuristic.findings);
    expect(findings.some((finding) => finding.message.includes('second intent'))).toBe(true);
  });

  it('writes the gaps status when the audit could not tell', async () => {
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

    // The deterministic checks answered and found nothing to fix, and the
    // advisory one could not tell. The run is neither a pass nor a hold, and
    // it says so — so that a hold left by an earlier run does not outlive the
    // failure that caused it.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.written).toBe(true);
    expect(writtenState()?.status).toBe('CHECKED_WITH_GAPS');
    expect(writtenState()?.failures).toEqual([]);
    expect(result.degradations.length).toBeGreaterThan(0);
  });

  it('says that no ticket was found, and writes what it could check', async () => {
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

    // The deterministic checks ran and passed, and there was no ticket for
    // the advisory one to read. The state says that the check answered what
    // it could: it is not a pass, and it holds nothing.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_TICKET,
    );
  });

  it('says that the ticket may not be read, and that there is no brief either', async () => {
    // This app may not read Jira at all: the platform does not let one app
    // hold a pull request scope and a site scope at the same time. The
    // criteria come from the brief in the description, and there is none.
    clients.issue = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_BRIEF,
    );
  });

  it('says that the ticket could not be read when the read fell over', async () => {
    // A read that fell over is not a read this app may not make: it is a
    // read that could not be made, and it is said as one.
    clients.issue = { ok: false, failure: { code: 'unreachable', status: null } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_TICKET_UNREADABLE,
    );
  });

  it('does not ask the model when the list of the changed files is a part of one', async () => {
    // The list of the changed files is a part of the whole, so the model
    // would be asked about a pull request that is not this one.
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: false,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CHANGES_UNREADABLE,
    );
  });

  it('says what the deterministic check could not answer', async () => {
    // The degradation of a check that could not answer is a degradation of
    // the run as well, and not only of the audit.
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: false,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const reasons = result.degradations.map((degradation) => degradation.reason);
    expect(reasons.filter((reason) => reason === REASON_CHANGES_UNREADABLE).length).toBe(2);
    // The **deterministic** check could not answer, so the run decides
    // nothing and writes nothing: a check that could not tell may never lift
    // a hold (R9).
    expect(result.status).toBeNull();
    expect(writtenState()).toBeNull();
  });

  it('does not ask the model about an empty diff, and keys no cache by it', async () => {
    // The platform answered a diff that holds nothing: there is nothing to
    // ask about, and the hash of an empty diff is not the key of an answer.
    clients.diff = { ok: true, value: '', status: 200 };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    // The changes were read and they hold nothing: that is a pull request
    // with no changed file to check, not a diff that could not be read.
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_CHANGED_FILES,
    );
    const cacheKeys = [...store.entries.keys()].filter((key) => key.includes('audit'));
    expect(cacheKeys).toEqual([]);
  });

  it('says the context did not fit when the message is too large', async () => {
    // The list of the changed files is in the message and cannot be packed
    // away, so a pull request that changed very many files does not fit the
    // budget of one call — and nothing is sent.
    const files = Array.from({ length: 500 }, (_, index) => ({
      path: `src/export/report-${index}.ts`,
      status: 'modified' as const,
      linesAdded: 1,
      linesRemoved: 0,
    }));
    clients.diffstat = { ok: true, value: { files, complete: true }, status: 200 };
    clients.diff = {
      ok: true,
      value: files
        .map(
          (file) =>
            `diff --git a/${file.path} b/${file.path}\n--- a/${file.path}\n+++ b/${file.path}\n@@ -1,1 +1,2 @@\n+const file = 1;`,
        )
        .join('\n'),
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_OUT_OF_BUDGET,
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

describe('the files the model is asked about', () => {
  it('does not name a file the filter dropped, and does not ground a finding about it', async () => {
    // The pull request touches a lockfile. The lockfile is not in the diff
    // the model reads, so it is not a changed file it may be told about, and
    // a finding that names it is not about this diff.
    clients.diffstat = {
      ok: true,
      value: {
        files: [
          { path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
          { path: 'src/export/report.test.ts', status: 'modified', linesAdded: 3, linesRemoved: 0 },
          { path: 'package-lock.json', status: 'modified', linesAdded: 1, linesRemoved: 1 },
        ],
        complete: true,
      },
      status: 200,
    };
    clients.diff = { ok: true, value: DIFF_WITH_LOCKFILE, status: 200 };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const request = reasoning.requests[0];
    // The set the grounding gate accepts is the set of the filtered diff.
    expect(request?.changedFiles).toEqual(['src/export/report.ts']);
    expect(request?.prompt.user).not.toContain('package-lock.json');
  });

  it('says that a pull request that only touches a lockfile has nothing to check', async () => {
    clients.diffstat = {
      ok: true,
      value: {
        files: [
          { path: 'package-lock.json', status: 'modified', linesAdded: 1, linesRemoved: 1 },
        ],
        complete: true,
      },
      status: 200,
    };
    clients.diff = { ok: true, value: LOCKFILE_DIFF, status: 200 };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_CHANGED_FILES,
    );
  });

  it('names the file the filter resolved, in the diff it packs', async () => {
    // Git quotes a path that holds a character outside ASCII. The path is
    // read once, by the filter, and the file the packer writes is the file
    // the prompt names.
    clients.diffstat = {
      ok: true,
      value: {
        files: [
          { path: 'src/café.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
        ],
        complete: true,
      },
      status: 200,
    };
    clients.diff = { ok: true, value: QUOTED_PATH_DIFF, status: 200 };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const request = reasoning.requests[0];
    expect(request?.changedFiles).toEqual(['src/café.ts']);
    expect(request?.prompt.user).toContain('src/café.ts');
  });

  it('grounds a finding about a dropped file the platform spells differently', async () => {
    // The join between the diffstat of the platform and the paths the filter
    // dropped is **by spelling**. A file the platform spells differently is
    // not recognised as dropped, so it stays in the diffstat of the platform
    // that the model is given — but it is not among the files a finding may
    // be about, and the diff the model reads does not hold it. It cannot
    // produce a finding.
    clients.diffstat = {
      ok: true,
      value: {
        files: [
          { path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 },
          { path: 'package-lock.JSON', status: 'modified', linesAdded: 1, linesRemoved: 1 },
        ],
        complete: true,
      },
      status: 200,
    };
    clients.diff = { ok: true, value: DIFF_WITH_LOCKFILE, status: 200 };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const request = reasoning.requests[0];
    // The set a finding is grounded in is the set of the filtered diff, and
    // the filter dropped the lockfile.
    expect(request?.changedFiles).toEqual(['src/export/report.ts']);
    // The content of the dropped file is never sent.
    expect(request?.prompt.user).not.toContain('lockfileVersion');
  });
});

describe('the history of the bugs', () => {
  it('says that the history could not be read, and keeps the answer', async () => {
    history.fails = true;

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The history ranks the files; it is not a check. The answer of the model
    // stands, and the run says what it could not do.
    expect(reasoning.requests).toHaveLength(1);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_BUG_HISTORY_UNREADABLE,
    );
  });

  it('says that the history could not be read, and what the model could not tell', async () => {
    // The audit has one slot, and what the model could not tell takes it.
    // The history is the run's own degradation, so that it is not lost with
    // the slot.
    history.fails = true;
    reasoning.answer = {
      kind: 'answered',
      value: {
        coveredCriteria: [],
        uncoveredCriteria: [],
        mixedIntent: {
          mixed: true,
          couldNotTell: true,
          reason: 'The files that would show a second intent were not changed.',
          files: [],
        },
        contradictions: [],
        summary: 'The export writes the timezone.',
      },
      model: 'claude-haiku-4-5-20251001',
      fromCache: false,
      cached: false,
      grounding: null,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const reasons = result.degradations.map((degradation) => degradation.reason);
    expect(reasons).toContain(REASON_BUG_HISTORY_UNREADABLE);
    expect(reasons).toContain('The files that would show a second intent were not changed.');
  });
});

describe('the claim of the check', () => {
  it('releases the claim when the run took it', async () => {
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(claims.released).toBe(1);
    expect(store.entries.has(prClaimKey('repo-uuid', 2))).toBe(false);
  });

  it('releases the claim when the model run falls over', async () => {
    // A run that ends badly releases the claim too, or the pull request
    // would stay locked out of the model until the claim goes cold.
    reasoning.fails = true;

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(claims.released).toBe(1);
    expect(store.entries.has(prClaimKey('repo-uuid', 2))).toBe(false);
    // The model fell over, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.length).toBeGreaterThan(0);
  });

  it('leaves the claim of another run alone when the answer came from the cache', async () => {
    // A run that answers from the cache took no claim, so it may not release
    // one: the claim of the run that is still asking the model is not its own.
    claims.mode = 'already-audited';
    store.entries.set(prClaimKey('repo-uuid', 2), { id: 'other-run', at: Date.now() });

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(claims.released).toBe(0);
    expect(store.entries.has(prClaimKey('repo-uuid', 2))).toBe(true);
  });

  it('asks the model with a claim in hand when the cached answer cannot be read', async () => {
    // The first run leaves the record of the last run behind, and the record
    // says which diff and which context were answered for.
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });
    const record = [...store.entries.entries()].find(([key]) =>
      key.endsWith('lastLlmRunAt'),
    )?.[1] as { diffHash: string; contextDigest: string } | undefined;
    expect(record).toBeDefined();

    // The cache holds an envelope around a value this app cannot read. The
    // claim does not call that an answer, so the run takes a claim and asks
    // the model — while it holds the claim, so that two runs cannot pay for
    // the same answer at once.
    store.entries.set(
      auditCacheKey(record?.diffHash ?? '', record?.contextDigest ?? ''),
      { value: { verdict: 'hold' }, writtenAt: Date.now() },
    );

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
      now: Date.now() + 10 * 60_000,
    });

    expect(reasoning.requests).toHaveLength(2);
    expect(reasoning.claimHeld).toEqual([true, true]);
  });

  it('judges the claim and the read of the cache with one clock', async () => {
    // The claim checks the cache with the clock of the run, and the read of
    // the cache uses the same one: one clock, so the two cannot disagree
    // about the same entry.
    const now = Date.now() + 60_000;

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
      now,
    });

    const record = [...store.entries.entries()].find(([key]) =>
      key.endsWith('lastLlmRunAt'),
    )?.[1] as { at: number } | undefined;
    expect(record?.at).toBe(now);
    expect(reasoning.requests[0]?.now).toBe(now);
  });

  it('does not ask the model when the claim saw an answer the read does not find', async () => {
    // The claim says the pull request was already audited, and this run took
    // no claim. A run that asks the model always holds a claim, so this one
    // may not ask: the answer the claim saw is not there any more, and the
    // run says so instead of spending a credit.
    claims.mode = 'already-audited';
    reasoning.cache.read = 'missing';

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_ANSWER_NOT_CACHED,
    );
  });

  it('reads the cache with the clock of the run when it holds no claim', async () => {
    claims.mode = 'already-audited';
    const now = Date.now() + 60_000;

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
      now,
    });

    expect(reasoning.cache.reads[0]?.now).toBe(now);
  });

  it('says that the cache could not be read, and asks nothing', async () => {
    claims.mode = 'already-audited';
    reasoning.cache.read = 'unreadable';

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CACHE_UNREADABLE,
    );
  });
});

describe('a store that refuses the write', () => {
  it('says that the store could not be read, and releases the claim it took', async () => {
    // The claim is taken and the record of it cannot be written: the run
    // never learns that it holds a claim, so the store that took it releases
    // it again — or the pull request would stay locked out of the model
    // until the claim goes cold.
    store.refuse = prLastLlmRunAtKey('repo-uuid', 2);

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_STORE_UNREADABLE,
    );
    expect(store.entries.has(prClaimKey('repo-uuid', 2))).toBe(false);
    // The run does not know what the store remembers, and it does not spend
    // a credit as if it did.
    expect(reasoning.requests).toHaveLength(0);
  });

  it('says that the store could not be read, and writes no state', async () => {
    // The store refuses the state of the pull request: the check reached its
    // verdict, and the verdict is not in the store.
    store.refuse = prStateKey('repo-uuid', 2);

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_STORE_UNREADABLE,
    );
    expect(result.written).toBe(false);
    expect(writtenState()).toBeNull();
  });
});

describe('the context the model is asked about', () => {
  it('fits the budget of the call, even when the packer left something out', async () => {
    // A diff far larger than the budget of one call: the packer compacts it
    // and writes a note about what it left out. The note is part of the
    // message, so the message has to fit all the same.
    const files = 20;
    const lines = 120;
    const parts: string[] = [];
    for (let file = 0; file < files; file += 1) {
      parts.push(`diff --git a/src/big/file${file}.ts b/src/big/file${file}.ts`);
      parts.push(`--- a/src/big/file${file}.ts`);
      parts.push(`+++ b/src/big/file${file}.ts`);
      parts.push(`@@ -1,1 +1,${lines + 1} @@`);
      parts.push(' a context line');
      for (let line = 0; line < lines; line += 1) {
        parts.push(`+an added line ${line}`);
      }
    }
    clients.diff = { ok: true, value: parts.join('\n'), status: 200 };
    clients.diffstat = {
      ok: true,
      value: {
        files: Array.from({ length: files }, (_unused, file) => ({
          path: `src/big/file${file}.ts`,
          status: 'modified' as const,
          linesAdded: lines,
          linesRemoved: 0,
        })),
        complete: true,
      },
      status: 200,
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const prompt = reasoning.requests[0]?.prompt.user ?? '';
    expect(prompt.length).toBeGreaterThan(0);
    expect(estimateTokens(prompt)).toBeLessThanOrEqual(auditUserMessageBudget());
  });

  it('asks the model about the decisions that were written down', async () => {
    clients.links = {
      ok: true,
      value: {
        links: [
          { url: 'https://pranata.atlassian.net/wiki/spaces/OPS/pages/7/Export+decisions' },
        ],
        complete: true,
      },
      status: 200,
    };
    clients.page = {
      ok: true,
      value: {
        id: '7',
        title: 'Export decisions',
        body: {
          storage: {
            value: '<h1>Export rules</h1><p>The invoice is written in the timezone of the user.</p>',
          },
        },
      },
      status: 200,
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const prompt = reasoning.requests[0]?.prompt.user ?? '';
    expect(prompt).toContain('### Decisions written down');
    expect(prompt).toContain('The invoice is written in the timezone of the user.');
  });

  it('cuts the comments of the ticket at the moment the pull request was created', async () => {
    clients.pullRequest = {
      ok: true,
      value: {
        id: 2,
        title: 'PROJ-114 export the invoice timezone',
        description: '',
        sourceBranch: 'feature/PROJ-114-export',
        destinationBranch: 'main',
        headCommit: 'abc1234',
        createdOn: '2026-11-20T10:00:00Z',
      },
      status: 200,
    };
    clients.comments = {
      ok: true,
      value: {
        comments: [
          {
            id: '1',
            created: '2026-11-19T10:00:00Z',
            body: 'An old note about the old design.',
            author: { displayName: 'Ada' },
          },
          {
            id: '2',
            created: '2026-11-21T10:00:00Z',
            body: 'A note about the new design.',
            author: { displayName: 'Ada' },
          },
        ],
        complete: true,
      },
      status: 200,
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const prompt = reasoning.requests[0]?.prompt.user ?? '';
    expect(prompt).toContain('A note about the new design.');
    expect(prompt).not.toContain('An old note about the old design.');
  });

  it('says that the comments of the ticket could not be read', async () => {
    clients.comments = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_COMMENTS_UNREADABLE,
    );
    // The model is not asked about a context that is only half there.
    expect(reasoning.requests).toHaveLength(0);
  });

  it('says that the links of the ticket could not be read', async () => {
    clients.links = { ok: true, value: { links: [], complete: false }, status: 200 };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_LINKS_UNREADABLE,
    );
    expect(reasoning.requests).toHaveLength(0);
  });

  it('says that the decision page could not be read when the site of the ticket could not be named', async () => {
    // The site of the ticket could not be named, so no link may be read as a
    // page of it: the page the decisions were written down on is not known.
    clients.issue = {
      ok: true,
      value: {
        issue: { key: 'PROJ-114', fields: { summary: 'Export the invoice' } },
        refusedCriteriaFields: [],
        unreadableCriteriaFields: [],
        unreadableFields: [],
        siteHost: null,
      },
      status: 200,
    };
    clients.links = {
      ok: true,
      value: {
        links: [{ url: 'https://pranata.atlassian.net/wiki/spaces/OPS/pages/7/Export+decisions' }],
        complete: true,
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_DECISION_PAGE_UNREADABLE,
    );
    expect(reasoning.requests).toHaveLength(0);
  });

  it('says that the acceptance criteria could not be read', async () => {
    clients.issue = {
      ok: true,
      value: {
        issue: { key: 'PROJ-114', fields: { summary: 'Export the invoice' } },
        refusedCriteriaFields: ['customfield_10111'],
        unreadableCriteriaFields: [],
        unreadableFields: [],
        siteHost: 'pranata.atlassian.net',
      },
      status: 200,
    };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CRITERIA_UNREADABLE,
    );
    expect(reasoning.requests).toHaveLength(0);
  });

  it('does not ask the model about a diff it could not read', async () => {
    clients.diff = { ok: true, value: 'this is not a diff at all', status: 200 };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The model was not asked, so the advisory part could not answer and the
    // deterministic part still could: the run says what it could check.
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CHANGES_UNREADABLE,
    );
    expect(reasoning.requests).toHaveLength(0);
  });
});

describe('what the check writes', () => {
  it('does not write the state again when the store already says it', async () => {
    // A check that failed holds the pull request whatever the model says, so
    // the second run reaches the same verdict without asking anything.
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
      status: 200,
    };

    const first = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });
    expect(first.status).toBe('NEEDS_FIX');
    expect(first.written).toBe(true);

    const second = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(second.status).toBe('NEEDS_FIX');
    expect(second.written).toBe(false);
  });

  it('indexes the pull request even when it could not be read', async () => {
    clients.pullRequest = { ok: false, failure: { code: 'not_found', status: 404 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBeNull();
    expect(store.entries.has('openpr:repo-uuid:2')).toBe(true);
  });
});

describe('a run a person asked for', () => {
  it('writes the state and does not index the pull request', async () => {
    // The index of the open pull requests is written by events alone: a
    // panel that renders is not an event, and a press is not an event
    // either.
    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: pressScope({ payload: { panelAction: 'runCheck' } }),
    });

    expect(result.status).toBe('READY_FOR_LEAD');
    expect(result.written).toBe(true);
    expect(store.entries.has('openpr:repo-uuid:2')).toBe(false);
    expect(store.entries.has(prStateKey('repo-uuid', 2))).toBe(true);
  });

  it('releases the claim it took', async () => {
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: pressScope({ payload: { panelAction: 'runCheck' } }),
    });

    // The claim is released by the run that took it: a pull request that
    // stays locked out of the model until the claim goes cold would be a
    // pull request nobody may check.
    expect(store.entries.has(prClaimKey('repo-uuid', 2))).toBe(false);
  });

  it('says that the model is held when a run is in flight', async () => {
    // A press that arrives while a run is asking the model is told that the
    // run is held: taking the claim would leave that run asking without
    // holding one, and two runs would pay for one answer.
    store.entries.set(prClaimKey('repo-uuid', 2), {
      id: 'the-run-in-flight',
      at: Date.now(),
      diffHash: null,
      contextDigest: null,
    });

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: pressScope({ payload: { panelAction: 'runCheck' } }),
      bypassCooldown: true,
    });

    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_MODEL_HELD,
    );
    // The model was not asked: the press was held before it could ask.
    expect(reasoning.requests).toHaveLength(0);
  });
});

describe('the brief in the description of the pull request', () => {
  /** The criteria the brief carries. */
  const CRITERIA = ['The export writes the timezone of the request.'];

  /** The brief the site app compiles and a person pastes into the description. */
  const BRIEF = formatPrBrief({
    issueKey: 'PROJ-114',
    acceptanceCriteria: CRITERIA,
    rules: [{ title: 'Payments Architecture', text: 'Never place the conversion in controllers.' }],
    compiledAt: '2026-12-05T07:30:00.000Z',
  });

  /** The pull request of every test of this block carries the brief. */
  function withBrief(description: string = BRIEF): void {
    withDescription(description);
  }

  /** The pull request of a run, with the description it carries. */
  function withDescription(description: string): void {
    clients.pullRequest = {
      ok: true,
      value: {
        id: 2,
        title: 'PROJ-114 export the invoice timezone',
        description,
        sourceBranch: 'feature/PROJ-114-export',
        destinationBranch: 'main',
        headCommit: 'abc1234',
      },
      status: 200,
    };
  }

  it('names the shape of a description that carries no brief', async () => {
    // The run says that the description carries no brief, and the log says
    // what that text looks like: the person who wrote the description sees
    // something the app cannot read, and only the text tells the two apart.
    withDescription(['<h2>Crit</h2>', '- one', '## Notes'].join('\n'));

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(warned.join('\n')).toContain(
      'pranata: the description of repo-uuid#2 carries no brief: 28 characters in 3 lines, headings: 1, items: 1, markup: yes; it begins: "<h2>Crit</h2>\\u000a- one\\u000a## Notes"',
    );
  });

  it('says nothing about the description of a run that carries a brief', async () => {
    // A description that carries a brief is read as one, and there is nothing
    // to describe.
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(warned.join('\n')).not.toContain('carries no brief');
  });

  it('keeps the line about a description one line', async () => {
    // A description that carries newlines must not break the line of the log
    // into several: the newline of the text is shown as what it is.
    withDescription(['first', 'second'].join('\n'));

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const line = warned.find((entry) => entry.includes('carries no brief')) ?? '';
    expect(line).not.toContain('\n');
    expect(line).toContain('\\u000a');
  });

  it('shows the characters of a description that a terminal hides', async () => {
    // A zero-width space is invisible in the box of the person who wrote the
    // description and in the log, and the heading it is in is not the heading
    // the reader reads. The line shows it, so that a reader of the log sees
    // why the description carries no brief.
    withDescription('## Acceptance\u200b Criteria\n- [ ] the export writes the timezone\n');

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(warned.join('\n')).toContain('\\u200b');
  });

  it('shows no more than eighty characters of a description', async () => {
    // The bound is on the text that is **shown**: an escaped character is six
    // characters long, and a description of invisible characters would
    // otherwise fill the log with a line of six times the bound. The escape is
    // never cut in half — a half escape would say something the text does not.
    withDescription('\u200b'.repeat(40));

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const line = warned.find((entry) => entry.includes('carries no brief')) ?? '';
    const shown = /it begins: "(.*)"$/.exec(line)?.[1] ?? '';
    expect(shown.length).toBeLessThanOrEqual(80);
    expect(shown).toBe('\\u200b'.repeat(13));
    // The escape is whole: a half escape would say something the text does not.
    expect(shown).not.toMatch(/\\u[0-9a-f]{0,3}$/);
  });

  it('asks the model about the criteria of the brief', async () => {
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(1);
    expect(reasoning.requests[0]?.prompt.user).toContain(CRITERIA[0]);
    expect(reasoning.requests[0]?.prompt.user).toContain('Payments Architecture');
  });

  it('does not read the ticket when the description carries a brief', async () => {
    // The app may not read Jira at all, and a read that cannot succeed costs
    // a round trip and says nothing.
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(clients.issueReads).toBe(0);
  });

  it('feeds the history of the bugs the brief carries into the ranking', async () => {
    // The brief carries the history of the bugs of another app, and the
    // ranking is where the weight of a file comes from: a file that carried
    // bugs before is read before the file that did not.
    briefs.bugHistory = [
      { path: 'src/export/report.ts', bugCount: 3, lastBugAt: '2026-12-01T00:00:00.000Z' },
    ];
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const calls = vi.mocked(rankByRisk).mock.calls;
    const last = calls[calls.length - 1];
    expect(last?.[0].bugHistory).toContainEqual({
      path: 'src/export/report.ts',
      bugCount: 3,
      lastBugAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('keys the audit by the diff and the whole contract of the brief', async () => {
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const record = store.entries.get(prLastLlmRunAtKey('repo-uuid', 2)) as {
      diffHash: string;
      contextDigest: string;
    };
    // The contract of the brief is more than its criteria: the decisions
    // written down behind them and what the ticket says is out of scope are
    // part of the question, and the answer of a question that changed may
    // not be served from the cache of the answer to the older one.
    expect(record.contextDigest).not.toBe(criteriaDigest(CRITERIA));
    expect(reasoning.requests[0]?.contextDigest).toBe(record.contextDigest);
  });

  it('answers the question again when what is out of scope changed', async () => {
    withBrief();
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });
    const before = reasoning.requests[0]?.contextDigest;

    store.entries.clear();
    reasoning.requests.length = 0;
    withBrief(
      formatPrBrief({
        issueKey: 'PROJ-114',
        acceptanceCriteria: CRITERIA,
        rules: [{ title: 'Payments Architecture', text: 'Never place the conversion in controllers.' }],
        outOfScope: ['Do not refactor the PDF renderer in this change.'],
        compiledAt: '2026-12-05T07:30:00.000Z',
      }),
    );
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests[0]?.contextDigest).not.toBe(before);
  });

  it('asks the model what is out of scope, so it does not judge it', async () => {
    withBrief(
      formatPrBrief({
        issueKey: 'PROJ-114',
        acceptanceCriteria: CRITERIA,
        rules: [],
        outOfScope: ['Do not refactor the PDF renderer in this change.'],
        compiledAt: '2026-12-05T07:30:00.000Z',
      }),
    );

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests[0]?.prompt.user).toContain('### Out of scope');
    expect(reasoning.requests[0]?.prompt.user).toContain(
      'Do not refactor the PDF renderer in this change.',
    );
  });

  it('clears a pull request whose criteria the brief covers', async () => {
    withBrief();

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('READY_FOR_LEAD');
    expect(writtenState()?.status).toBe('READY_FOR_LEAD');
  });

  it('audits a section a person wrote by hand', async () => {
    withBrief('## Acceptance Criteria\n- [ ] The export writes the timezone of the request.');

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(1);
    expect(reasoning.requests[0]?.prompt.user).toContain(
      'The export writes the timezone of the request.',
    );
  });

  it('keeps the brief the pull request was opened with', async () => {
    // The drift of the requirements is measured against the brief of the
    // open: the check that finds the brief is the one that keeps it, and
    // the drift reads it later.
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const snapshot = store.entries.get('pr:repo-uuid:2:briefAtOpen') as {
      digest: string;
      criteria: string[];
      compiledAt: string | null;
    };
    expect(snapshot.criteria).toEqual(CRITERIA);
    expect(snapshot.digest).toBe(criteriaDigest(CRITERIA));
    expect(snapshot.compiledAt).toBe('2026-12-05T07:30:00.000Z');
  });

  it('keeps the changed files of the pull request', async () => {
    // The reading guide of a pull request is ranked over the files that
    // changed, so the check keeps the list for the Lead to read.
    withBrief();

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    const files = store.entries.get('pr:repo-uuid:2:diffstat') as {
      path: string;
    }[];
    expect(files.map((file) => file.path)).toContain('src/export/report.ts');
  });

  it('asks nothing when the description carries no brief and no ticket', async () => {
    // The app may not read the ticket, and there is no brief: there are no
    // criteria to audit the diff against, and the model is not asked.
    clients.issue = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_NO_BRIEF,
    );
  });

  it('says that the criteria could not be read when the model could not answer', async () => {
    withBrief();
    reasoning.answer = { kind: 'unreachable', reason: 'the model could not be reached' };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBe('CHECKED_WITH_GAPS');
    expect(result.degradations.length).toBeGreaterThan(0);
  });
});

describe('the trace of the check', () => {
  it('names the pull request and the verdict it reached', async () => {
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // One line per run, and the line says what the run decided.
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('pranata: check of repo-uuid#2');
    expect(said[0]).toContain('READY_FOR_LEAD');
  });

  it('carries the duration the run measured', async () => {
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    // The number the line carries is the one the app measured itself, and it
    // is the only number in the line.
    expect(said[0]).toMatch(/; in \d+ ms$/);
  });

  it('names the reason the tree of the repository could not be listed', async () => {
    // The listing failed with a status the platform answered: the sentence of
    // the degradation is the same for every cause, so the log has to name it.
    clients.tree = { ok: false, failure: { code: 'forbidden', status: 403 } };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(warned.join('\n')).toContain('the tree of repo-uuid could not be listed: forbidden (status 403)');
  });

  it('names the directories of a tree that was read in part', async () => {
    clients.tree = {
      ok: true,
      value: { paths: ['src/billing/invoice.ts'], complete: false, unreadDirectories: ['src/legacy'] },
      status: 200,
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(warned.join('\n')).toContain('the tree of repo-uuid was read in part: src/legacy');
  });

  it('says that a run that reached no verdict reached none', async () => {
    // The changes could not be read: the run decides nothing and writes
    // nothing, and the line says so. Nothing in the state store could tell
    // this run apart from a run that never happened.
    clients.diffstat = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const result = await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(result.status).toBeNull();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('no verdict');
    expect(said[0]).toContain(REASON_CHANGES_UNREADABLE);
  });

  it('names the checks that degraded and the reason they gave', async () => {
    // The list of the changed files is a part of the whole: the check that
    // looks for the test of a changed file could not conclude, and the line
    // names it and the reason it gave.
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: false,
      },
      status: 200,
    };

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(said).toHaveLength(1);
    expect(said[0]).toContain('test-evidence');
    expect(said[0]).toContain(REASON_CHANGES_UNREADABLE);
  });

  it('says that the audit answered from the cache', async () => {
    // The claim says the pull request was already audited: the run holds no
    // claim and reads the cache, and the line says that the model was not
    // asked.
    claims.mode = 'already-audited';

    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(0);
    expect(said[0]).toContain('audit: from the cache');
  });

  it('says that the audit ran the model', async () => {
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(reasoning.requests).toHaveLength(1);
    expect(said[0]).toContain('audit: from the model');
  });

  it('says nothing about credits', async () => {
    // The app cannot observe a credit: the AI meters are the only source of
    // truth for credits, and they live in the console. A duration is
    // different — the app measures that one itself, and the line carries it.
    await runCheck({
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
    });

    expect(said[0]).not.toMatch(/credit/i);
  });
});

describe('the clearance of a pull request', () => {
  /**
   * The pull request of every test of this block.
   *
   * The run is made at the same moment every time and ignores the cooldown
   * of the burst of pushes, so that two runs of the same pull request reach
   * the same verdict: the second one writes no state, and there is no
   * transition to write a clearance for.
   */
  function pullRequest(): {
    repository: { uuid: string };
    pr: { repoUuid: string; prId: number };
    scope: WriteScope;
    now: number;
    bypassCooldown: boolean;
  } {
    return {
      repository: { uuid: 'repo-uuid' },
      pr: { repoUuid: 'repo-uuid', prId: 2 },
      scope: scope(),
      now: 1_800_000_000_000,
      bypassCooldown: true,
    };
  }

  it('is written when the state of the pull request changed', async () => {
    await runCheck(pullRequest());

    expect(clearance.calls).toHaveLength(1);
    expect(clearance.calls[0]?.prId).toBe(2);
    expect(clearance.calls[0]?.input.status).toBe('READY_FOR_LEAD');
  });

  it('is not written when the state of the pull request did not change', async () => {
    await runCheck(pullRequest());
    await runCheck(pullRequest());

    // The second run wrote no state, so there is no transition and nothing
    // to say: a comment that says the same thing again is noise.
    expect(clearance.calls).toHaveLength(1);
  });

  it('says what holds a pull request that is held', async () => {
    clients.diffstat = {
      ok: true,
      value: {
        files: [{ path: 'src/export/report.ts', status: 'modified', linesAdded: 1, linesRemoved: 0 }],
        complete: true,
      },
      status: 200,
    };

    await runCheck(pullRequest());

    expect(clearance.calls[0]?.input.status).toBe('NEEDS_FIX');
    expect(clearance.calls[0]?.input.blockers.length).toBeGreaterThan(0);
  });

  it('carries the criteria the diff was checked against', async () => {
    await runCheck(pullRequest());

    expect(clearance.calls[0]?.input.criteria).toEqual([
      'The export writes one file per invoice.',
    ]);
  });

  it('carries the criteria of the brief when the model could not be reached', async () => {
    // The model was not reached and the run could not tell what the diff
    // covers. The contract is still known — the brief carries it, and it was
    // read before the model was asked — so the scorecard shows the criteria
    // unticked rather than not at all.
    reasoning.fails = true;
    clients.pullRequest = {
      ok: true,
      value: {
        id: 2,
        title: 'PROJ-114 export the invoice timezone',
        description: formatPrBrief({
          issueKey: 'PROJ-114',
          acceptanceCriteria: ['The export writes one file per invoice.'],
          rules: [],
          compiledAt: '2026-12-05T07:30:00.000Z',
        }),
        sourceBranch: 'feature/PROJ-114-export',
        destinationBranch: 'main',
        headCommit: 'abc1234',
      },
      status: 200,
    };

    await runCheck(pullRequest());

    expect(clearance.calls[0]?.input.status).toBe('CHECKED_WITH_GAPS');
    expect(clearance.calls[0]?.input.criteria).toEqual([
      'The export writes one file per invoice.',
    ]);
  });

  it('carries the files that carried bugs, whether the brief says so or the database does', async () => {
    // The brief carries the history of another app, and the database carries
    // the history of this one. Both are the history of the same files, and
    // the ranking counts the bugs of both.
    briefs.bugHistory = [
      { path: 'src/export/report.ts', bugCount: 3, lastBugAt: '2026-12-01T00:00:00.000Z' },
    ];
    history.entries = [
      { path: 'src/export/report.test.ts', bugCount: 1, lastBugAt: '2026-12-02T00:00:00.000Z' },
    ];
    clients.pullRequest = {
      ok: true,
      value: {
        id: 2,
        title: 'PROJ-114 export the invoice timezone',
        description: formatPrBrief({
          issueKey: 'PROJ-114',
          acceptanceCriteria: ['The export writes one file per invoice.'],
          rules: [],
          compiledAt: '2026-12-05T07:30:00.000Z',
        }),
        sourceBranch: 'feature/PROJ-114-export',
        destinationBranch: 'main',
        headCommit: 'abc1234',
      },
      status: 200,
    };

    await runCheck(pullRequest());

    expect(clearance.calls[0]?.input.bugHistory).toEqual([
      { path: 'src/export/report.ts', bugCount: 3 },
      { path: 'src/export/report.test.ts', bugCount: 1 },
    ]);
  });
});
