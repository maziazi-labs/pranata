import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  AUDIT_TOOL,
  BUG_RANKING_TOOL,
  cachedAuditParser,
  LLM_TOOL_NAMES,
  OVERLAP_SUMMARY_TOOL,
  READING_GUIDE_TOOL,
  groundAudit,
  parseCachedAudit,
  parsePrAudit,
} from './schemas';
import type { GroundingContext, PrAudit } from './schemas';
import {
  REASON_COVERAGE_UNCONFIRMED,
  REASON_COVERAGE_WITHOUT_FILES,
  REASON_CRITERION_NOT_ANSWERED,
  REASON_MIXED_INTENT_UNTOLD,
} from './reasons';

/** Reads a fixture from the folder next to this file. */
function readFixture(name: string): unknown {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'),
  );
  return raw;
}

/**
 * The ticket and the pages the demo pull request was checked against.
 *
 * These are the only things an answer may be about: a criterion that is not
 * on the ticket is not a criterion of the pull request, and a page that was
 * not in the prompt was never read.
 */
const CONTEXT: GroundingContext = {
  criteria: [
    "The export respects the user's timezone.",
    'Currency conversion stays in the service layer.',
    'The export writes one file per invoice.',
  ],
  documents: ['Payments Architecture'],
};

/** The audit the fixtures hold, read and refused when it cannot be read. */
function auditOf(name: string): PrAudit {
  const parsed = parsePrAudit(readFixture(name));
  if (!parsed.ok) {
    throw new Error(`the fixture ${name} cannot be read: ${parsed.detail}`);
  }
  return parsed.value;
}

describe('the tools the model may fill', () => {
  it('are the four the app names, each with a schema', () => {
    const tools = [AUDIT_TOOL, READING_GUIDE_TOOL, OVERLAP_SUMMARY_TOOL, BUG_RANKING_TOOL];

    expect(tools.map((tool) => tool.function.name)).toEqual([...LLM_TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.type).toBe('function');
      expect(tool.function.description.length).toBeGreaterThan(0);
      expect(tool.function.parameters).toMatchObject({ type: 'object' });
    }
  });

  it('ask for the files of the mixed-intent answer, so the parser and the schema agree', () => {
    const mixed = AUDIT_TOOL.function.parameters as {
      properties: { mixedIntent: { required: string[] } };
    };

    expect(mixed.properties.mixedIntent.required).toContain('files');
  });
});

