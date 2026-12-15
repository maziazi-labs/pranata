import { describe, expect, it } from 'vitest';

import { clearanceScorecard, CLEARANCE_MARKER, MAX_HISTORY_FILES } from './scorecard';

/**
 * The scorecard is what a person reads on the pull request. What is tested
 * here is what it says: the state of the pull request, what holds it, what
 * the diff was checked against, and what the run could not tell.
 */

const blocker = {
  message: 'The change of src/export/report.ts has no test beside it.',
  files: ['src/export/report.ts'],
};

describe('the scorecard of a pull request', () => {
  it('carries the mark that identifies it', () => {
    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card.startsWith(CLEARANCE_MARKER)).toBe(true);
  });

  it('says that the pull request is held, and what holds it', () => {
    const card = clearanceScorecard({
      status: 'NEEDS_FIX',
      blockers: [blocker],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card).toContain('**HELD — NEEDS FIX**');
    expect(card).toContain('**What to fix**');
    expect(card).toContain(blocker.message);
  });

  it('says that the pull request is ready for the lead', () => {
    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card).toContain('**CLEARED — READY FOR LEAD**');
    expect(card).not.toContain('**What to fix**');
  });

  it('says that the checks ran with gaps when one of them could not answer', () => {
    const card = clearanceScorecard({
      status: 'CHECKED_WITH_GAPS',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: ['The reasoning layer could not be reached.'],
    });

    expect(card).toContain('**CHECKED WITH GAPS**');
    expect(card).toContain('**What could not be answered**');
    expect(card).toContain('The reasoning layer could not be reached.');
  });

  it('ticks the criteria the diff covers, and says why the others are not covered', () => {
    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: ['The export writes one file per invoice.', 'The export respects the timezone.'],
      coverage: {
        covered: ['The export writes one file per invoice.'],
        uncovered: [{ criterion: 'The export respects the timezone.', reason: 'no timezone is read' }],
      },
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card).toContain('- [x] AC-1 — The export writes one file per invoice.');
    expect(card).toContain(
      '- [ ] AC-2 — The export respects the timezone. — nothing in the diff addresses it: no timezone is read',
    );
  });

  it('leaves a criterion the model never judged unticked and unexplained', () => {
    const card = clearanceScorecard({
      status: 'CHECKED_WITH_GAPS',
      blockers: [],
      criteria: ['The export respects the timezone.'],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card).toContain('- [ ] AC-1 — The export respects the timezone.');
    expect(card).not.toContain('nothing in the diff addresses it');
  });

  it('names the decisions that were written down', () => {
    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [{ title: 'Payments Architecture', rule: 'Currency conversion stays in the service layer.' }],
      bugHistory: [],
      degradations: [],
    });

    expect(card).toContain('**Decisions written down (advisory)**');
    expect(card).toContain(
      '- Payments Architecture — Currency conversion stays in the service layer.',
    );
  });

  it('names the files that carried bugs, and how many they carried', () => {
    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [
        { path: 'src/export/report.ts', bugCount: 2 },
        { path: 'src/export/writer.ts', bugCount: 1 },
      ],
      degradations: [],
    });

    expect(card).toContain('**Historical bug risk**');
    expect(card).toContain('- `src/export/report.ts` — carried 2 bugs');
    expect(card).toContain('- `src/export/writer.ts` — carried 1 bug');
  });

  it('names at most ten files of the history, because ten is a list a person reads', () => {
    const bugHistory = Array.from({ length: 14 }, (_unused, index) => ({
      path: `src/export/file-${index}.ts`,
      bugCount: 1,
    }));

    const card = clearanceScorecard({
      status: 'READY_FOR_LEAD',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory,
      degradations: [],
    });

    expect(card).toContain('src/export/file-9.ts');
    expect(card).not.toContain('src/export/file-10.ts');
    expect(MAX_HISTORY_FILES).toBe(10);
  });

  it('leaves out the sections that have nothing in them', () => {
    const card = clearanceScorecard({
      status: 'NEEDS_FIX',
      blockers: [],
      criteria: [],
      coverage: null,
      rules: [],
      bugHistory: [],
      degradations: [],
    });

    expect(card).not.toContain('**Acceptance criteria');
    expect(card).not.toContain('**Decisions written down');
    expect(card).not.toContain('**Historical bug risk**');
    expect(card).not.toContain('**What could not be answered**');
  });
});
