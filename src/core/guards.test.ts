import { describe, expect, it } from 'vitest';
import {
  isChangedFile,
  isCheckFinding,
  isCheckOutcome,
  isCheckResult,
  isCheckVerdict,
  isDegradation,
  isHeuristicFinding,
  isHeuristicOutcome,
  isHeuristicResult,
  isPrRef,
  isPullRequestStatus,
  isSentence,
  toChangedFileStatus,
} from './guards';
import { PULL_REQUEST_STATUSES } from './types';

const ROVO_UNAVAILABLE = "Couldn't check this one — Rovo isn't enabled on this site.";

describe('isPrRef', () => {
  it('accepts a repository and a number', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 42 })).toBe(true);
  });

  it('refuses a value that is not an object', () => {
    expect(isPrRef(null)).toBe(false);
    expect(isPrRef(undefined)).toBe(false);
    expect(isPrRef('repo-uuid')).toBe(false);
    expect(isPrRef(42)).toBe(false);
  });

  it('refuses an empty repository UUID', () => {
    expect(isPrRef({ repoUuid: '', prId: 42 })).toBe(false);
  });

  it('refuses a repository UUID that is still in braces', () => {
    // Bitbucket hands the UUID over braced and the boundary unwraps it once;
    // a braced UUID that reaches the domain was not unwrapped where it
    // should have been, and Forge storage would reject it.
    expect(isPrRef({ repoUuid: '{repo-uuid}', prId: 42 })).toBe(false);
    expect(isPrRef({ repoUuid: '{repo-uuid', prId: 42 })).toBe(false);
  });

  it('refuses a pull request number that is not a positive whole number', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 0 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: -1 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: 4.5 })).toBe(false);
    expect(isPrRef({ repoUuid: 'repo-uuid', prId: '42' })).toBe(false);
  });

  it('refuses a value that is missing one half of the reference', () => {
    expect(isPrRef({ repoUuid: 'repo-uuid' })).toBe(false);
    expect(isPrRef({ prId: 42 })).toBe(false);
  });
});

describe('isChangedFile', () => {
  it('accepts a path, a status and two line counts', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: 4, linesRemoved: 1 }),
    ).toBe(true);
  });

  it('accepts the status the app uses for a status it does not model', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'unknown', linesAdded: 0, linesRemoved: 0 }),
    ).toBe(true);
  });

  it('refuses a status that is not one of the words the app knows', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'copied', linesAdded: 1, linesRemoved: 0 }),
    ).toBe(false);
  });

  it('refuses an empty path', () => {
    expect(isChangedFile({ path: '', status: 'modified', linesAdded: 1, linesRemoved: 0 })).toBe(false);
  });

  it('refuses line counts that are not whole numbers', () => {
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: 1.5, linesRemoved: 0 }),
    ).toBe(false);
    expect(
      isChangedFile({ path: 'src/summary.js', status: 'modified', linesAdded: -1, linesRemoved: 0 }),
    ).toBe(false);
  });

  it('refuses a value that is not an object', () => {
    expect(isChangedFile(null)).toBe(false);
    expect(isChangedFile('src/summary.js')).toBe(false);
  });
});

describe('toChangedFileStatus', () => {
  it('keeps a status the app models', () => {
    expect(toChangedFileStatus('added')).toBe('added');
    expect(toChangedFileStatus('modified')).toBe('modified');
    expect(toChangedFileStatus('removed')).toBe('removed');
    expect(toChangedFileStatus('renamed')).toBe('renamed');
    expect(toChangedFileStatus('unknown')).toBe('unknown');
  });

  it('maps a status the app does not model to unknown', () => {
    expect(toChangedFileStatus('copied')).toBe('unknown');
    expect(toChangedFileStatus('')).toBe('unknown');
  });
});

describe('isCheckOutcome', () => {
  it('accepts the four outcomes', () => {
    expect(isCheckOutcome('pass')).toBe(true);
    expect(isCheckOutcome('fail')).toBe(true);
    expect(isCheckOutcome('unknown')).toBe(true);
    expect(isCheckOutcome('skipped')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isCheckOutcome('flagged')).toBe(false);
    expect(isCheckOutcome('clean')).toBe(false);
    expect(isCheckOutcome('')).toBe(false);
    expect(isCheckOutcome(undefined)).toBe(false);
  });
});

