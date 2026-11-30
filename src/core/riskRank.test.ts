import { describe, expect, it } from 'vitest';

import {
  AGED_BUG_DAYS,
  decayOf,
  DEFAULT_DECAY_WEIGHTS,
  rankByRisk,
  RECENT_BUG_DAYS,
  type BugHistoryEntry,
  type DiffstatEntry,
} from './riskRank';

const NOW = '2026-11-30T12:00:00.000Z';

/** Builds a diffstat entry. */
function entry(path: string, linesAdded: number, linesRemoved = 0): DiffstatEntry {
  return { path, status: 'modified', linesAdded, linesRemoved };
}

/** Builds a bug history entry. */
function history(
  path: string,
  bugCount: number,
  lastBugAt: string | null,
): BugHistoryEntry {
  return { path, bugCount, lastBugAt };
}

/** The instant that many days before `now`. */
function daysAgo(days: number): string {
  return new Date(Date.parse(NOW) - days * 86_400_000).toISOString();
}

describe('rankByRisk — what the score is made of', () => {
  it('ranks by churn when nothing is known about the file', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/small.ts', 5), entry('src/large.ts', 500)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked.map((file) => file.path)).toEqual(['src/large.ts', 'src/small.ts']);
    expect(ranked[0]?.score).toBe(500);
  });

  it('raises the score of a file that has been blamed before', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/plain.ts', 100), entry('src/blamed.ts', 100)],
      bugHistory: [history('src/blamed.ts', 3, daysAgo(1))],
      now: NOW,
    });

    expect(ranked[0]?.path).toBe('src/blamed.ts');
    expect(ranked[0]?.pastBugCount).toBe(3);
    expect(ranked[0]?.score).toBe(100 * (1 + 3 * 1));
  });

  it('raises the score of a file that an acceptance criterion names', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/plain.ts', 100), entry('src/named.ts', 100)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['The export respects the timezone of `src/named.ts`.'] },
    );

    expect(ranked[0]?.path).toBe('src/named.ts');
    expect(ranked[0]?.criterionHits).toBe(1);
    expect(ranked[0]?.score).toBe(200);
  });

  it('counts a file that a criterion names by its file name alone', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['`invoice.ts` must round the total to the nearest cent.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(1);
  });

  it('does not count a criterion that only mentions the start of the name', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['The invoicing flow must round the total.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(0);
    expect(ranked[0]?.score).toBe(10);
  });

  it('does not count a criterion that names a different file with the same stem', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      {
        criteria: [
          '`src/billing/invoice.tsx` is a different component.',
          '`src/billing/invoice.ts.bak` is the backup.',
        ],
      },
    );

    expect(ranked[0]?.criterionHits).toBe(0);
  });

  it('counts a criterion that names the file at the end of a sentence', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['The total comes from src/billing/invoice.ts.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(1);
  });

  it('ignores a criterion that is not text', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/a.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: [42, { text: 'src/a.ts' }, null, undefined] },
    );

    expect(ranked[0]?.criterionHits).toBe(0);
    expect(ranked[0]?.score).toBe(10);
  });

  it('does not let a criterion that names another path hit this file', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['`src/legacy/invoice.ts` must be removed.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(0);
    expect(ranked[0]?.score).toBe(10);
  });

  it('counts a criterion that names the path of the file itself', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10), entry('src/legacy/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['`src/legacy/invoice.ts` must be removed.'] },
    );

    expect(ranked.find((file) => file.path === 'src/legacy/invoice.ts')?.criterionHits).toBe(1);
    expect(ranked.find((file) => file.path === 'src/billing/invoice.ts')?.criterionHits).toBe(0);
  });

  it('still counts a criterion that names the file name alone', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['The invoice.ts of the billing module changes.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(1);
  });

  it('does not use the file name alone while a path ends in it', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/billing/invoice.ts', 10)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['`src/legacy/invoice.ts` and invoice.ts are both changed.'] },
    );

    expect(ranked[0]?.criterionHits).toBe(0);
  });

  it('ignores a bug history of a file the pull request does not touch', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/plain.ts', 10)],
      bugHistory: [history('src/elsewhere.ts', 99, daysAgo(1))],
      now: NOW,
    });

    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.pastBugCount).toBe(0);
  });
});

