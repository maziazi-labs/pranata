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
  return { path, linesAdded, linesRemoved };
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
    const ranked = rankByRisk({
      diffstat: [entry('src/plain.ts', 100), entry('src/named.ts', 100)],
      bugHistory: [],
      criteria: ['The export respects the timezone of `src/named.ts`.'],
      now: NOW,
    });

    expect(ranked[0]?.path).toBe('src/named.ts');
    expect(ranked[0]?.criterionHits).toBe(1);
    expect(ranked[0]?.score).toBe(200);
  });

  it('counts a file that a criterion names by its file name alone', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/billing/invoice.ts', 10)],
      bugHistory: [],
      criteria: ['`invoice.ts` must round the total to the nearest cent.'],
      now: NOW,
    });

    expect(ranked[0]?.criterionHits).toBe(1);
  });

  it('does not count a criterion that only mentions the start of the name', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/billing/invoice.ts', 10)],
      bugHistory: [],
      criteria: ['The invoicing flow must round the total.'],
      now: NOW,
    });

    expect(ranked[0]?.criterionHits).toBe(0);
    expect(ranked[0]?.score).toBe(10);
  });

  it('does not count a criterion that names a different file with the same stem', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/billing/invoice.ts', 10)],
      bugHistory: [],
      criteria: [
        '`src/billing/invoice.tsx` is a different component.',
        '`src/billing/invoice.ts.bak` is the backup.',
      ],
      now: NOW,
    });

    expect(ranked[0]?.criterionHits).toBe(0);
  });

  it('counts a criterion that names the file at the end of a sentence', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/billing/invoice.ts', 10)],
      bugHistory: [],
      criteria: ['The total comes from src/billing/invoice.ts.'],
      now: NOW,
    });

    expect(ranked[0]?.criterionHits).toBe(1);
  });

  it('ignores a criterion that is not text', () => {
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [],
      criteria: [null as unknown as string, undefined as unknown as string],
      now: NOW,
    });

    expect(ranked[0]?.criterionHits).toBe(0);
    expect(ranked[0]?.score).toBe(10);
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

  it('reads an undated history as no decay at all', () => {
    const decay = decayOf(null, NOW);

    expect(decay.weight).toBe(1);
    expect(decay.band).toBeNull();
    expect(decay.days).toBeNull();
  });

  it('reads a timestamp it cannot parse as no decay at all', () => {
    const decay = decayOf('not a timestamp', NOW);

    expect(decay.weight).toBe(1);
    expect(decay.band).toBeNull();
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
    const ranked = rankByRisk({
      diffstat: [entry('src/a.ts', 10)],
      bugHistory: [history('src/a.ts', 1, daysAgo(200))],
      now: NOW,
      weights: { recent: 1, aged: 0.5, old: 0.9 },
    });

    expect(ranked[0]?.decay).toBe(0.9);
  });

  it('names the weights it defaults to', () => {
    expect(DEFAULT_DECAY_WEIGHTS).toEqual({ recent: 1, aged: 0.5, old: 0.2 });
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
      criteria: ['`src/b.ts` must stay fast.'],
      now: NOW,
    };

    const first = rankByRisk(input);
    const second = rankByRisk(input);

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
    const ranked = rankByRisk({
      diffstat: [entry('src/other.ts', 40), entry('src/named.ts', 40)],
      bugHistory: [],
      criteria: ['`src/named.ts` must stay fast.'],
      now: NOW,
    });

    expect(ranked[0]?.path).toBe('src/named.ts');
  });
});
