import { describe, expect, it } from 'vitest';

import { decideBugOwner, rankOwnerCandidates } from './bugTrace';
import type { OwnerCandidate } from './bugTrace';

/**
 * The rules of the Bug Trace panel.
 *
 * The rules decide what the panel says, and the sentences it says them with
 * live in the module. These tests are about the rules alone: who the panel
 * names as the likely owner, what a bug with no owner is, what a bug the app
 * could not read is, and when the assignment may be offered.
 */

/** A candidate the panel read. */
function candidateOf(
  accountId: string,
  mentions: number,
  latest: string,
  displayName: string | null = 'Sam Lee',
): OwnerCandidate {
  return { accountId, displayName, mentions, latest };
}

describe('the owner the panel names', () => {
  it('is the candidate with the most mentions', () => {
    const owner = rankOwnerCandidates([
      candidateOf('5b10a2844c20165700ede21g', 2, '2026-11-30T09:00:00.000Z'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 5, '2026-11-01T09:00:00.000Z'),
    ]);

    expect(owner?.accountId).toBe('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8');
    expect(owner?.displayName).toBe('Sam Lee');
  });

  it('is the most recent one when the mentions are the same', () => {
    const owner = rankOwnerCandidates([
      candidateOf('5b10a2844c20165700ede21g', 3, '2026-11-30T09:00:00.000Z'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 3, '2026-12-01T09:00:00.000Z'),
    ]);

    expect(owner?.accountId).toBe('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8');
  });

  it('is the first account id when the mentions and the moments are the same', () => {
    const owner = rankOwnerCandidates([
      candidateOf('5b10a2844c20165700ede21g', 3, '2026-11-30T09:00:00.000Z'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 3, '2026-11-30T09:00:00.000Z'),
    ]);

    expect(owner?.accountId).toBe('5b10a2844c20165700ede21g');
  });

  it('names the same person every time the candidates are the same', () => {
    const candidates = [
      candidateOf('5b10a2844c20165700ede21g', 3, '2026-11-30T09:00:00.000Z'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 3, '2026-11-30T09:00:00.000Z'),
    ];

    expect(rankOwnerCandidates(candidates)).toEqual(rankOwnerCandidates([...candidates].reverse()));
  });

  it('is nobody when there is no candidate', () => {
    expect(rankOwnerCandidates([])).toBeNull();
  });

  it('keeps a candidate whose moment could not be read', () => {
    const owner = rankOwnerCandidates([
      candidateOf('5b10a2844c20165700ede21g', 2, 'not a moment'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 2, '2026-11-30T09:00:00.000Z'),
    ]);

    expect(owner?.accountId).toBe('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8');
  });
});

describe('what the panel concludes about a bug', () => {
  it('is named when an owner was found, and the assignment may be offered', () => {
    const decision = decideBugOwner({
      kind: 'found',
      owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
    });

    expect(decision.state).toBe('named');
    expect(decision.assignable).toBe(true);
  });

  it('is none when the reads worked and nobody carries the module', () => {
    const decision = decideBugOwner({ kind: 'none' });

    expect(decision.state).toBe('none');
    expect(decision.assignable).toBe(false);
  });

  it('is unknown — and never none — when the owner could not be read', () => {
    const decision = decideBugOwner({
      kind: 'unavailable',
      reason: 'the issues that mention the module could not be read',
    });

    expect(decision.state).toBe('unknown');
    expect(decision.assignable).toBe(false);
  });
});
