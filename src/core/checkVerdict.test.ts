import { describe, expect, it } from 'vitest';
import {
  deterministicOutcome,
  effectiveCheckOutcome,
  effectiveHeuristicOutcome,
  verdictBlocks,
  verdictDegradations,
  verdictFindings,
  verdictOutcome,
} from './checkVerdict';
import type {
  CheckFinding,
  CheckResult,
  CheckVerdict,
  HeuristicFinding,
  HeuristicResult,
  PrRef,
} from './types';

const PR: PrRef = { repoUuid: 'repo-uuid', prId: 42 };

/** The sentence the naming document fixes for an unavailable check. */
const ROVO_UNAVAILABLE = "Couldn't check this one — Rovo isn't enabled on this site.";

function finding(overrides: Partial<CheckFinding> = {}): CheckFinding {
  return {
    kind: 'missing-test',
    blocking: true,
    changedFiles: ['src/summary.js'],
    message: 'No test file changed alongside `src/summary.js`.',
    ...overrides,
  };
}

/** A heuristic finding can never be blocking — the type says so. */
function heuristicFinding(overrides: Partial<HeuristicFinding> = {}): HeuristicFinding {
  return {
    kind: 'mixed-intent-title',
    blocking: false,
    changedFiles: [],
    message: 'This PR looks like a bugfix *and* a refactor.',
    ...overrides,
  };
}

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'test-evidence',
    outcome: 'pass',
    findings: [],
    degraded: null,
    ...overrides,
  };
}

function heuristic(overrides: Partial<HeuristicResult> = {}): HeuristicResult {
  return {
    heuristic: 'mixed-intent',
    outcome: 'clean',
    findings: [],
    degraded: null,
    ...overrides,
  };
}

function verdict(overrides: Partial<CheckVerdict> = {}): CheckVerdict {
  return {
    pr: PR,
    checks: [check()],
    heuristics: [],
    ...overrides,
  };
}

describe('effectiveCheckOutcome', () => {
  it('answers what the check said when it answered', () => {
    expect(effectiveCheckOutcome(check({ outcome: 'pass' }))).toBe('pass');
    expect(effectiveCheckOutcome(check({ outcome: 'fail' }))).toBe('fail');
    expect(effectiveCheckOutcome(check({ outcome: 'skipped' }))).toBe('skipped');
    expect(effectiveCheckOutcome(check({ outcome: 'unknown' }))).toBe('unknown');
  });

  it('reads the degradation when the result says pass and carries one', () => {
    const degraded = check({
      outcome: 'pass',
      degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE },
    });
    expect(effectiveCheckOutcome(degraded)).toBe('unknown');
  });

  it('never softens a failure with a degradation attached to it', () => {
    const degraded = check({
      outcome: 'fail',
      findings: [finding()],
      degraded: { status: 'skipped', reason: 'The Confluence page is gone.' },
    });
    expect(effectiveCheckOutcome(degraded)).toBe('fail');
  });

  it('says unknown when the degradation and the outcome disagree', () => {
    const contradiction = check({
      outcome: 'skipped',
      degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE },
    });
    expect(effectiveCheckOutcome(contradiction)).toBe('unknown');

    const other = check({
      outcome: 'unknown',
      degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' },
    });
    expect(effectiveCheckOutcome(other)).toBe('unknown');
  });
});

describe('effectiveHeuristicOutcome', () => {
  it('treats a clean and a flagged heuristic the same way', () => {
    expect(effectiveHeuristicOutcome(heuristic({ outcome: 'clean' }))).toBe('pass');
    expect(effectiveHeuristicOutcome(heuristic({ outcome: 'flagged' }))).toBe('pass');
  });

  it('says unknown when the heuristic could not tell', () => {
    expect(effectiveHeuristicOutcome(heuristic({ outcome: 'unknown' }))).toBe('unknown');
  });

  it('reads the degradation when the heuristic says it is clean and carries one', () => {
    const degraded = heuristic({
      outcome: 'clean',
      degraded: { status: 'unknown', reason: 'The commit titles could not be read.' },
    });
    expect(effectiveHeuristicOutcome(degraded)).toBe('unknown');
  });
});