describe('rankByRisk — the data it is given', () => {
  it('reads a churn that is negative as no churn at all', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', -5)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked[0]?.churn).toBe(0);
    expect(ranked[0]?.score).toBe(0);
  });

  it('reads a churn that is not a number as no churn at all', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', Number.NaN), entry('src/b.ts', 10)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked[0]?.path).toBe('src/b.ts');
    expect(ranked[1]?.churn).toBe(0);
    expect(ranked[1]?.score).toBe(0);
  });

  it('reads a bug count that is negative as no bugs at all', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', -1, daysAgo(1))],
      now: NOW,
    });

    expect(ranked[0]?.pastBugCount).toBe(0);
    expect(ranked[0]?.score).toBe(10);
  });

  it('reports a file with no bugs as having no history at all', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 0, daysAgo(1))],
      now: NOW,
    });

    expect(ranked[0]?.decayBand).toBeNull();
    expect(ranked[0]?.decay).toBe(1);
  });

  it('says that a bug dated in the future cannot be right', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(-31))],
      now: NOW,
    });

    expect(ranked[0]?.decayBand).toBe('future');
    expect(ranked[0]?.decay).toBe(0.2);
  });

  it('says that the clock is broken instead of reading it as no history', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(1))],
      now: 'not a timestamp',
    });

    expect(ranked[0]?.decayBand).toBe('unknown');
  });

  it('says that a history without a date is undated', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, null)],
      now: NOW,
    });

    expect(ranked[0]?.decayBand).toBe('undated');
  });

  it('finds the bug history when the path is spelled another way', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('./src/a.ts', 2, daysAgo(1))],
      now: NOW,
    });

    expect(ranked[0]?.pastBugCount).toBe(2);
    expect(ranked[0]?.score).toBe(30);
  });

  it('counts a file that the diffstat names twice as one file', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10), entry('src/a.ts', 5)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.churn).toBe(15);
    expect(ranked[0]?.score).toBe(15);
  });

  it('keeps the whole difference between two very large scores', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 1_000_000_000_000), entry('src/b.ts', 1_000_000_000_001)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked[0]?.path).toBe('src/b.ts');
    expect(ranked[0]?.score).toBe(1_000_000_000_001);
  });
});

