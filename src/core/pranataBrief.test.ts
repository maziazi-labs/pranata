import { describe, expect, it } from 'vitest';

import {
  BRIEF_END_TAG,
  BRIEF_TAG,
  MAX_BUG_HISTORY_ENTRIES,
  criteriaDigest,
  formatPrBrief,
  parsePrBrief,
} from './pranataBrief';

/**
 * The brief the builder of the site app writes, used by the tests below as
 * the one envelope every parser has to read.
 */
const BRIEF = formatPrBrief({
  issueKey: 'KAN-1',
  acceptanceCriteria: [
    'Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.',
    'Currency conversion logic must remain in `src/billing/` service layer.',
  ],
  rules: [{ title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' }],
  outOfScope: ['Do not refactor PDF rendering in this PR.'],
  compiledAt: '2026-12-05T07:30:00.000Z',
});

describe('the envelope of a brief', () => {
  it('opens with the tagged header that carries the ticket and the digest', () => {
    expect(BRIEF.startsWith(`<!-- ${BRIEF_TAG} issue=KAN-1 digest=`)).toBe(true);
    expect(BRIEF.endsWith(BRIEF_END_TAG)).toBe(true);
  });

  it('numbers the acceptance criteria in the order they were written', () => {
    expect(BRIEF).toContain('- [ ] [AC-1] Exported invoice timestamps');
    expect(BRIEF).toContain('- [ ] [AC-2] Currency conversion logic');
  });

  it('numbers the architecture rules in one sequence across the pages', () => {
    expect(BRIEF).toContain('## Architecture Rules (Payments Architecture)');
    expect(BRIEF).toContain('- [RULE-1] Never place currency conversion in controllers.');
  });

  it('writes the out-of-scope items as they were given', () => {
    expect(BRIEF).toContain('## Out of Scope');
    expect(BRIEF).toContain('- Do not refactor PDF rendering in this PR.');
  });

  it('carries the digest of the criteria in the header', () => {
    const digest = criteriaDigest([
      'Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.',
      'Currency conversion logic must remain in `src/billing/` service layer.',
    ]);
    expect(BRIEF).toContain(`digest=${digest}`);
  });

  it('leaves the out-of-scope section out when there is none', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-2',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });
    expect(brief).not.toContain('## Out of Scope');
    expect(brief).not.toContain('## Architecture Rules');
  });
});

describe('more than one architecture rule', () => {
  it('numbers two rules of one page in one sequence', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-3',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [
        { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
        { title: 'Payments Architecture', text: 'Never convert currency in resolvers.' },
      ],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief).toContain('- [RULE-1] Never place currency conversion in controllers.');
    expect(brief).toContain('- [RULE-2] Never convert currency in resolvers.');
  });

  it('numbers two rules of two pages in one sequence', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-4',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [
        { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
        { title: 'Billing Conventions', text: 'Round the amount at the edge of the service.' },
      ],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief).toContain('## Architecture Rules (Payments Architecture)');
    expect(brief).toContain('## Architecture Rules (Billing Conventions)');
    expect(brief).toContain('- [RULE-1] Never place currency conversion in controllers.');
    expect(brief).toContain('- [RULE-2] Round the amount at the edge of the service.');
  });

  it('reads two rules of one page back', () => {
    const brief = parsePrBrief(
      formatPrBrief({
        issueKey: 'KAN-5',
        acceptanceCriteria: ['The summary names the tenant.'],
        rules: [
          { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
          { title: 'Payments Architecture', text: 'Never convert currency in resolvers.' },
        ],
        compiledAt: '2026-12-05T07:30:00.000Z',
      }),
    );

    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
      { title: 'Payments Architecture', text: 'Never convert currency in resolvers.' },
    ]);
  });

  it('reads two rules of two pages back', () => {
    const brief = parsePrBrief(
      formatPrBrief({
        issueKey: 'KAN-6',
        acceptanceCriteria: ['The summary names the tenant.'],
        rules: [
          { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
          { title: 'Billing Conventions', text: 'Round the amount at the edge of the service.' },
        ],
        compiledAt: '2026-12-05T07:30:00.000Z',
      }),
    );

    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
      { title: 'Billing Conventions', text: 'Round the amount at the edge of the service.' },
    ]);
  });
});