describe('the parser of the audit', () => {
  it('reads an answer the model filled in', () => {
    const parsed = parsePrAudit(readFixture('audit-answer.json'));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.coveredCriteria).toHaveLength(1);
    expect(parsed.value.uncoveredCriteria).toHaveLength(2);
    expect(parsed.value.mixedIntent.mixed).toBe(false);
    expect(parsed.value.mixedIntent.couldNotTell).toBe(false);
    expect(parsed.value.contradictions).toHaveLength(0);
  });

  it('refuses an answer it cannot read, and says why', () => {
    const parsed = parsePrAudit(readFixture('audit-answer-malformed.json'));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code.length).toBeGreaterThan(0);
  });

  it('refuses an answer that is not an object at all', () => {
    const parsed = parsePrAudit('the diff looks fine to me');

    expect(parsed.ok).toBe(false);
  });

  it('refuses an answer that leaves out a section', () => {
    const parsed = parsePrAudit({
      coveredCriteria: [],
      uncoveredCriteria: [],
      contradictions: [],
      summary: 'Something changed.',
    });

    expect(parsed.ok).toBe(false);
  });

  it('reads an answer that leaves out the files of the mixed-intent answer', () => {
    const parsed = parsePrAudit({
      coveredCriteria: [],
      uncoveredCriteria: [],
      mixedIntent: { mixed: false, reason: 'The diff only changes how the report is written.' },
      contradictions: [],
      summary: 'The export writes one file per invoice.',
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.mixedIntent.files).toEqual([]);
  });

  it('refuses an answer that leaves a sentence empty', () => {
    const parsed = parsePrAudit({
      coveredCriteria: [
        {
          criterion: 'The export writes one file per invoice.',
          evidence: '',
          files: ['src/export/report.ts'],
        },
      ],
      uncoveredCriteria: [],
      mixedIntent: { mixed: false, reason: 'The diff only changes how the report is written.', files: [] },
      contradictions: [],
      summary: 'The export writes one file per invoice.',
    });

    expect(parsed.ok).toBe(false);
  });

  it('does not let the model set the "could not tell" of its own answer', () => {
    const parsed = parsePrAudit({
      coveredCriteria: [],
      uncoveredCriteria: [],
      mixedIntent: {
        mixed: true,
        couldNotTell: true,
        reason: 'Could not tell.',
        files: ['src/export/report.ts'],
      },
      contradictions: [],
      summary: 'The export writes one file per invoice.',
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.mixedIntent.couldNotTell).toBe(false);
  });

  it('leaves a "could not tell" the model wrote alone, whatever it says', () => {
    const parsed = parsePrAudit({
      coveredCriteria: [],
      uncoveredCriteria: [],
      mixedIntent: {
        mixed: false,
        couldNotTell: 'maybe',
        reason: 'The diff only changes how the report is written.',
        files: [],
      },
      contradictions: [],
      summary: 'The export writes one file per invoice.',
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.mixedIntent.couldNotTell).toBe(false);
  });
});

describe('the cached audit', () => {
  it('is read by the check the store reads a cache with', () => {
    const parsed = cachedAuditParser({
      kind: 'answered',
      audit: readFixture('audit-answer.json'),
      droppedPaths: [],
      droppedFindings: 0,
      movedCoverage: 0,
      lostMixedClaim: false,
    });

    expect(parsed.ok).toBe(true);
  });

  it('is refused by that check when it is not an answer', () => {
    const parsed = cachedAuditParser({ verdict: 'hold' });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason.length).toBeGreaterThan(0);
  });

  it('is read with the same parser as a fresh answer', () => {
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: readFixture('audit-answer.json'),
      droppedPaths: ['src/billing/invoice.ts'],
      droppedFindings: 1,
      movedCoverage: 0,
      lostMixedClaim: false,
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    if (parsed.value.kind !== 'answered') return;
    expect(parsed.value.audit.coveredCriteria).toHaveLength(1);
    expect(parsed.value.droppedPaths).toEqual(['src/billing/invoice.ts']);
    expect(parsed.value.droppedFindings).toBe(1);
  });

  it('keeps the "could not tell" of a mixed-intent answer through the round trip', () => {
    const audit = auditOf('audit-answer.json');
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: {
        ...audit,
        mixedIntent: {
          mixed: false,
          couldNotTell: true,
          reason: 'Couldn\'t tell.',
          files: [],
        },
      },
      droppedPaths: [],
      droppedFindings: 0,
      movedCoverage: 0,
      lostMixedClaim: true,
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    if (parsed.value.kind !== 'answered') return;
    expect(parsed.value.audit.mixedIntent.couldNotTell).toBe(true);
  });

  it('is refused when it is a cut-off marker, because a marker is not an answer', () => {
    const parsed = parseCachedAudit({ kind: 'cutOff' });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe('cached_answer_unreadable');
  });

  it('is refused when it says the diff mixes intents and that it could not be told', () => {
    const audit = auditOf('audit-answer.json');
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: {
        ...audit,
        mixedIntent: {
          mixed: true,
          couldNotTell: true,
          reason: 'Could not tell.',
          files: [],
        },
      },
      droppedPaths: [],
      droppedFindings: 0,
      movedCoverage: 0,
      lostMixedClaim: false,
    });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe('mixed_intent_contradiction');
  });

  it('is refused when the "could not tell" it holds is not a yes or a no', () => {
    const audit = auditOf('audit-answer.json');
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: {
        ...audit,
        mixedIntent: {
          mixed: false,
          couldNotTell: 'maybe',
          reason: 'Could not tell.',
          files: [],
        },
      },
      droppedPaths: [],
      droppedFindings: 0,
      movedCoverage: 0,
      lostMixedClaim: false,
    });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe('cached_answer_unreadable');
  });

  it('carries the remainder of the ticket and the moved coverage through the round trip', () => {
    const audit = auditOf('audit-answer.json');
    const grounded = groundAudit(
      { ...audit, uncoveredCriteria: [] },
      ['src/export/report.ts'],
      CONTEXT,
    );
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: grounded.audit,
      droppedPaths: grounded.droppedPaths,
      droppedFindings: grounded.droppedFindings,
      movedCoverage: grounded.movedCoverage,
      lostMixedClaim: grounded.lostMixedClaim,
    });

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const skipped = parsed.value.audit.uncoveredCriteria.filter(
      (entry) => entry.reason === REASON_CRITERION_NOT_ANSWERED,
    );
    expect(skipped.map((entry) => entry.criterion)).toEqual([
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
    ]);
    expect(parsed.value.movedCoverage).toBe(0);
  });

  it('carries a moved coverage through the round trip', () => {
    const audit = auditOf('audit-answer-hallucinated.json');
    const grounded = groundAudit(audit, ['src/export/timezone.ts'], CONTEXT);
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: grounded.audit,
      droppedPaths: grounded.droppedPaths,
      droppedFindings: grounded.droppedFindings,
      movedCoverage: grounded.movedCoverage,
      lostMixedClaim: grounded.lostMixedClaim,
    });

    expect(grounded.movedCoverage).toBe(1);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.movedCoverage).toBe(1);
    const moved = parsed.value.audit.uncoveredCriteria.find(
      (entry) => entry.criterion === 'The export writes one file per invoice.',
    );
    expect(moved?.reason).toBe(REASON_COVERAGE_UNCONFIRMED);
  });

  it('is refused when the answer inside it is of a shape this version cannot read', () => {
    const parsed = parseCachedAudit({
      kind: 'answered',
      audit: { coveredCriteria: [] },
      droppedPaths: [],
      droppedFindings: 0,
      movedCoverage: 0,
      lostMixedClaim: false,
    });

    expect(parsed.ok).toBe(false);
  });

  it('is refused when it does not say what the grounding gate took out', () => {
    const parsed = parseCachedAudit({ kind: 'answered', audit: readFixture('audit-answer.json') });

    expect(parsed.ok).toBe(false);
  });
});

