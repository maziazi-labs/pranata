import { describe, expect, it } from 'vitest';

import { decideBugTrace, splitPrKey } from './bugTrace';
import type { BugAuthorRead, BugCause, BugCauseRead } from './bugTrace';

/**
 * The rules of the Bug Trace panel.
 *
 * The rules decide what the panel says, and the sentences it says them with
 * live in the module. These tests are about the rules alone: what a bug with
 * a cause is, what a bug with no cause is, what a bug the app could not read
 * is, and when the assignment may be offered.
 */

/** A cause the panel found. */
function causeOf(): BugCause {
  return {
    prKey: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:42',
    prId: 42,
    summary: 'Fix the billing total',
    mergedAt: '2026-11-30T09:00:00.000Z',
    occurredAt: '2026-12-01T10:00:00.000Z',
    source: 'model',
  };
}

/** An author Jira can name. */
function authorOf(): BugAuthorRead {
  return {
    kind: 'found',
    author: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
  };
}

describe('what the panel concludes about a bug', () => {
  it('is attributed when a pull request was traced to it', () => {
    const cause: BugCauseRead = { kind: 'found', cause: causeOf() };

    const decision = decideBugTrace(cause, authorOf());

    expect(decision.state).toBe('attributed');
    expect(decision.assignable).toBe(true);
  });

  it('is unattributed when nothing was traced to it', () => {
    const decision = decideBugTrace({ kind: 'missing' }, null);

    expect(decision.state).toBe('unattributed');
    expect(decision.assignable).toBe(false);
  });

  it('is unknown — and never unattributed — when the attribution could not be read', () => {
    const unreadable = decideBugTrace(
      { kind: 'unreadable', reason: 'the stored value is not one this version writes' },
      null,
    );
    const unavailable = decideBugTrace(
      { kind: 'unavailable', reason: 'the store could not be reached' },
      null,
    );

    expect(unreadable.state).toBe('unknown');
    expect(unavailable.state).toBe('unknown');
  });

  it('does not offer the assignment when there is no author', () => {
    const decision = decideBugTrace({ kind: 'found', cause: causeOf() }, null);

    expect(decision.state).toBe('attributed');
    expect(decision.assignable).toBe(false);
  });

  it('does not offer the assignment when Jira cannot name the author', () => {
    const unmatched = decideBugTrace({ kind: 'found', cause: causeOf() }, {
      kind: 'unmatched',
      reason: 'the author has no Atlassian account',
    });
    const unreadable = decideBugTrace({ kind: 'found', cause: causeOf() }, {
      kind: 'unreadable',
      reason: 'the stored value is not one this version writes',
    });

    expect(unmatched.assignable).toBe(false);
    expect(unreadable.assignable).toBe(false);
  });
});

describe('the pull request a key names', () => {
  it('splits at the last colon', () => {
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:42')).toEqual({
      repoUuid: '{a1b2c3d4-e5f6-4789-abcd-ef0123456789}',
      prId: 42,
    });
  });

  it('is not a key when it has no number at the end', () => {
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}')).toBeNull();
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:')).toBeNull();
    expect(splitPrKey(':42')).toBeNull();
  });

  it('is not a key when the number is not one', () => {
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:0')).toBeNull();
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:-3')).toBeNull();
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:4.2')).toBeNull();
    expect(splitPrKey('{a1b2c3d4-e5f6-4789-abcd-ef0123456789}:forty')).toBeNull();
  });
});
