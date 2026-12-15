import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  confirmLeadAction,
  generateReadingGuide,
  proposeLeadAction,
  readLeadModal,
} from './modal';
import type { LeadModalTarget } from './modal';
import { proposeSplitOrFixPlan } from './leadActions';
import {
  REASON_MODAL_DRAFT_CHANGED,
  REASON_MODAL_NO_DRAFT,
  REASON_MODAL_NO_GUIDE,
  REASON_MODAL_NO_STATE,
} from '../../../../../src/core/decideModal';
import {
  approvePullRequest,
  postPullRequestComment,
  readPullRequest,
  readPullRequestDiff,
  readPullRequestDiffstat,
} from '../../api/bitbucket';
import { pickAcceptanceCriteriaField, readJiraComments, readJiraIssue } from '../../api/jira';
import {
  readBriefAtOpen,
  readGuideCache,
  readPrState,
  savePrState,
  writeLastDiffHash,
} from '../../../../../src/data/kvsStore';
import type { CacheRead, WriteScope } from '../../../../../src/data/kvsStore';
import { readBugHistory } from '../../../../../src/data/ownershipRepo';
import { runReadingGuide } from './readingGuide';
import { REASON_DRIFT_CRITERIA_TIME_UNKNOWN } from './requirementDrift';
import { formatPrBrief } from '../../../../../src/core/pranataBrief';

vi.mock('../../api/bitbucket', () => ({
  readPullRequest: vi.fn(),
  readPullRequestDiff: vi.fn(),
  readPullRequestDiffstat: vi.fn(),
  approvePullRequest: vi.fn(),
  postPullRequestComment: vi.fn(),
}));

vi.mock('../../api/jira', () => ({
  readJiraIssue: vi.fn(),
  readJiraComments: vi.fn(),
  pickAcceptanceCriteriaField: vi.fn(),
}));

vi.mock('../../../../../src/data/kvsStore', () => ({
  readPrState: vi.fn(),
  readGuideCache: vi.fn(),
  savePrState: vi.fn(),
  readBriefAtOpen: vi.fn(),
  writeLastDiffHash: vi.fn(),
}));

vi.mock('../../../../../src/data/ownershipRepo', () => ({
  readBugHistory: vi.fn(),
}));

// The reading guide module reaches the reasoning layer, and the reasoning
// layer needs the platform's runtime. The modal reads the guide through the
// cache, and the cache is stood for here.
vi.mock('./readingGuide', () => ({
  cachedReadingGuideParser: vi.fn(),
  runReadingGuide: vi.fn(),
}));

/** The pull request the modal is about. */
const target: LeadModalTarget = {
  pr: { repoUuid: 'repo-uuid-1', prId: 7 },
  repository: { uuid: 'repo-uuid-1' },
};

/** The scope the write happens under. */
const scope: WriteScope = { kind: 'press' };

/** The pull request, as the platform answers it. */
const pull = {
  ok: true as const,
  status: 200,
  value: {
    id: 7,
    title: 'PROJ-114 The gate holds a merge',
    destinationBranch: 'main',
    sourceBranch: 'feature/proj-114-gate',
    description: 'PROJ-114 the gate holds a merge',
    headCommit: 'abc123',
    createdOn: '2026-12-01T10:00:00.000Z',
  },
};

/** The state the check wrote. */
const state = {
  kind: 'found' as const,
  state: {
    status: 'READY_FOR_LEAD' as const,
    commitSha: 'abc123',
    decidedAt: '2026-12-01T11:00:00.000Z',
    failures: ['The missing test evidence'],
  },
};

/**
 * A guide in the cache.
 *
 * @returns the answer of the cache
 */
function guideHit(): CacheRead<unknown> {
  return {
    kind: 'hit',
    value: {
      kind: 'answered',
      guide: {
        summary: 'Read the gate first.',
        entries: [
          { path: 'src/gate.ts', lookFor: 'the hold', question: 'Does it hold?' },
        ],
      },
      droppedPaths: [],
    },
  };
}