describe('the grounding gate', () => {
  it('takes out the paths the diff did not change', () => {
    const grounded = groundAudit(auditOf('audit-answer-hallucinated.json'), ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria[0]?.files).toEqual(['src/export/report.ts']);
    expect(grounded.droppedPaths).toEqual([
      'src/export/legacy/old-report.ts',
      'src/billing/invoice.ts',
    ]);
  });

  it('takes out a finding whose every path was taken out', () => {
    const grounded = groundAudit(auditOf('audit-answer-hallucinated.json'), ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.contradictions).toHaveLength(0);
    expect(grounded.droppedFindings).toBe(1);
  });

  it('leaves an answer alone when every path it named is in the diff', () => {
    const grounded = groundAudit(
      auditOf('audit-answer.json'),
      ['src/export/report.ts', 'src/export/timezone.ts', 'src/billing/invoice.ts'],
      CONTEXT,
    );

    expect(grounded.droppedPaths).toEqual([]);
    expect(grounded.droppedFindings).toBe(0);
    expect(grounded.audit.coveredCriteria).toHaveLength(1);
  });

  it('compares the paths by the spelling rule of the codebase', () => {
    const grounded = groundAudit(auditOf('audit-answer.json'), ['./src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria[0]?.files).toEqual(['src/export/report.ts']);
    expect(grounded.droppedPaths).toEqual([]);
  });

  it('turns a covered criterion nothing in the diff supports into an uncovered one', () => {
    const grounded = groundAudit(
      auditOf('audit-answer-hallucinated.json'),
      ['src/export/timezone.ts'],
      CONTEXT,
    );

    const uncovered = grounded.audit.uncoveredCriteria.find(
      (entry) => entry.criterion === 'The export writes one file per invoice.',
    );
    expect(uncovered?.reason).toBe(REASON_COVERAGE_UNCONFIRMED);
    expect(grounded.audit.coveredCriteria).toHaveLength(0);
  });

  it('takes out a criterion that is not on the ticket', () => {
    const audit = auditOf('audit-answer.json');
    const withAnotherCriterion: PrAudit = {
      ...audit,
      coveredCriteria: [
        ...audit.coveredCriteria,
        {
          criterion: 'The export sends an email when it is done.',
          evidence: 'report.ts sends an email.',
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(withAnotherCriterion, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria).toHaveLength(1);
    expect(grounded.droppedFindings).toBe(1);
  });

  it('takes out a decision that was never in the prompt', () => {
    const audit = auditOf('audit-answer.json');
    const withAnotherPage: PrAudit = {
      ...audit,
      contradictions: [
        {
          document: 'A page nobody sent',
          rule: 'Nothing is written on Fridays.',
          reason: 'The diff writes on a Friday.',
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(withAnotherPage, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.contradictions).toHaveLength(0);
    expect(grounded.droppedFindings).toBe(1);
  });

  it('moves a covered criterion that named no file at all to the uncovered list', () => {
    const audit = auditOf('audit-answer.json');
    const withoutFiles: PrAudit = {
      ...audit,
      coveredCriteria: [{ ...audit.coveredCriteria[0]!, files: [] }],
    };

    const grounded = groundAudit(withoutFiles, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria).toHaveLength(0);
    const uncovered = grounded.audit.uncoveredCriteria.find(
      (entry) => entry.criterion === 'The export writes one file per invoice.',
    );
    expect(uncovered?.reason).toBe(REASON_COVERAGE_WITHOUT_FILES);
  });

  it('forgives the spelling of a criterion the model paraphrased', () => {
    const audit = auditOf('audit-answer.json');
    const paraphrased: PrAudit = {
      ...audit,
      coveredCriteria: [
        {
          criterion: '"The export writes one file per invoice"',
          evidence: audit.coveredCriteria[0]!.evidence,
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(paraphrased, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria).toHaveLength(1);
    expect(grounded.droppedFindings).toBe(0);
  });

  it('puts a criterion of the ticket that the model did not mention in the uncovered list', () => {
    const audit = auditOf('audit-answer.json');
    const onlyOne: PrAudit = { ...audit, uncoveredCriteria: [] };

    const grounded = groundAudit(onlyOne, ['src/export/report.ts'], CONTEXT);

    const skipped = grounded.audit.uncoveredCriteria.filter(
      (entry) => entry.reason === REASON_CRITERION_NOT_ANSWERED,
    );
    expect(skipped.map((entry) => entry.criterion)).toEqual([
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
    ]);
  });

  it('keeps one criterion when the model called it covered and uncovered at once', () => {
    const audit = auditOf('audit-answer.json');
    const both: PrAudit = {
      ...audit,
      uncoveredCriteria: [
        ...audit.uncoveredCriteria,
        { criterion: 'The export writes one file per invoice.', reason: 'It does not.' },
      ],
    };

    const grounded = groundAudit(both, ['src/export/report.ts'], CONTEXT);

    const mentions = grounded.audit.uncoveredCriteria.filter(
      (entry) => entry.criterion === 'The export writes one file per invoice.',
    );
    expect(mentions).toHaveLength(0);
    expect(grounded.audit.coveredCriteria).toHaveLength(1);
  });

  it('keeps one criterion when the model also listed it as uncovered after it was moved', () => {
    const audit = auditOf('audit-answer-hallucinated.json');
    const both: PrAudit = {
      ...audit,
      uncoveredCriteria: [
        ...audit.uncoveredCriteria,
        { criterion: 'The export writes one file per invoice.', reason: 'It does not.' },
      ],
    };

    const grounded = groundAudit(both, ['src/export/timezone.ts'], CONTEXT);

    // The criterion was moved to the uncovered list with the reason of the
    // move, and the model's own copy of it is dropped: one criterion, one
    // reason.
    const mentions = grounded.audit.uncoveredCriteria.filter(
      (entry) => entry.criterion === 'The export writes one file per invoice.',
    );
    expect(mentions).toHaveLength(1);
    expect(mentions[0]?.reason).toBe(REASON_COVERAGE_UNCONFIRMED);
    expect(grounded.movedCoverage).toBe(1);
    expect(grounded.droppedFindings).toBeGreaterThan(0);
  });

  it('says it could not tell when a mixed-intent claim has no file left', () => {
    const audit = auditOf('audit-answer.json');
    const withMixedIntent: PrAudit = {
      ...audit,
      mixedIntent: {
        mixed: true,
        couldNotTell: false,
        reason: 'The diff is a bugfix and a refactor.',
        files: ['src/other/thing.ts'],
      },
    };

    const grounded = groundAudit(withMixedIntent, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.mixedIntent.couldNotTell).toBe(true);
    expect(grounded.audit.mixedIntent.mixed).toBe(false);
    expect(grounded.audit.mixedIntent.reason).toBe(REASON_MIXED_INTENT_UNTOLD);
  });

  it('leaves a blank line on the ticket out of the report', () => {
    const audit = auditOf('audit-answer.json');
    const withBlank: GroundingContext = {
      ...CONTEXT,
      criteria: [...CONTEXT.criteria, '   '],
    };

    const grounded = groundAudit(
      { ...audit, uncoveredCriteria: [] },
      ['src/export/report.ts'],
      withBlank,
    );

    expect(
      grounded.audit.uncoveredCriteria.some((entry) => entry.criterion.trim().length === 0),
    ).toBe(false);
  });

  it('forgives the number of a list in front of a criterion', () => {
    const audit = auditOf('audit-answer.json');
    const numbered: PrAudit = {
      ...audit,
      coveredCriteria: [
        {
          criterion: '1. The export writes one file per invoice.',
          evidence: audit.coveredCriteria[0]!.evidence,
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(numbered, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria).toHaveLength(1);
    expect(grounded.droppedFindings).toBe(0);
  });

  it('forgives the checkbox in front of a criterion the model copied', () => {
    const audit = auditOf('audit-answer.json');
    const checked: PrAudit = {
      ...audit,
      coveredCriteria: [
        {
          criterion: '- [x] The export writes one file per invoice.',
          evidence: audit.coveredCriteria[0]!.evidence,
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(checked, ['src/export/report.ts'], CONTEXT);

    expect(grounded.audit.coveredCriteria).toHaveLength(1);
    expect(grounded.droppedFindings).toBe(0);
  });

  it('takes out a criterion that is only a checkbox, because there is nothing behind it', () => {
    const audit = auditOf('audit-answer.json');
    const withCheckbox: GroundingContext = {
      ...CONTEXT,
      criteria: [...CONTEXT.criteria, '- [ ]'],
    };
    const aboutTheCheckbox: PrAudit = {
      ...audit,
      coveredCriteria: [
        {
          criterion: '- [ ]',
          evidence: 'report.ts writes a file.',
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(
      aboutTheCheckbox,
      ['src/export/report.ts'],
      withCheckbox,
    );

    expect(grounded.audit.coveredCriteria).toHaveLength(0);
    expect(grounded.droppedFindings).toBe(1);
  });

  it('takes out a decision about a page that has no title, because it cannot be named', () => {
    const audit = auditOf('audit-answer.json');
    const withUnnamedPage: GroundingContext = {
      ...CONTEXT,
      documents: [...CONTEXT.documents, ''],
    };
    const aboutTheUnnamedPage: PrAudit = {
      ...audit,
      contradictions: [
        {
          document: '',
          rule: 'Nothing is written on Fridays.',
          reason: 'The diff writes on a Friday.',
          files: ['src/export/report.ts'],
        },
      ],
    };

    const grounded = groundAudit(
      aboutTheUnnamedPage,
      ['src/export/report.ts'],
      withUnnamedPage,
    );

    expect(grounded.audit.contradictions).toHaveLength(0);
    expect(grounded.droppedFindings).toBe(1);
  });
});