describe('rankByRisk — the time decay of a past bug', () => {
  it('weighs a bug of the last month fully', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(RECENT_BUG_DAYS - 1))],
      now: NOW,
    });

    expect(ranked[0]?.decay).toBe(1);
    expect(ranked[0]?.decayBand).toBe('recent');
  });

  it('halves the weight on the thirtieth day', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(RECENT_BUG_DAYS))],
      now: NOW,
    });

    expect(ranked[0]?.decay).toBe(0.5);
    expect(ranked[0]?.decayBand).toBe('aged');
    expect(ranked[0]?.score).toBe(15);
  });

  it('keeps the half weight on the ninetieth day', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(AGED_BUG_DAYS))],
      now: NOW,
    });

    expect(ranked[0]?.decay).toBe(0.5);
    expect(ranked[0]?.decayBand).toBe('aged');
  });

  it('fifths the weight after the ninetieth day', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(AGED_BUG_DAYS + 1))],
      now: NOW,
    });

    expect(ranked[0]?.decay).toBe(0.2);
    expect(ranked[0]?.decayBand).toBe('old');
    expect(ranked[0]?.score).toBe(12);
  });

  it('leaves a file with no recorded bug at the full weight', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 0, null)],
      now: NOW,
    });

    expect(ranked[0]?.decay).toBe(1);
    expect(ranked[0]?.decayBand).toBeNull();
    expect(ranked[0]?.score).toBe(10);
  });

  it('never weighs a record it cannot age as a fresh one', () => {
    const decay = decayOf(null, NOW);

    expect(decay.weight).toBe(0.2);
    expect(decay.band).toBe('undated');
    expect(decay.days).toBeNull();
  });

  it('never weighs a record it cannot parse as a fresh one', () => {
    const decay = decayOf('not a timestamp', NOW);

    expect(decay.weight).toBe(0.2);
    expect(decay.band).toBe('undated');
  });

  it('never weighs a record it cannot place in time as a fresh one', () => {
    const decay = decayOf('2026-11-30T00:00:00.000Z', 'not a timestamp');

    expect(decay.band).toBe('unknown');
    expect(decay.weight).toBe(0.2);
  });

  it('weighs a record it cannot age less than a record from yesterday', () => {
    const undated = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, null)],
      now: NOW,
    });
    const yesterday = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(1))],
      now: NOW,
    });

    expect(undated[0]?.score).toBe(12);
    expect(yesterday[0]?.score).toBe(20);
  });

  it('lets the weight of a record it cannot age be given', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/a.ts', 10)],
        bugHistory: [history('src/a.ts', 1, null)],
        now: NOW,
      },
      { weights: { undated: 0.9 } },
    );

    expect(ranked[0]?.decay).toBe(0.9);
    expect(ranked[0]?.score).toBe(19);
  });

  it('weighs an older bug less than a newer one', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/old.ts', 10), entry('src/new.ts', 10)],
      bugHistory: [
        history('src/old.ts', 1, daysAgo(200)),
        history('src/new.ts', 1, daysAgo(2)),
      ],
      now: NOW,
    });

    expect(ranked.map((file) => file.path)).toEqual(['src/new.ts', 'src/old.ts']);
  });

  it('uses the weights it is given', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/a.ts', 10)],
        bugHistory: [history('src/a.ts', 1, daysAgo(200))],
        now: NOW,
      },
      { weights: { old: 0.9 } },
    );

    expect(ranked[0]?.decay).toBe(0.9);
  });

  it('keeps the weights it was not given at their default', () => {
    const old = rankByRisk(
      {
        diffstat: [entry('src/a.ts', 10)],
        bugHistory: [history('src/a.ts', 1, daysAgo(200))],
        now: NOW,
      },
      { weights: { old: 0.9 } },
    );

    const recent = rankByRisk(
      {
        diffstat: [entry('src/a.ts', 10)],
        bugHistory: [history('src/a.ts', 1, daysAgo(2))],
        now: NOW,
      },
      { weights: { old: 0.9 } },
    );

    expect(old[0]?.decay).toBe(0.9);
    expect(recent[0]?.decay).toBe(1);
  });

  it('names the weights it defaults to', () => {
    expect(DEFAULT_DECAY_WEIGHTS).toEqual({
      recent: 1,
      aged: 0.5,
      old: 0.2,
      undated: 0.2,
      unknown: 0.2,
      future: 0.2,
    });
  });
});

describe('rankByRisk — the order it produces', () => {
  it('breaks a tie on churn, and then on the path', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/b.ts', 10), entry('src/a.ts', 10), entry('src/c.ts', 20)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked.map((file) => file.path)).toEqual([
      'src/c.ts',
      'src/a.ts',
      'src/b.ts',
    ]);
  });

  it('produces the same order every time', () => {
    const input = {
      diffstat: [entry('src/a.ts', 10), entry('src/b.ts', 40), entry('src/c.ts', 90)],
      bugHistory: [history('src/c.ts', 2, daysAgo(45))],
      now: NOW,
    };
    const options = { criteria: ['`src/b.ts` must stay fast.'] };

    const first = rankByRisk(input, options);
    const second = rankByRisk(input, options);

    expect(second).toEqual(first);
  });

  it('breaks a tie on the path by code point, not by the rules of the machine', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10), entry('src/B.ts', 10)],
      bugHistory: [],
      now: NOW,
    });

    expect(ranked.map((file) => file.path)).toEqual(['src/B.ts', 'src/a.ts']);
  });

  it('puts the file a criterion names ahead of one of the same size', () => {
    const ranked = rankByRisk(
      {
        diffstat: [entry('src/other.ts', 40), entry('src/named.ts', 40)],
        bugHistory: [],
        now: NOW,
      },
      { criteria: ['`src/named.ts` must stay fast.'] },
    );

    expect(ranked[0]?.path).toBe('src/named.ts');
  });
});