beforeEach(() => {
  vi.mocked(readPullRequest).mockReset();
  vi.mocked(readPullRequestDiff).mockReset();
  vi.mocked(readPullRequestDiffstat).mockReset();
  vi.mocked(approvePullRequest).mockReset();
  vi.mocked(postPullRequestComment).mockReset();
  vi.mocked(readJiraIssue).mockReset();
  vi.mocked(readJiraComments).mockReset();
  vi.mocked(pickAcceptanceCriteriaField).mockReset();
  vi.mocked(readGuideCache).mockReset();
  vi.mocked(readPrState).mockReset();
  vi.mocked(savePrState).mockReset();
  vi.mocked(readBriefAtOpen).mockReset();
  vi.mocked(writeLastDiffHash).mockReset();
  vi.mocked(readBugHistory).mockReset();
  vi.mocked(runReadingGuide).mockReset();

  vi.mocked(readPullRequest).mockResolvedValue(pull);
  vi.mocked(readPullRequestDiff).mockResolvedValue({
    ok: true,
    status: 200,
    value: 'diff --git a/src/gate.ts b/src/gate.ts',
  });
  vi.mocked(readPullRequestDiffstat).mockResolvedValue({
    ok: true,
    status: 200,
    value: {
      files: [
        { path: 'src/gate.ts', status: 'modified', linesAdded: 10, linesRemoved: 2 },
      ],
      complete: true,
    },
  });
  vi.mocked(readPrState).mockResolvedValue(state);
  vi.mocked(readGuideCache).mockResolvedValue(guideHit());
  vi.mocked(readBriefAtOpen).mockResolvedValue({ kind: 'missing' });
  vi.mocked(writeLastDiffHash).mockResolvedValue({ expiryScheduled: true });
  vi.mocked(readBugHistory).mockResolvedValue([]);
  vi.mocked(runReadingGuide).mockResolvedValue({
    guide: {
      summary: 'Read the gate first.',
      entries: [{ path: 'src/gate.ts', lookFor: 'the hold', question: 'Does it hold?' }],
    },
    outcome: 'answered',
    fromCache: false,
    order: ['src/gate.ts'],
    degradations: [],
  });
  vi.mocked(readJiraIssue).mockResolvedValue({
    ok: true,
    status: 200,
    value: {
      issue: { key: 'PROJ-114', fields: { updated: '2026-12-01T12:00:00.000Z' } },
      refusedCriteriaFields: [],
      unreadableCriteriaFields: [],
      unreadableFields: [],
      siteHost: 'https://site.atlassian.net',
    },
  });
  vi.mocked(readJiraComments).mockResolvedValue({
    ok: true,
    status: 200,
    value: { comments: [], complete: true },
  });
  vi.mocked(pickAcceptanceCriteriaField).mockReturnValue(null);
  vi.mocked(approvePullRequest).mockResolvedValue({ ok: true, value: null, status: 200 });
  vi.mocked(postPullRequestComment).mockResolvedValue({ ok: true, value: null, status: 201 });
  vi.mocked(savePrState).mockResolvedValue({
    written: true,
    droppedFindings: 0,
    droppedLines: 0,
    truncatedValues: 0,
  });
});

