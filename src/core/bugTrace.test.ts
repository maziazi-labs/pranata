import { describe, expect, it } from 'vitest';

import {
  MAX_TRIAGE_CANDIDATES,
  decideBugOwner,
  decideTriage,
  pullRequestNumberOf,
  rankOwnerCandidates,
  rankOwnerCandidatesTop,
} from './bugTrace';
import type { OwnerCandidate, RankedOwner, WorkloadRead } from './bugTrace';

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

/** A candidate the triage keeps. */
function rankedOf(accountId: string): RankedOwner {
  return { accountId, displayName: 'Sam Lee', mentions: 1 };
}

/** A workload that holds a number of work items. */
function workloadOf(count: number): WorkloadRead {
  const items = [];
  for (let index = 0; index < count; index += 1) {
    items.push({ key: `PROJ-${index + 1}`, summary: `Work item ${index + 1}`, webUrl: null });
  }

  return { kind: 'found', items, source: 'teamwork-graph', complete: true };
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

describe('the candidates the triage keeps', () => {
  it('keeps the three best of them, best first', () => {
    const ranked = rankOwnerCandidatesTop(
      [
        candidateOf('5b10a2844c20165700ede21g', 5, '2026-11-30T09:00:00.000Z'),
        candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 2, '2026-11-20T09:00:00.000Z'),
        candidateOf('7a1b2c3d:9f8e7d6c-5b4a-4392-8271-6a5b4c3d2e1f', 1, '2026-11-19T09:00:00.000Z'),
        candidateOf('8b2c3d4e:0f9e8d7c-6b5a-4303-9182-7b6c5d4e3f20', 1, '2026-11-18T09:00:00.000Z'),
      ],
      MAX_TRIAGE_CANDIDATES,
    );

    expect(ranked).toHaveLength(3);
    expect(ranked[0]?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(ranked[0]?.mentions).toBe(5);
    expect(ranked[1]?.accountId).toBe('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8');
  });

  it('keeps the same order as the owner the panel names', () => {
    const candidates = [
      candidateOf('5b10a2844c20165700ede21g', 5, '2026-11-30T09:00:00.000Z'),
      candidateOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8', 2, '2026-11-20T09:00:00.000Z'),
    ];

    expect(rankOwnerCandidatesTop(candidates, MAX_TRIAGE_CANDIDATES)[0]?.accountId).toBe(
      rankOwnerCandidates(candidates)?.accountId,
    );
  });
});

describe('the recommendation of the triage', () => {
  it('is the likely owner when they carry less than the threshold', () => {
    const decision = decideTriage([
      { owner: rankedOf('5b10a2844c20165700ede21g'), workload: workloadOf(3) },
      { owner: rankedOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8'), workload: workloadOf(1) },
    ]);

    expect(decision.recommended?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(decision.reason).toBe('top-candidate');
    expect(decision.overloaded).toBe(false);
  });

  it('is the candidate who carries less when the likely owner is overloaded', () => {
    const decision = decideTriage([
      { owner: rankedOf('5b10a2844c20165700ede21g'), workload: workloadOf(9) },
      { owner: rankedOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8'), workload: workloadOf(2) },
    ]);

    expect(decision.recommended?.accountId).toBe(
      '602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8',
    );
    expect(decision.reason).toBe('balanced');
    expect(decision.overloaded).toBe(true);
    expect(decision.activeCount).toBe(2);
  });

  it('is the likely owner when the workload of the others could not be read', () => {
    const decision = decideTriage([
      { owner: rankedOf('5b10a2844c20165700ede21g'), workload: workloadOf(9) },
      {
        owner: rankedOf('602587423:1f2a3b4c-5d6e-4f70-8192-a3b4c5d6e7f8'),
        workload: { kind: 'unavailable', reason: 'the graph did not answer' },
      },
    ]);

    expect(decision.recommended?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(decision.reason).toBe('no-other-known');
    expect(decision.overloaded).toBe(true);
  });

  it('does not read a workload that could not be read as an empty one', () => {
    const decision = decideTriage([
      {
        owner: rankedOf('5b10a2844c20165700ede21g'),
        workload: { kind: 'unavailable', reason: 'the graph did not answer' },
      },
    ]);

    expect(decision.recommended?.accountId).toBe('5b10a2844c20165700ede21g');
    expect(decision.reason).toBe('top-candidate');
    expect(decision.activeCount).toBeNull();
  });

  it('names nobody when there is no candidate', () => {
    expect(decideTriage([]).recommended).toBeNull();
  });
});

describe('the number of the pull request a key names', () => {
  it('is the part after the last colon', () => {
    expect(pullRequestNumberOf('repo-uuid-1:42')).toBe('42');
  });

  it('is nothing when the key carries no colon', () => {
    expect(pullRequestNumberOf('repo-uuid-1')).toBeNull();
  });

  it('is nothing when the colon ends the key', () => {
    expect(pullRequestNumberOf('repo-uuid-1:')).toBeNull();
  });
});
