import { describe, expect, it } from 'vitest';

import { decideMergeGate } from './mergeGate';
import type { MergeGateRead } from './mergeGate';
import { PULL_REQUEST_STATUSES, type PullRequestStatus } from './types';

/**
 * The rules of the merge gate.
 *
 * The gate is the one place where the app may stop a merge, so the rules
 * are tested one by one: what holds a merge, what clears it, and what the
 * gate does when it does not know.
 */

/** A state of a pull request that is holding it. */
const holding: MergeGateRead = {
  kind: 'state',
  status: 'NEEDS_FIX',
  failures: ['No test file changed alongside `src/billing/invoice.ts`.'],
};

/** A state of a pull request that answered and found nothing to fix. */
const cleared: MergeGateRead = {
  kind: 'state',
  status: 'READY_FOR_LEAD',
  failures: [],
};

describe('the merge gate', () => {
  it('holds a merge when the check is holding the pull request', () => {
    const decision = decideMergeGate(holding);

    expect(decision.outcome).toBe('blocked');
    expect(decision.blocks).toBe(true);
    expect(decision.failures).toEqual([
      'No test file changed alongside `src/billing/invoice.ts`.',
    ]);
  });

  it('names the findings that hold the pull request, in the order they came', () => {
    const decision = decideMergeGate({
      kind: 'state',
      status: 'NEEDS_FIX',
      failures: ['First thing to fix.', 'Second thing to fix.'],
    });

    expect(decision.failures).toEqual(['First thing to fix.', 'Second thing to fix.']);
  });

  it('clears a merge when the check answered and found nothing to fix', () => {
    const decision = decideMergeGate(cleared);

    expect(decision.outcome).toBe('cleared');
    expect(decision.blocks).toBe(false);
    expect(decision.failures).toEqual([]);
  });

  it('holds nothing when the check could not tell', () => {
    for (const read of [
      { kind: 'missing' },
      { kind: 'unreadable' },
      { kind: 'unavailable' },
    ] as MergeGateRead[]) {
      const decision = decideMergeGate(read);

      expect(decision.outcome).toBe('unknown');
      expect(decision.blocks).toBe(false);
      expect(decision.failures).toEqual([]);
      expect(decision.status).toBeNull();
    }
  });

  it('is never a clearance it did not read', () => {
    // A state that could not be read is not a state that says nothing to
    // block, and it is not a state that says the check passed.
    const decision = decideMergeGate({ kind: 'unreadable' });

    expect(decision.outcome).not.toBe('cleared');
    expect(decision.outcome).not.toBe('blocked');
  });

  it('holds a merge on one status only', () => {
    for (const status of PULL_REQUEST_STATUSES) {
      const decision = decideMergeGate({ kind: 'state', status, failures: [] });

      if (status === 'NEEDS_FIX') {
        expect(decision.blocks).toBe(true);
      } else {
        expect(decision.blocks).toBe(false);
      }
    }
  });

  it('does not clear a state that is not a clearance', () => {
    for (const status of PULL_REQUEST_STATUSES) {
      const decision = decideMergeGate({ kind: 'state', status, failures: [] });

      if (status === 'READY_FOR_LEAD') {
        expect(decision.outcome).toBe('cleared');
      } else if (status !== 'NEEDS_FIX') {
        expect(decision.outcome).toBe('unknown');
      }
    }
  });

  it('reads the status of a state that does not clear or hold', () => {
    const decision = decideMergeGate({
      kind: 'state',
      status: 'RETURNED_FOR_FIX' satisfies PullRequestStatus,
      failures: [],
    });

    expect(decision.outcome).toBe('unknown');
    expect(decision.blocks).toBe(false);
    expect(decision.status).toBe('RETURNED_FOR_FIX');
  });

  it('holds a merge on the status, not on the findings', () => {
    // The state carries the findings that hold the pull request. A state
    // that carries findings and a status that does not hold is read as it
    // is: the pipeline is the only thing that writes the status, and the
    // gate does not second-guess it.
    const decision = decideMergeGate({
      kind: 'state',
      status: 'READY_FOR_LEAD',
      failures: ['A finding that is not blocking.'],
    });

    expect(decision.outcome).toBe('cleared');
    expect(decision.blocks).toBe(false);
    expect(decision.failures).toEqual([]);
  });

  it('holds a merge on the status, not on the findings, whatever the status', () => {
    // A state that carries findings and a status that does not hold the pull
    // request is read as it is, whichever status it carries.
    for (const status of PULL_REQUEST_STATUSES) {
      const decision = decideMergeGate({
        kind: 'state',
        status,
        failures: ['A finding that is not blocking.'],
      });

      expect(decision.blocks).toBe(status === 'NEEDS_FIX');
      expect(decision.outcome).toBe(
        status === 'NEEDS_FIX' ? 'blocked' : status === 'READY_FOR_LEAD' ? 'cleared' : 'unknown',
      );
    }
  });

  it('carries the status it read, whatever the outcome', () => {
    // The status travels with the decision, so that a gate that blocked
    // nothing may still name the state it found.
    for (const status of PULL_REQUEST_STATUSES) {
      const decision = decideMergeGate({ kind: 'state', status, failures: [] });

      expect(decision.status).toBe(status);
    }
  });

  it('does not change the failures it was handed', () => {
    const failures = ['A thing to fix.'];
    const decision = decideMergeGate({ kind: 'state', status: 'NEEDS_FIX', failures });

    failures.push('Another thing to fix.');

    expect(decision.failures).toEqual(['A thing to fix.']);
  });
});