describe('reading the modal', () => {
  it('shows the reading guide of the cache', async () => {
    const view = await readLeadModal(target);

    expect(view.stage).toBe('reading');
    expect(view.guide.kind).toBe('known');
    if (view.guide.kind !== 'known') return;
    expect(view.guide.summary).toBe('Read the gate first.');
    expect(view.guide.entries[0]?.path).toBe('src/gate.ts');
    expect(view.guide.entries[0]?.question).toBe('Does it hold?');
  });

  it('says that there is no guide when the cache has none', async () => {
    // A guide that was never written is `unknown`, and it says so: the
    // modal never asks the model for one.
    vi.mocked(readGuideCache).mockResolvedValue({ kind: 'miss' });

    const view = await readLeadModal(target);

    expect(view.guide.kind).toBe('unknown');
    if (view.guide.kind !== 'unknown') return;
    expect(view.guide.reason).toBe(REASON_MODAL_NO_GUIDE);
  });

  it('shows the state the check wrote', async () => {
    const view = await readLeadModal(target);

    expect(view.status).toBe('READY_FOR_LEAD');
    expect(view.failures).toEqual(['The missing test evidence']);
  });

  it('says that there is no check when the store holds nothing', async () => {
    vi.mocked(readPrState).mockResolvedValue({ kind: 'missing' });

    const view = await readLeadModal(target);

    expect(view.status).toBeNull();
    expect(view.sentence).toBe(REASON_MODAL_NO_STATE);
  });

  it('shows the drift the ticket shows', async () => {
    vi.mocked(readJiraComments).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        comments: [
          {
            created: '2026-12-02T09:00:00.000Z',
            body: 'A new requirement came in.',
            author: { displayName: 'Rani' },
          },
        ],
        complete: true,
      },
    });

    const view = await readLeadModal(target);

    expect(view.drift.notices).toHaveLength(1);
    expect(view.drift.notices[0]?.kind).toBe('comment-added');
  });
});

describe('writing the reading guide', () => {
  it('writes the guide and the hash of the diff it is the guide of', async () => {
    const view = await generateReadingGuide(
      target,
      scope,
      Date.parse('2026-12-02T10:00:00.000Z'),
    );

    expect(view.guide.kind).toBe('known');
    if (view.guide.kind !== 'known') return;
    expect(view.guide.summary).toBe('Read the gate first.');
    // The run is made against the hash of the **filtered** diff: the guide
    // is cached under that hash, and the pointer says which diff it is the
    // guide of.
    expect(runReadingGuide).toHaveBeenCalledWith(
      expect.objectContaining({ diffHash: expect.any(String) }),
    );
    const hash = vi.mocked(runReadingGuide).mock.calls[0]?.[0]?.diffHash;
    expect(writeLastDiffHash).toHaveBeenCalledWith(scope, 'repo-uuid-1', 7, hash);
  });

  it('says that there is no guide when the diff could not be read', async () => {
    vi.mocked(readPullRequestDiff).mockResolvedValue({
      ok: false,
      failure: { code: 'unreadable', status: null },
    });

    const view = await generateReadingGuide(target, scope);

    expect(view.guide.kind).toBe('unknown');
    expect(runReadingGuide).not.toHaveBeenCalled();
    expect(writeLastDiffHash).not.toHaveBeenCalled();
  });

  it('writes no hash when the run produced no guide', async () => {
    vi.mocked(readGuideCache).mockResolvedValue({ kind: 'miss' });
    vi.mocked(runReadingGuide).mockResolvedValue({
      guide: null,
      outcome: 'unknown',
      fromCache: false,
      order: [],
      degradations: [{ status: 'unknown', reason: REASON_MODAL_NO_GUIDE }],
    });

    const view = await generateReadingGuide(target, scope);

    expect(view.guide.kind).toBe('unknown');
    expect(writeLastDiffHash).not.toHaveBeenCalled();
  });
});

