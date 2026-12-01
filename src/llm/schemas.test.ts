import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  AUDIT_TOOL,
  BUG_RANKING_TOOL,
  LLM_TOOL_NAMES,
  OVERLAP_SUMMARY_TOOL,
  READING_GUIDE_TOOL,
  groundAudit,
  parsePrAudit,
} from './schemas';

/** Reads a fixture from the folder next to this file. */
function readFixture(name: string): unknown {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'),
  );
  return raw;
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
});

describe('the parser of the audit', () => {
  it('reads an answer the model filled in', () => {
    const parsed = parsePrAudit(readFixture('audit-answer.json'));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.coveredCriteria).toHaveLength(1);
    expect(parsed.value.uncoveredCriteria).toHaveLength(2);
    expect(parsed.value.mixedIntent.mixed).toBe(false);
    expect(parsed.value.contradictions).toHaveLength(0);
  });

  it('refuses an answer it cannot read, and says why', () => {
    const parsed = parsePrAudit(readFixture('audit-answer-malformed.json'));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason.length).toBeGreaterThan(0);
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
});

describe('the grounding gate', () => {
  it('takes out the paths the diff did not change', () => {
    const parsed = parsePrAudit(readFixture('audit-answer-hallucinated.json'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const grounded = groundAudit(parsed.value, ['src/export/report.ts']);

    expect(grounded.audit.coveredCriteria[0]?.files).toEqual(['src/export/report.ts']);
    expect(grounded.droppedPaths).toEqual([
      'src/export/legacy/old-report.ts',
      'src/billing/invoice.ts',
    ]);
  });

  it('takes out a finding whose every path was taken out', () => {
    const parsed = parsePrAudit(readFixture('audit-answer-hallucinated.json'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const grounded = groundAudit(parsed.value, ['src/export/report.ts']);

    expect(grounded.audit.contradictions).toHaveLength(0);
    expect(grounded.droppedFindings).toBe(1);
  });

  it('leaves an answer alone when every path it named is in the diff', () => {
    const parsed = parsePrAudit(readFixture('audit-answer.json'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const grounded = groundAudit(parsed.value, [
      'src/export/report.ts',
      'src/export/timezone.ts',
      'src/billing/invoice.ts',
    ]);

    expect(grounded.droppedPaths).toEqual([]);
    expect(grounded.droppedFindings).toBe(0);
    expect(grounded.audit.coveredCriteria).toHaveLength(1);
  });
});
