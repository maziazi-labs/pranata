import { describe, expect, it } from 'vitest';
import { degradationOf, toCheckResult, toHeuristicResult } from './checkResults';
import { evaluateMixedIntent } from './mixedIntentHeuristic';
import { evaluateTestEvidence } from './testEvidence';

describe('degradationOf', () => {
  it('is nothing when the result answered', () => {
    expect(degradationOf('pass', [])).toBeNull();
    expect(degradationOf('fail', [])).toBeNull();
    expect(degradationOf('clean', [])).toBeNull();
    expect(degradationOf('flagged', [])).toBeNull();
  });

  it('takes the reason from the sentence the result already produced', () => {
    const findings = [
      {
        kind: 'test-coverage-unknown',
        blocking: false,
        changedFiles: ['src/summary.js'],
        message: 'Could not tell whether `src/summary.js` has a test.',
      },
    ];
    expect(degradationOf('unknown', findings)).toEqual({
      status: 'unknown',
      reason: 'Could not tell whether `src/summary.js` has a test.',
    });
    expect(degradationOf('skipped', findings)).toEqual({
      status: 'skipped',
      reason: 'Could not tell whether `src/summary.js` has a test.',
    });
  });

  it('keeps every sentence when the check could not decide about several files', () => {
    const findings = [
      {
        kind: 'test-coverage-unknown',
        blocking: false,
        changedFiles: ['src/a.js'],
        message: 'Could not tell whether `src/a.js` has a test.',
      },
      {
        kind: 'test-coverage-unknown',
        blocking: false,
        changedFiles: ['src/b.js'],
        message: 'Could not tell whether `src/b.js` has a test.',
      },
    ];
    expect(degradationOf('unknown', findings)?.reason).toBe(
      'Could not tell whether `src/a.js` has a test. Could not tell whether `src/b.js` has a test.',
    );
  });

  it('is nothing when a result that did not answer produced no sentence', () => {
    expect(degradationOf('unknown', [])).toBeNull();
    expect(
      degradationOf('unknown', [
        { kind: 'x', blocking: false, changedFiles: [], message: '   ' },
      ]),
    ).toBeNull();
  });
});

describe('toCheckResult', () => {
  it('turns a passing test-evidence result into a contribution', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js', 'tests/summary.test.js'],
    });
    const contribution = toCheckResult(result);

    expect(contribution.check).toBe('test-evidence');
    expect(contribution.outcome).toBe('pass');
    expect(contribution.degraded).toBeNull();
    expect(contribution.findings).toEqual(result.findings);
  });

  it('turns a failed test-evidence result into a contribution that holds', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: ['tests/summary.test.js'],
    });
    const contribution = toCheckResult(result);

    expect(contribution.outcome).toBe('fail');
    expect(contribution.degraded).toBeNull();
    expect(contribution.findings.some((finding) => finding.blocking)).toBe(true);
  });

  it('turns a test-evidence result that could not answer into a degradation', () => {
    const result = evaluateTestEvidence({ changedFiles: ['src/summary.js'] });
    const contribution = toCheckResult(result);

    expect(contribution.outcome).toBe('unknown');
    expect(contribution.degraded?.status).toBe('unknown');
    expect(contribution.degraded?.reason).toBe(result.findings[0]?.message);
  });

  it('turns a skipped test-evidence result into a degradation', () => {
    const result = evaluateTestEvidence({ changedFiles: ['README.md'] });
    const contribution = toCheckResult(result);

    expect(contribution.outcome).toBe('skipped');
    expect(contribution.degraded?.status).toBe('skipped');
    expect(contribution.degraded?.reason).toBe(result.findings[0]?.message);
  });
});

describe('toHeuristicResult', () => {
  it('turns a flagged mixed-intent result into an advisory contribution', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['fix: correct the total and refactor: extract the total'],
      changedFiles: ['src/summary.js'],
    });
    const contribution = toHeuristicResult(result);

    expect(contribution.heuristic).toBe('mixed-intent');
    expect(contribution.outcome).toBe('flagged');
    expect(contribution.degraded).toBeNull();
    expect(contribution.findings.every((finding) => finding.blocking === false)).toBe(true);
  });

  it('turns a mixed-intent result that could not tell into a degradation', () => {
    const result = evaluateMixedIntent({});
    const contribution = toHeuristicResult(result);

    expect(contribution.outcome).toBe('unknown');
    expect(contribution.degraded?.status).toBe('unknown');
    expect(contribution.degraded?.reason).toBe(result.findings[0]?.message);
  });
});