describe('the drift of the brief', () => {
  /** The brief a description carries, as the site app compiled it. */
  function briefOf(criteria: string[], compiledAt: string): string {
    return formatPrBrief({
      issueKey: 'PROJ-114',
      acceptanceCriteria: criteria,
      rules: [],
      compiledAt,
    });
  }

  it('says that the criteria drifted when the brief changed after the open', async () => {
    vi.mocked(readPullRequest).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        ...pull.value,
        description: briefOf(
          ['The gate holds a merge', 'The gate records the hold'],
          '2026-12-02T09:00:00.000Z',
        ),
      },
    });
    vi.mocked(readBriefAtOpen).mockResolvedValue({
      kind: 'found',
      brief: {
        digest: 'abcdef123456',
        criteria: ['The gate holds a merge'],
        compiledAt: '2026-12-01T09:00:00.000Z',
      },
    });

    const view = await readLeadModal(target);

    expect(view.drift.read).toBe(true);
    expect(view.drift.notices).toHaveLength(1);
    expect(view.drift.notices[0]?.kind).toBe('criteria-changed');
    // The criteria that drifted are carried as criteria, not as a sentence.
    expect(view.drift.criteria).toEqual(['The gate records the hold']);
  });

  it('seeds the lines of a split with the criteria that drifted', async () => {
    vi.mocked(readPullRequest).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        ...pull.value,
        description: briefOf(
          ['The gate holds a merge', 'The gate records the hold'],
          '2026-12-02T09:00:00.000Z',
        ),
      },
    });
    vi.mocked(readBriefAtOpen).mockResolvedValue({
      kind: 'found',
      brief: {
        digest: 'abcdef123456',
        criteria: ['The gate holds a merge'],
        compiledAt: '2026-12-01T09:00:00.000Z',
      },
    });

    const view = await proposeLeadAction({ target, intent: 'split', lines: null, owner: null });

    expect(view.draft?.lines).toEqual(['The gate records the hold']);
  });

  it('carries no criteria when the detector found no drift', async () => {
    // The brief was compiled **before** the pull request was opened: the
    // criteria the diff was written against are the criteria the brief
    // holds now, and the detector says there is no drift. The modal says
    // the same — it must not offer a split of a drift it did not find.
    vi.mocked(readPullRequest).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        ...pull.value,
        description: briefOf(
          ['The gate holds a merge', 'The gate records the hold'],
          '2026-12-01T09:00:00.000Z',
        ),
      },
    });
    vi.mocked(readBriefAtOpen).mockResolvedValue({
      kind: 'found',
      brief: {
        digest: 'abcdef123456',
        criteria: ['The gate holds a merge'],
        compiledAt: '2026-12-01T09:00:00.000Z',
      },
    });

    const view = await readLeadModal(target);

    expect(view.drift.read).toBe(true);
    expect(view.drift.notices).toEqual([]);
    expect(view.drift.criteria).toEqual([]);
  });

  it('says that it could not tell when there is no snapshot of the open', async () => {
    vi.mocked(readPullRequest).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        ...pull.value,
        description: briefOf(['The gate holds a merge'], '2026-12-02T09:00:00.000Z'),
      },
    });
    vi.mocked(readBriefAtOpen).mockResolvedValue({ kind: 'missing' });

    const view = await readLeadModal(target);

    // The drift of the criteria cannot be told without the snapshot of the
    // open, and the app says that instead of saying that there is no drift.
    expect(view.drift.read).toBe(false);
    expect(view.drift.criteria).toEqual([]);
  });

  it('says that it could not tell when the brief carries no moment of its compilation', async () => {
    // A brief that was written by hand carries no moment of its compilation:
    // the moment its criteria were written is not known, and the moment the
    // snapshot was compiled is the moment of **another** brief. The app says
    // that it could not tell, instead of saying that the criteria did not
    // drift — the two are not the same answer.
    vi.mocked(readPullRequest).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        ...pull.value,
        description: [
          '<!-- pranata:brief:v1 issue=PROJ-114 digest=abcdef123456 -->',
          '## Acceptance Criteria (PROJ-114)',
          '- The gate holds a merge',
          '- The gate records the hold',
          '<!-- /pranata:brief -->',
        ].join('\n'),
      },
    });
    vi.mocked(readBriefAtOpen).mockResolvedValue({
      kind: 'found',
      brief: {
        digest: 'abcdef123456',
        criteria: ['The gate holds a merge'],
        compiledAt: '2026-12-01T09:00:00.000Z',
      },
    });

    const view = await readLeadModal(target);

    expect(view.drift.read).toBe(false);
    expect(view.drift.reason).toBe(REASON_DRIFT_CRITERIA_TIME_UNKNOWN);
    expect(view.drift.criteria).toEqual([]);
  });
});

