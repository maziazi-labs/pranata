import { describe, expect, it } from 'vitest';

import { buildAuditPrompt } from './prompts';

describe('the audit prompt', () => {
  const prompt = buildAuditPrompt({
    issueKey: 'PROJ-114',
    acceptanceCriteria: [
      "The export respects the user's timezone.",
      'The export writes one file per invoice.',
    ],
    writtenRules: [{ title: 'Payments Architecture', rule: 'Currency conversion stays in the service layer.' }],
    changedFiles: ['src/export/report.ts'],
    packedDiff: '@@ -1,2 +1,3 @@\n+const file = writeInvoice(invoice);',
    packedNote: 'Two files were left out of the diff.',
  });

  it('puts the stable text first and the diff last', () => {
    const decisions = prompt.user.indexOf('### Decisions written down');
    const criteria = prompt.user.indexOf('### Acceptance criteria on PROJ-114');
    const diff = prompt.user.indexOf('### Changed files');

    expect(decisions).toBeGreaterThanOrEqual(0);
    expect(criteria).toBeGreaterThan(decisions);
    expect(diff).toBeGreaterThan(criteria);
  });

  it('names the tool the model has to fill, and the rule about changed files', () => {
    expect(prompt.system).toContain('submit_pr_audit');
    expect(prompt.system).toContain('Name only the files the diff changed.');
  });

  it('says what was left out of the diff, so the model does not answer as if it saw everything', () => {
    expect(prompt.user).toContain('### What is missing from the diff');
    expect(prompt.user).toContain('Two files were left out of the diff.');
  });

  it('leaves out a section that has nothing in it', () => {
    const small = buildAuditPrompt({
      issueKey: 'PROJ-114',
      acceptanceCriteria: [],
      writtenRules: [],
      changedFiles: ['src/export/report.ts'],
      packedDiff: '',
      packedNote: null,
    });

    expect(small.user).not.toContain('### Decisions written down');
    expect(small.user).not.toContain('### Acceptance criteria');
    expect(small.user).toContain('### Changed files');
  });
});
