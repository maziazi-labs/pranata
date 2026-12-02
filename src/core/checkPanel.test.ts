import { describe, expect, it } from 'vitest';

import { decidePanel } from './checkPanel';
import type { PanelStateRead } from './checkPanel';
import { PULL_REQUEST_STATUSES, type PullRequestStatus } from './types';

/**
 * The rules of the Check panel.
 *
 * The panel is the first surface a developer reads, so the rules are tested
 * one by one: what it says when the check is holding, what it says when the
 * check found nothing, and what it says when it could not tell.
 */

/** A read of a state that is holding the pull request. */
const holding: PanelStateRead = {
  kind: 'found',
  state: {
    status: 'NEEDS_FIX',
    commitSha: 'abc1234',
    decidedAt: '2026-12-02T10:00:00.000Z',
    failures: ['No test file changed alongside `src/billing/invoice.ts`.'],
  },
};

describe('the check panel', () => {
  it('says the check is holding when the state holds the pull request', () => {
    const decision = decidePanel(holding);

    expect(decision.outcome).toBe('fail');
    expect(decision.status).toBe('NEEDS_FIX');
    expect(decision.fixCount).toBe(1);
  });

  it('names the things to fix, in the order the state holds them', () => {
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'NEEDS_FIX',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: ['First thing to fix.', 'Second thing to fix.'],
      },
    });

    expect(decision.failures).toEqual(['First thing to fix.', 'Second thing to fix.']);
    expect(decision.fixCount).toBe(2);
  });

  it('does not count a finding that is blank', () => {
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'NEEDS_FIX',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: ['   ', '', 'Something to fix.'],
      },
    });

    expect(decision.failures).toEqual(['Something to fix.']);
    expect(decision.fixCount).toBe(1);
  });

  it('trims the spaces around a finding', () => {
    // A finding that is padded with spaces is a sentence with spaces around
    // it: it is trimmed before it is shown, and it is still counted —
    // trimming it is not the same as dropping it.
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'NEEDS_FIX',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: [' No test file changed. '],
      },
    });

    expect(decision.failures).toEqual(['No test file changed.']);
    expect(decision.fixCount).toBe(1);
  });

  it('holds a pull request whose findings are all blank, and names nothing to fix', () => {
    // Every finding is blank: there is nothing a person could act on, and
    // the hold stands — it says so, and it counts nothing.
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'NEEDS_FIX',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: ['  ', ''],
      },
    });

    expect(decision.outcome).toBe('fail');
    expect(decision.failures).toEqual([]);
    expect(decision.fixCount).toBe(0);
  });

  it('shows nothing to fix when the state cleared the pull request', () => {
    // A cleared state holds no findings to show, and the ones it may carry
    // are dropped: a pull request that was cleared has nothing to fix.
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'READY_FOR_LEAD',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: ['Something that is not to fix.'],
      },
    });

    expect(decision.outcome).toBe('pass');
    expect(decision.failures).toEqual([]);
    expect(decision.fixCount).toBe(0);
  });

  it('says the check found nothing to fix when the state cleared the pull request', () => {
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'READY_FOR_LEAD',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: [],
      },
    });

    expect(decision.outcome).toBe('pass');
    expect(decision.status).toBe('READY_FOR_LEAD');
    expect(decision.failures).toEqual([]);
    expect(decision.fixCount).toBe(0);
  });

  it('never calls a check with gaps a pass', () => {
    // The deterministic checks passed and an advisory one could not tell: the
    // check answered what it could and could not answer everything. That is
    // not a pass (R9), and it holds nothing either.
    const decision = decidePanel({
      kind: 'found',
      state: {
        status: 'CHECKED_WITH_GAPS',
        commitSha: 'abc1234',
        decidedAt: '2026-12-02T10:00:00.000Z',
        failures: [],
      },
    });

    expect(decision.outcome).toBe('unknown');
    expect(decision.status).toBe('CHECKED_WITH_GAPS');
    expect(decision.failures).toEqual([]);
    expect(decision.fixCount).toBe(0);
  });

  it('says the check decided nothing about a state that is not its own verdict', () => {
    // The state is there and it is not the check's verdict: the panel says
    // which of these it is, and it does not call it a pass.
    for (const status of ['RETURNED_FOR_FIX', 'OUTDATED_WITH_MAIN', 'MERGED'] as const) {
      const decision = decidePanel({
        kind: 'found',
        state: {
          status,
          commitSha: 'abc1234',
          decidedAt: '2026-12-02T10:00:00.000Z',
          failures: [],
        },
      });

      expect(decision.outcome, status).toBe('skipped');
      expect(decision.status, status).toBe(status);
    }
  });

  it('says the pull request was never checked when nothing is stored for it', () => {
    const decision = decidePanel({ kind: 'missing' });

    expect(decision.outcome).toBe('skipped');
    expect(decision.status).toBeNull();
    expect(decision.fixCount).toBe(0);
  });

  it('says it could not tell when the state could not be read', () => {
    for (const read of [
      { kind: 'unreadable', reason: 'the stored state is not the shape this module writes' },
      { kind: 'unavailable', reason: 'the store did not answer in time' },
    ] as const) {
      const decision = decidePanel(read);

      expect(decision.outcome).toBe('unknown');
      expect(decision.status).toBeNull();
      expect(decision.fixCount).toBe(0);
    }
  });

  it('never calls a pull request nobody checked a pass', () => {
    // The rule the whole vocabulary rests on: a check nobody performed is
    // not a check that passed.
    for (const read of [
      { kind: 'missing' },
      { kind: 'unreadable', reason: 'not the shape' },
      { kind: 'unavailable', reason: 'no answer' },
    ] as const) {
      expect(decidePanel(read).outcome).not.toBe('pass');
    }
  });

  it('decides about every status the app knows', () => {
    // The switch in the rules names every status of the vocabulary, and this
    // test holds it to that: a status that is added to the list without a
    // rule is a failure here rather than a silent fall-through.
    const statuses: PullRequestStatus[] = [...PULL_REQUEST_STATUSES];
    expect(statuses.length).toBeGreaterThan(0);

    for (const status of statuses) {
      const decision = decidePanel({
        kind: 'found',
        state: {
          status,
          commitSha: 'abc1234',
          decidedAt: '2026-12-02T10:00:00.000Z',
          failures: [],
        },
      });

      expect(decision.status, status).toBe(status);
      expect(['pass', 'fail', 'unknown', 'skipped'], status).toContain(decision.outcome);
    }
  });
});