describe('reading a brief out of a description', () => {
  it('reads back every part of the envelope that was written', () => {
    const brief = parsePrBrief(BRIEF);

    expect(brief).not.toBeNull();
    expect(brief?.issueKey).toBe('KAN-1');
    expect(brief?.compiledAt).toBe('2026-12-05T07:30:00.000Z');
    expect(brief?.acceptanceCriteria).toEqual([
      'Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.',
      'Currency conversion logic must remain in `src/billing/` service layer.',
    ]);
    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
    ]);
    expect(brief?.outOfScope).toEqual(['Do not refactor PDF rendering in this PR.']);
    expect(brief?.source).toBe('tag');
  });

  it('reads the digest of the header', () => {
    const brief = parsePrBrief(BRIEF);
    expect(brief?.digest).toBe(criteriaDigest(brief?.acceptanceCriteria ?? []));
  });

  it('reads an envelope that sits inside a longer description', () => {
    const description = `Fixes the invoice timezone.\n\n${BRIEF}\n\nReviewers: look at AC-1.`;
    const brief = parsePrBrief(description);

    expect(brief?.acceptanceCriteria).toHaveLength(2);
    expect(brief?.issueKey).toBe('KAN-1');
  });

  it('reads the criteria of a section a person wrote by hand', () => {
    const description = [
      '## Acceptance Criteria',
      '- [ ] The summary names the tenant.',
      '- [ ] The export runs in the timezone of the request.',
      '',
      '## Notes',
      '- Not a criterion.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.source).toBe('fallback');
    expect(brief?.acceptanceCriteria).toEqual([
      'The summary names the tenant.',
      'The export runs in the timezone of the request.',
    ]);
    expect(brief?.rules).toEqual([]);
  });

  it('reads the decisions and the out-of-scope items a person wrote by hand', () => {
    const description = [
      '## Acceptance Criteria',
      '- [ ] The summary names the tenant.',
      '',
      '## Architecture Rules (Payments Architecture)',
      '- Never place currency conversion in controllers.',
      '',
      '## Out of Scope',
      '- Do not refactor PDF rendering in this change.',
      '- The archive of last year.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
    ]);
    expect(brief?.outOfScope).toEqual([
      'Do not refactor PDF rendering in this change.',
      'The archive of last year.',
    ]);
  });

  it('reads a hand-written section whose items carry no checkbox', () => {
    const description = [
      '## Acceptance Criteria',
      '- The summary names the tenant.',
      '',
      '## Out of Scope',
      '- The archive of last year.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.outOfScope).toEqual(['The archive of last year.']);
  });

  it('reads no decision out of a section that is not one', () => {
    const description = [
      '## Acceptance Criteria',
      '- The summary names the tenant.',
      '',
      '## Notes',
      '- Not a rule.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.rules).toEqual([]);
    expect(brief?.outOfScope).toEqual([]);
  });

  it('reads the ticket out of the heading of a hand-written section', () => {
    const brief = parsePrBrief('## Acceptance Criteria (KAN-7)\n- [ ] The summary names the tenant.');
    expect(brief?.issueKey).toBe('KAN-7');
  });

  it('reads a hand-written checklist that carries no checkbox', () => {
    const brief = parsePrBrief('## Acceptance Criteria\n- The summary names the tenant.');
    expect(brief?.acceptanceCriteria).toEqual(['The summary names the tenant.']);
  });

  it('reads a criterion written with the marker of an asterisk', () => {
    const description = [
      '## Acceptance Criteria (KAN-1)',
      '* Export `applyDiscount` in `src/billing/invoice.ts`.',
      '* The export keeps the integer cents of the amount.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.source).toBe('fallback');
    expect(brief?.issueKey).toBe('KAN-1');
    expect(brief?.acceptanceCriteria).toEqual([
      'Export `applyDiscount` in `src/billing/invoice.ts`.',
      'The export keeps the integer cents of the amount.',
    ]);
  });

  it('reads a criterion written with the marker of a plus', () => {
    const description = [
      '## Acceptance Criteria',
      '+ The summary names the tenant.',
      '',
      '## Architecture Rules (Payments Architecture)',
      '+ Never place currency conversion in controllers.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.acceptanceCriteria).toEqual(['The summary names the tenant.']);
    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
    ]);
  });

  it('reads no item out of a line that carries no marker', () => {
    const description = [
      '## Acceptance Criteria',
      '***',
      'The summary names the tenant.',
      '*Not a criterion.',
    ].join('\n');

    expect(parsePrBrief(description)).toBeNull();
  });

  it('reads no item out of a rule of markdown', () => {
    const description = [
      '## Acceptance Criteria',
      '- The summary names the tenant.',
      '- - -',
      '* * *',
      '- The export runs in the timezone of the request.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.acceptanceCriteria).toEqual([
      'The summary names the tenant.',
      'The export runs in the timezone of the request.',
    ]);
  });

  it('reads a heading whose punctuation is escaped', () => {
    // A person who copies a heading out of a rendered document carries the
    // backslashes that escaped its punctuation. `## Acceptance Criteria
    // \(KAN-1\)` is the heading `## Acceptance Criteria (KAN-1)`, and the
    // section it names is the section of the acceptance criteria.
    const description = [
      '## Acceptance Criteria \\(KAN-1\\)',
      '* Export `applyDiscount` in `src/billing/invoice.ts`.',
      '* The export keeps the integer cents of the amount.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.source).toBe('fallback');
    expect(brief?.issueKey).toBe('KAN-1');
    expect(brief?.acceptanceCriteria).toEqual([
      'Export `applyDiscount` in `src/billing/invoice.ts`.',
      'The export keeps the integer cents of the amount.',
    ]);
  });

  it('reads the decisions and the out-of-scope items of an escaped heading', () => {
    const description = [
      '## Acceptance Criteria',
      '- The summary names the tenant.',
      '',
      '## Architecture Rules \\(Payments Architecture\\)',
      '- Never place currency conversion in controllers.',
      '',
      '## Out of Scope',
      '- Do not refactor PDF rendering in this change.',
    ].join('\n');
    const brief = parsePrBrief(description);

    expect(brief?.rules).toEqual([
      { title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' },
    ]);
    expect(brief?.outOfScope).toEqual(['Do not refactor PDF rendering in this change.']);
  });

  it('keeps the escapes of an item as they were written', () => {
    // Markdown does not undo an escape inside a code span, so a criterion
    // that carries a path keeps the backslash of the path.
    const description = ['## Acceptance Criteria', '- The export writes `C:\\logs` every night.'].join(
      '\n',
    );
    const brief = parsePrBrief(description);

    expect(brief?.acceptanceCriteria).toEqual(['The export writes `C:\\logs` every night.']);
  });

  it('finds no brief in a description that carries no criteria', () => {
    expect(parsePrBrief('Fixes the invoice timezone.')).toBeNull();
    expect(parsePrBrief('')).toBeNull();
    expect(parsePrBrief(null)).toBeNull();
    expect(parsePrBrief(undefined)).toBeNull();
  });

  it('finds no brief in an envelope that carries no criteria', () => {
    const empty = formatPrBrief({
      issueKey: 'KAN-3',
      acceptanceCriteria: [],
      rules: [{ title: 'Payments Architecture', text: 'Never place currency conversion in controllers.' }],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });
    expect(parsePrBrief(empty)).toBeNull();
  });

  it('does not read an envelope of a version it does not speak as a tagged brief', () => {
    const foreign = BRIEF.replace('pranata:brief:v1', 'pranata:brief:v9');
    const brief = parsePrBrief(foreign);

    // The tag is not the one this module speaks, so the envelope is not read
    // as one: no ticket, no digest. The criteria of the section are still
    // read, because a person wrote them and they are the contract.
    expect(brief?.source).toBe('fallback');
    expect(brief?.digest).toBeNull();
    expect(brief?.issueKey).toBe('KAN-1');
    expect(brief?.acceptanceCriteria).toHaveLength(2);
  });
});

describe('the section of the historical bug risk', () => {
  it('is left out when the brief carries no history', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-9',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief).not.toContain('## Historical Bug Risk');
  });

  it('writes the path, the number of bugs and the date of the last of them', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-10',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      bugHistory: [
        { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-11-30T09:00:00.000Z' },
      ],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief).toContain('## Historical Bug Risk');
    expect(brief).toContain('- `src/core/billing.ts` | bugs=3 | last=2026-11-30T09:00:00.000Z');
  });

  it('says that the history of a file is not dated when it is not', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-11',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      bugHistory: [{ path: 'src/core/billing.ts', bugCount: 1, lastBugAt: null }],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief).toContain('- `src/core/billing.ts` | bugs=1 | last=unknown');
  });

  it('carries at most ten entries', () => {
    const history = [];
    for (let index = 0; index < 14; index += 1) {
      history.push({
        path: `src/core/file-${index}.ts`,
        bugCount: index + 1,
        lastBugAt: '2026-11-30T09:00:00.000Z',
      });
    }

    const brief = formatPrBrief({
      issueKey: 'KAN-12',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      bugHistory: history,
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    expect(brief.match(/^- `/gm)).toHaveLength(MAX_BUG_HISTORY_ENTRIES);
  });

  it('is read back by the parser of the envelope', () => {
    const brief = formatPrBrief({
      issueKey: 'KAN-13',
      acceptanceCriteria: ['The summary names the tenant.'],
      rules: [],
      bugHistory: [
        { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-11-30T09:00:00.000Z' },
        { path: 'src/core/export.ts', bugCount: 1, lastBugAt: null },
      ],
      compiledAt: '2026-12-05T07:30:00.000Z',
    });

    const parsed = parsePrBrief(brief);

    expect(parsed?.bugHistory).toEqual([
      { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-11-30T09:00:00.000Z' },
      { path: 'src/core/export.ts', bugCount: 1, lastBugAt: null },
    ]);
  });

  it('is read back by the fallback reader of a description', () => {
    const description = [
      '## Acceptance Criteria',
      '- [ ] The summary names the tenant.',
      '',
      '## Historical Bug Risk',
      '- `src/core/billing.ts` | bugs=2 | last=2026-11-30T09:00:00.000Z',
    ].join('\n');

    const brief = parsePrBrief(description);

    expect(brief?.source).toBe('fallback');
    expect(brief?.bugHistory).toEqual([
      { path: 'src/core/billing.ts', bugCount: 2, lastBugAt: '2026-11-30T09:00:00.000Z' },
    ]);
  });

  it('is empty when the brief carries no history', () => {
    expect(parsePrBrief(BRIEF)?.bugHistory).toEqual([]);
  });
});

describe('the digest of the criteria', () => {
  it('is twelve lowercase hexadecimal characters', () => {
    expect(criteriaDigest(['The summary names the tenant.'])).toMatch(/^[0-9a-f]{12}$/);
  });

  it('is the same for the same criteria', () => {
    expect(criteriaDigest(['The summary names the tenant.'])).toBe(
      criteriaDigest(['The summary names the tenant.']),
    );
  });

  it('does not change when the criteria were only retyped', () => {
    expect(criteriaDigest(['The  summary names the tenant.'])).toBe(
      criteriaDigest(['The summary names the tenant.']),
    );
  });

  it('does not change when the criteria were reordered', () => {
    expect(criteriaDigest(['The first criterion.', 'The second criterion.'])).toBe(
      criteriaDigest(['The second criterion.', 'The first criterion.']),
    );
  });

  it('changes when a criterion changed', () => {
    expect(criteriaDigest(['The summary names the tenant.'])).not.toBe(
      criteriaDigest(['The summary names the account.']),
    );
  });
});