describe('isSentence', () => {
  it('accepts a sentence a person reads', () => {
    expect(isSentence('Holding')).toBe(true);
    expect(isSentence('No test file changed.')).toBe(true);
  });

  it('refuses a text that says nothing', () => {
    // A sentence that is empty or only spaces is an empty box on the
    // screen, and the failure this project cares about most is a box that
    // reached the screen with nothing in it.
    expect(isSentence('')).toBe(false);
    expect(isSentence('   ')).toBe(false);
    expect(isSentence(undefined)).toBe(false);
    expect(isSentence(null)).toBe(false);
    expect(isSentence(42)).toBe(false);
  });
});

describe('isPullRequestStatus', () => {
  it('accepts every status of a pull request', () => {
    for (const status of PULL_REQUEST_STATUSES) {
      expect(isPullRequestStatus(status)).toBe(true);
    }
  });

  it('refuses anything else', () => {
    expect(isPullRequestStatus('READY')).toBe(false);
    expect(isPullRequestStatus('')).toBe(false);
    expect(isPullRequestStatus(undefined)).toBe(false);
    expect(isPullRequestStatus(null)).toBe(false);
    expect(isPullRequestStatus(42)).toBe(false);
  });
});

describe('isHeuristicOutcome', () => {
  it('accepts the three outcomes of a heuristic', () => {
    expect(isHeuristicOutcome('clean')).toBe(true);
    expect(isHeuristicOutcome('flagged')).toBe(true);
    expect(isHeuristicOutcome('unknown')).toBe(true);
  });

  it('refuses the outcomes of a deterministic check', () => {
    expect(isHeuristicOutcome('pass')).toBe(false);
    expect(isHeuristicOutcome('fail')).toBe(false);
  });
});

describe('isDegradation', () => {
  it('accepts a status and a reason', () => {
    expect(isDegradation({ status: 'unknown', reason: ROVO_UNAVAILABLE })).toBe(true);
    expect(isDegradation({ status: 'skipped', reason: 'There is no Confluence on this site.' })).toBe(
      true,
    );
  });

  it('refuses a degradation without a reason', () => {
    expect(isDegradation({ status: 'unknown', reason: '' })).toBe(false);
    expect(isDegradation({ status: 'unknown', reason: '   ' })).toBe(false);
    expect(isDegradation({ status: 'unknown' })).toBe(false);
  });

  it('refuses a status that is not a degradation', () => {
    expect(isDegradation({ status: 'pass', reason: 'Everything passed.' })).toBe(false);
  });
});

describe('isCheckFinding', () => {
  it('accepts a finding that names what it is about', () => {
    expect(
      isCheckFinding({
        kind: 'missing-test',
        blocking: true,
        changedFiles: ['src/summary.js'],
        message: 'No test file changed alongside `src/summary.js`.',
      }),
    ).toBe(true);
  });

  it('accepts a finding that names its ticket', () => {
    expect(
      isCheckFinding({
        kind: 'criterion-uncovered',
        blocking: true,
        changedFiles: [],
        message: "Nothing in this diff addresses 'export respects the user's timezone'.",
        issueKey: 'PROJ-114',
      }),
    ).toBe(true);
  });

  it('refuses a finding without a message or a kind', () => {
    expect(
      isCheckFinding({ kind: 'missing-test', blocking: true, changedFiles: [], message: '' }),
    ).toBe(false);
    expect(
      isCheckFinding({ kind: '', blocking: true, changedFiles: [], message: 'Something.' }),
    ).toBe(false);
  });

  it('refuses a finding whose changed files are not strings', () => {
    expect(
      isCheckFinding({ kind: 'missing-test', blocking: true, changedFiles: [42], message: 'x' }),
    ).toBe(false);
  });
});

describe('isHeuristicFinding', () => {
  it('accepts a finding that never blocks a merge', () => {
    expect(
      isHeuristicFinding({
        kind: 'mixed-intent-title',
        blocking: false,
        changedFiles: [],
        message: 'This PR looks like a bugfix *and* a refactor.',
      }),
    ).toBe(true);
  });

  it('refuses a finding that says it blocks a merge', () => {
    expect(
      isHeuristicFinding({
        kind: 'mixed-intent-title',
        blocking: true,
        changedFiles: [],
        message: 'This PR looks like a bugfix *and* a refactor.',
      }),
    ).toBe(false);
  });
});