describe('proposing a decision', () => {
  it('writes nothing at all', async () => {
    await proposeLeadAction({ target, intent: 'split', lines: null, owner: null });

    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('shows the draft of the decision', async () => {
    const view = await proposeLeadAction({
      target,
      intent: 'split',
      lines: ['The gate holds a merge on a failing check'],
      owner: 'Rani',
    });

    expect(view.stage).toBe('draft');
    expect(view.draft?.intent).toBe('split');
    expect(view.draft?.lines).toEqual(['The gate holds a merge on a failing check']);
    expect(view.draft?.suggestedOwner).toBe('Rani');
    expect(view.draft?.comment).toContain('Follow-up');
    expect(view.draft?.proposalId).toMatch(/^[0-9a-f]{64}$/);
  });

  it('seeds the lines of a split with the drift of the ticket', async () => {
    vi.mocked(readJiraComments).mockResolvedValue({
      ok: true,
      status: 200,
      value: {
        comments: [
          {
            created: '2026-12-02T09:00:00.000Z',
            body: 'A new requirement came in.',
            author: { displayName: 'Rani' },
          },
        ],
        complete: true,
      },
    });

    const view = await proposeLeadAction({ target, intent: 'split', lines: null, owner: null });

    expect(view.draft?.lines).toHaveLength(1);
    expect(view.draft?.lines[0]).toContain('A comment on PROJ-114 was written');
  });

  it('seeds the lines of a send back with the findings of the check', async () => {
    const view = await proposeLeadAction({ target, intent: 'fix', lines: null, owner: null });

    expect(view.draft?.lines).toEqual(['The missing test evidence']);
    expect(view.draft?.title).toBeNull();
  });
});

describe('confirming a decision', () => {
  /**
   * The digest of the plan the Lead read.
   *
   * @param lines the lines of the draft
   * @returns the digest
   */
  function proposalIdOf(lines: string[]): string {
    return proposeSplitOrFixPlan({
      pr: target.pr,
      commitSha: 'abc123',
      intent: 'split',
      issueKey: 'PROJ-114',
      uncoveredCriteria: lines,
      drift: [],
      failures: ['The missing test evidence'],
      suggestedOwner: 'Rani',
    }).id;
  }

  it('refuses a draft that changed under the Lead', async () => {
    const view = await confirmLeadAction({
      target,
      intent: 'split',
      lines: ['The gate holds a merge on a failing check'],
      owner: 'Rani',
      // The digest is the one of another draft: the Lead changed the lines
      // without saving them.
      proposalId: proposalIdOf(['Something else entirely']),
      confirmed: true,
      scope,
    });

    expect(view.stage).toBe('reading');
    expect(view.sentence).toBe(REASON_MODAL_DRAFT_CHANGED);
    expect(approvePullRequest).not.toHaveBeenCalled();
    expect(postPullRequestComment).not.toHaveBeenCalled();
    expect(savePrState).not.toHaveBeenCalled();
  });

  it('refuses a confirmation that names no draft', async () => {
    const view = await confirmLeadAction({
      target,
      intent: 'split',
      lines: ['The gate holds a merge on a failing check'],
      owner: 'Rani',
      proposalId: null,
      confirmed: true,
      scope,
    });

    expect(view.sentence).toBe(REASON_MODAL_NO_DRAFT);
    expect(approvePullRequest).not.toHaveBeenCalled();
  });

  it('carries the decision out when the draft is the one the Lead read', async () => {
    const lines = ['The gate holds a merge on a failing check'];

    const view = await confirmLeadAction({
      target,
      intent: 'split',
      lines,
      owner: 'Rani',
      proposalId: proposalIdOf(lines),
      confirmed: true,
      scope,
    });

    expect(view.stage).toBe('done');
    expect(approvePullRequest).toHaveBeenCalledWith(target.repository, 7, 'user');
    expect(postPullRequestComment).toHaveBeenCalledWith(
      target.repository,
      7,
      expect.stringContaining('Follow-up'),
      'user',
    );
  });
});