describe('verdictOutcome', () => {
  it('passes when every check passed', () => {
    expect(verdictOutcome(verdict())).toBe('pass');
  });

  it('fails when one check failed', () => {
    const failing = verdict({ checks: [check(), check({ outcome: 'fail', findings: [finding()] })] });
    expect(verdictOutcome(failing)).toBe('fail');
  });

  it('prefers the failure over an unknown', () => {
    const mixed = verdict({
      checks: [
        check({ outcome: 'fail', findings: [finding()] }),
        check({ outcome: 'unknown', degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE } }),
      ],
    });
    expect(verdictOutcome(mixed)).toBe('fail');
  });

  it('is unknown when a check could not answer', () => {
    const unknown = verdict({
      checks: [
        check(),
        check({ outcome: 'unknown', degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE } }),
      ],
    });
    expect(verdictOutcome(unknown)).toBe('unknown');
  });

  it('is unknown when a heuristic could not tell', () => {
    const unknown = verdict({ heuristics: [heuristic({ outcome: 'unknown' })] });
    expect(verdictOutcome(unknown)).toBe('unknown');
  });

  it('is skipped when every check did not apply', () => {
    const skipped = verdict({
      checks: [
        check({ outcome: 'skipped', degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' } }),
      ],
    });
    expect(verdictOutcome(skipped)).toBe('skipped');
  });

  it('is still skipped when a heuristic ran and every check did not apply', () => {
    const skipped = verdict({
      checks: [
        check({ outcome: 'skipped', degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' } }),
      ],
      heuristics: [heuristic({ outcome: 'clean' })],
    });
    expect(verdictOutcome(skipped)).toBe('skipped');
  });

  it('is unknown when a heuristic could not tell and every check did not apply', () => {
    const unknown = verdict({
      checks: [
        check({ outcome: 'skipped', degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' } }),
      ],
      heuristics: [heuristic({ outcome: 'unknown' })],
    });
    expect(verdictOutcome(unknown)).toBe('unknown');
  });

  it('passes when one check was skipped and the others passed', () => {
    const mixed = verdict({
      checks: [
        check(),
        check({ outcome: 'skipped', degraded: { status: 'skipped', reason: 'There is no Confluence on this site.' } }),
      ],
    });
    expect(verdictOutcome(mixed)).toBe('pass');
  });

  it('is unknown when no deterministic check ran at all', () => {
    const nothing = verdict({ checks: [] });
    expect(verdictOutcome(nothing)).toBe('unknown');
  });

  it('is unknown rather than a pass when a check that says pass is degraded', () => {
    const degraded = verdict({
      checks: [check({ outcome: 'pass', degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE } })],
    });
    expect(verdictOutcome(degraded)).toBe('unknown');
  });
});

describe('deterministicOutcome', () => {
  it('reads the deterministic checks alone', () => {
    expect(deterministicOutcome(verdict())).toBe('pass');
    expect(deterministicOutcome(verdict({ checks: [check({ outcome: 'fail' })] }))).toBe('fail');
    expect(deterministicOutcome(verdict({ checks: [check({ outcome: 'unknown' })] }))).toBe('unknown');
    expect(deterministicOutcome(verdict({ checks: [check({ outcome: 'skipped' })] }))).toBe('skipped');
  });

  it('says unknown when no deterministic check ran at all', () => {
    expect(deterministicOutcome(verdict({ checks: [] }))).toBe('unknown');
  });

  it('ignores the heuristics, however they went', () => {
    // A heuristic that could not tell holds the **whole** verdict back from
    // being a pass, but it never changes what the deterministic checks said:
    // that is what tells a verdict that is a pass from a verdict that is a
    // pass as far as the deterministic checks go.
    expect(
      deterministicOutcome(verdict({ heuristics: [heuristic({ outcome: 'unknown' })] })),
    ).toBe('pass');
    expect(deterministicOutcome(verdict({ heuristics: [heuristic()] }))).toBe('pass');
  });
});

describe('verdictFindings', () => {
  it('lists the findings of the checks first and the heuristics last', () => {
    const subject = verdict({
      checks: [check({ findings: [finding({ kind: 'missing-test' })] })],
      heuristics: [heuristic({ findings: [heuristicFinding({ kind: 'mixed-intent-title' })] })],
    });
    expect(verdictFindings(subject).map((entry) => entry.kind)).toEqual([
      'missing-test',
      'mixed-intent-title',
    ]);
  });

  it('puts the blocking findings first', () => {
    const subject = verdict({
      checks: [
        check({
          findings: [
            finding({ kind: 'note', blocking: false }),
            finding({ kind: 'missing-test' }),
          ],
        }),
      ],
      heuristics: [heuristic({ findings: [heuristicFinding({ kind: 'mixed-intent-title' })] })],
    });
    expect(verdictFindings(subject).map((entry) => entry.kind)).toEqual([
      'missing-test',
      'note',
      'mixed-intent-title',
    ]);
  });

  it('is empty when nothing was found', () => {
    expect(verdictFindings(verdict())).toEqual([]);
  });
});

describe('verdictDegradations', () => {
  it('lists the degradations of every contributor in order', () => {
    const subject = verdict({
      checks: [check({ outcome: 'unknown', degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE } })],
      heuristics: [
        heuristic({
          outcome: 'unknown',
          degraded: { status: 'unknown', reason: 'The commit titles could not be read.' },
        }),
      ],
    });
    expect(verdictDegradations(subject).map((entry) => entry.reason)).toEqual([
      ROVO_UNAVAILABLE,
      'The commit titles could not be read.',
    ]);
  });

  it('is empty when nothing degraded', () => {
    expect(verdictDegradations(verdict())).toEqual([]);
  });
});

describe('verdictBlocks', () => {
  it('holds the pull request when a check failed with a blocking finding', () => {
    const subject = verdict({ checks: [check({ outcome: 'fail', findings: [finding()] })] });
    expect(verdictBlocks(subject)).toBe(true);
  });

  it('does not hold the pull request when the failed check produced no blocking finding', () => {
    const subject = verdict({
      checks: [check({ outcome: 'fail', findings: [finding({ blocking: false })] })],
    });
    expect(verdictBlocks(subject)).toBe(false);
  });

  it('does not hold the pull request when a check could not answer', () => {
    const subject = verdict({
      checks: [check({ outcome: 'unknown', degraded: { status: 'unknown', reason: ROVO_UNAVAILABLE } })],
    });
    expect(verdictBlocks(subject)).toBe(false);
  });

  it('does not hold the pull request when a heuristic flagged', () => {
    const subject = verdict({
      heuristics: [heuristic({ outcome: 'flagged', findings: [heuristicFinding()] })],
    });
    expect(verdictBlocks(subject)).toBe(false);
  });

  it('does not hold the pull request when every check passed', () => {
    expect(verdictBlocks(verdict())).toBe(false);
  });
});