describe('isCheckResult', () => {
  it('accepts what a deterministic check concluded', () => {
    expect(
      isCheckResult({
        check: 'test-evidence',
        outcome: 'pass',
        findings: [],
        degraded: null,
      }),
    ).toBe(true);
  });

  it('refuses a result without a name or with an outcome it does not know', () => {
    expect(isCheckResult({ check: '', outcome: 'pass', findings: [], degraded: null })).toBe(false);
    expect(
      isCheckResult({ check: 'test-evidence', outcome: 'flagged', findings: [], degraded: null }),
    ).toBe(false);
  });

  it('refuses a result whose degradation is not a degradation', () => {
    expect(
      isCheckResult({
        check: 'test-evidence',
        outcome: 'unknown',
        findings: [],
        degraded: { status: 'unknown' },
      }),
    ).toBe(false);
  });

  it('refuses a result that says pass and carries a degradation', () => {
    expect(
      isCheckResult({
        check: 'test-evidence',
        outcome: 'pass',
        findings: [],
        degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE },
      }),
    ).toBe(false);
  });

  it('refuses a result whose degradation disagrees with its outcome', () => {
    expect(
      isCheckResult({
        check: 'test-evidence',
        outcome: 'unknown',
        findings: [],
        degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' },
      }),
    ).toBe(false);
  });

  it('accepts a failure that carries a degradation', () => {
    expect(
      isCheckResult({
        check: 'test-evidence',
        outcome: 'fail',
        findings: [],
        degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' },
      }),
    ).toBe(true);
  });
});

describe('isHeuristicResult', () => {
  it('accepts what a heuristic concluded', () => {
    expect(
      isHeuristicResult({
        heuristic: 'mixed-intent',
        outcome: 'flagged',
        findings: [],
        degraded: null,
      }),
    ).toBe(true);
  });

  it('refuses a heuristic result that answers in the vocabulary of a check', () => {
    expect(
      isHeuristicResult({
        heuristic: 'mixed-intent',
        outcome: 'fail',
        findings: [],
        degraded: null,
      }),
    ).toBe(false);
  });

  it('refuses a heuristic result whose finding blocks a merge', () => {
    expect(
      isHeuristicResult({
        heuristic: 'mixed-intent',
        outcome: 'flagged',
        findings: [
          {
            kind: 'mixed-intent-title',
            blocking: true,
            changedFiles: [],
            message: 'This PR looks like a bugfix *and* a refactor.',
          },
        ],
        degraded: null,
      }),
    ).toBe(false);
  });
});

describe('isCheckVerdict', () => {
  const verdict = {
    pr: { repoUuid: 'repo-uuid', prId: 42 },
    checks: [{ check: 'test-evidence', outcome: 'pass', findings: [], degraded: null }],
    heuristics: [],
  };

  it('accepts a verdict', () => {
    expect(isCheckVerdict(verdict)).toBe(true);
  });

  it('refuses a verdict without a pull request', () => {
    expect(isCheckVerdict({ ...verdict, pr: undefined })).toBe(false);
    expect(isCheckVerdict({ ...verdict, pr: { repoUuid: '{repo-uuid}', prId: 42 } })).toBe(false);
  });

  it('refuses a verdict whose contributors are broken', () => {
    expect(isCheckVerdict({ ...verdict, checks: [{ check: 'test-evidence' }] })).toBe(false);
    expect(isCheckVerdict({ ...verdict, heuristics: 'none' })).toBe(false);
  });

  it('refuses a verdict whose heuristic carries a blocking finding', () => {
    expect(
      isCheckVerdict({
        ...verdict,
        heuristics: [
          {
            heuristic: 'mixed-intent',
            outcome: 'flagged',
            findings: [
              {
                kind: 'mixed-intent-title',
                blocking: true,
                changedFiles: [],
                message: 'This PR looks like a bugfix *and* a refactor.',
              },
            ],
            degraded: null,
          },
        ],
      }),
    ).toBe(false);
  });
});
