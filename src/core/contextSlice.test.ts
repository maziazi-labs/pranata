import { describe, expect, it } from 'vitest';

import {
  TICKET_FIELDS,
  carriesAcceptanceCriteria,
  isTicketField,
  sliceExternalContext,
  slicedContextText,
} from './contextSlice';
import type { ConfluencePagePayload } from './contextSlice';
import {
  isConfluencePage,
  isJiraComments,
  isJiraIssue,
  readFixture,
} from './__fixtures__/readFixture';

/** The Jira issue the pull request belongs to. */
const issue = readFixture('jira-issue.json', isJiraIssue);

/** The same issue, with its criteria held in a custom field. */
const issueInCustomField = readFixture('jira-issue-custom-field.json', isJiraIssue);

/** The comments on that issue. */
const comments = readFixture('jira-comments.json', isJiraComments);

/** The Confluence page the pull request is checked against. */
const page = readFixture('confluence-page.json', isConfluencePage);

/** The same page, with one heading changed. */
const pageWithChangedHeading = readFixture('confluence-page-changed-heading.json', isConfluencePage);

/** The moment the pull request was created. */
const createdAt = '2026-11-23T10:00:00.000Z';

describe('sliceExternalContext — acceptance criteria', () => {
  it('reads the criteria of the issue', () => {
    const slice = sliceExternalContext({ jiraIssue: issue });
    expect(slice.acceptanceCriteria).toEqual([
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
      'The export writes one file per invoice.',
    ]);
  });

  it('reads the criteria from the field the caller names', () => {
    const slice = sliceExternalContext({ jiraIssue: issueInCustomField }, {
      acceptanceCriteriaField: 'customfield_10101',
    });
    expect(slice.acceptanceCriteria).toEqual([
      "The export respects the user's timezone.",
      'Currency conversion stays in the service layer.',
    ]);
  });

  it('reads criteria that were written as one block of text', () => {
    const slice = sliceExternalContext({
      jiraIssue: {
        fields: {
          acceptanceCriteria:
            '- [ ] The export respects the user timezone.\n- [x] The export writes one file per invoice.',
        },
      },
    });
    expect(slice.acceptanceCriteria).toEqual([
      'The export respects the user timezone.',
      'The export writes one file per invoice.',
    ]);
  });

  it('strips the bullet of a criterion that carries one', () => {
    const slice = sliceExternalContext({
      jiraIssue: {
        fields: { acceptanceCriteria: ['- [ ] The export writes one file per invoice.'] },
      },
    });

    expect(slice.acceptanceCriteria).toEqual(['The export writes one file per invoice.']);
  });

  it('strips a checkbox whole', () => {
    // A checkbox is `- [ ]` or `- [x]`, and the whole of it is markup: what
    // is left of a checkbox that was cut in half is a bracket, and a bracket
    // is not a criterion.
    const slice = sliceExternalContext({
      jiraIssue: { fields: { acceptanceCriteria: ['- [ ]'] } },
    });

    expect(slice.acceptanceCriteria).toEqual([]);
    expect(
      sliceExternalContext({
        jiraIssue: { fields: { acceptanceCriteria: ['- [ ] The export writes one file.'] } },
      }).acceptanceCriteria,
    ).toEqual(['The export writes one file.']);
  });

  it('reads no criteria from a value that is a bracket and nothing else', () => {
    expect(sliceExternalContext({ jiraIssue: { fields: { acceptanceCriteria: [']'] } } }).acceptanceCriteria).toEqual([]);
    expect(sliceExternalContext({ jiraIssue: { fields: { acceptanceCriteria: '[]' } } }).acceptanceCriteria).toEqual([]);
  });

  it('reads the criteria from the list when the named field carries none', () => {
    // The caller names a field that carries nothing: the field of the list
    // that carries the criteria is read then, so that the slice and the
    // picker do not disagree about the same payload.
    const slice = sliceExternalContext(
      {
        jiraIssue: {
          fields: {
            acceptanceCriteria: [],
            teamCriteria: ['The export uses the ticket timezone.'],
          },
        },
      },
      {
        acceptanceCriteriaField: 'acceptanceCriteria',
        acceptanceCriteriaFields: ['acceptanceCriteria', 'teamCriteria'],
      },
    );

    expect(slice.acceptanceCriteria).toEqual(['The export uses the ticket timezone.']);
  });

  it('does not read a field of the ticket as the criteria when it falls back', () => {
    // The list may name a field of the ticket: the fallback refuses it, the
    // way the picker refuses it.
    const slice = sliceExternalContext(
      {
        jiraIssue: {
          fields: {
            summary: 'Export respects the timezone',
            teamCriteria: ['The export uses the ticket timezone.'],
          },
        },
      },
      {
        acceptanceCriteriaField: 'acceptanceCriteria',
        acceptanceCriteriaFields: ['summary', 'teamCriteria'],
      },
    );

    expect(slice.acceptanceCriteria).toEqual(['The export uses the ticket timezone.']);
  });

  it('reads the criteria from the field of the site when the caller names none', () => {
    // The boundary asks for the fields of the criteria and carries the one
    // that has them. A slice that read one field only, and that field is not
    // the one the boundary carried, would answer that the ticket has no
    // criteria.
    const slice = sliceExternalContext({
      jiraIssue: {
        fields: {
          'customfield_10111': ["The export respects the user's timezone."],
          summary: 'Export respects the timezone',
        },
      },
    });

    expect(slice.acceptanceCriteria).toEqual(["The export respects the user's timezone."]);
  });

  it('degrades to an empty list when the issue carries no criteria', () => {
    expect(sliceExternalContext({ jiraIssue: { fields: { acceptanceCriteria: [] } } }).acceptanceCriteria).toEqual([]);
    expect(sliceExternalContext({ jiraIssue: { fields: {} } }).acceptanceCriteria).toEqual([]);
    expect(sliceExternalContext({}).acceptanceCriteria).toEqual([]);
  });

  it('does not read a field of the ticket as the criteria', () => {
    // The title, the description and the labels are the ticket's own fields.
    // A caller that names one of them as the field of the criteria gets no
    // criteria — the title is not the acceptance criteria of the ticket.
    const slice = sliceExternalContext(
      {
        jiraIssue: {
          fields: {
            summary: 'Export respects the timezone',
            description: 'The export uses the ticket timezone.',
            labels: ['export'],
          },
        },
      },
      { acceptanceCriteriaField: 'summary' },
    );

    expect(slice.acceptanceCriteria).toEqual([]);
  });

  it('does not pick a field of the ticket as the criteria', () => {
    const slice = sliceExternalContext({
      jiraIssue: {
        fields: {
          summary: 'Export respects the timezone',
          customfield_10111: ['The export uses the ticket timezone.'],
        },
      },
    });

    expect(slice.acceptanceCriteria).toEqual(['The export uses the ticket timezone.']);
  });

  it('reads the criteria from the field list the caller names', () => {
    // The caller says where its team keeps the criteria: the slice reads the
    // first of those fields that carries them, and not a field the boundary
    // never carried.
    const slice = sliceExternalContext(
      {
        jiraIssue: {
          fields: {
            customfield_10111: ['A criterion this field does not hold.'],
            teamCriteria: ['The export uses the ticket timezone.'],
          },
        },
      },
      { acceptanceCriteriaFields: ['teamCriteria', 'customfield_10111'] },
    );

    expect(slice.acceptanceCriteria).toEqual(['The export uses the ticket timezone.']);
  });

  it('reads no criteria from a field that carries a bullet and nothing else', () => {
    // The rule both layers use: a field whose lines are all empty once the
    // bullet is stripped carries no criteria.
    const slice = sliceExternalContext({
      jiraIssue: { fields: { customfield_10111: '- ' } },
    });

    expect(slice.acceptanceCriteria).toEqual([]);
  });
});

describe('the fields of a ticket', () => {
  it('names the title, the description and the labels', () => {
    expect(TICKET_FIELDS).toEqual(['summary', 'description', 'labels']);
  });

  it('knows a field of the ticket from another name', () => {
    expect(isTicketField('summary')).toBe(true);
    expect(isTicketField('description')).toBe(true);
    expect(isTicketField('labels')).toBe(true);
    expect(isTicketField('customfield_10111')).toBe(false);
  });
});

describe('carriesAcceptanceCriteria', () => {
  it('says a value that carries a criterion carries the criteria', () => {
    expect(carriesAcceptanceCriteria('One criterion')).toBe(true);
    expect(carriesAcceptanceCriteria(['One criterion'])).toBe(true);
    expect(carriesAcceptanceCriteria('- One criterion')).toBe(true);
  });

  it('says a value that carries no criterion carries none', () => {
    // The bullet is stripped before the question is asked: a field that
    // holds a bullet and nothing else holds no criterion.
    expect(carriesAcceptanceCriteria('- ')).toBe(false);
    expect(carriesAcceptanceCriteria(['  '])).toBe(false);
    expect(carriesAcceptanceCriteria('')).toBe(false);
    expect(carriesAcceptanceCriteria([])).toBe(false);
    expect(carriesAcceptanceCriteria(null)).toBe(false);
    expect(carriesAcceptanceCriteria(42)).toBe(false);
  });

  it('says a value that is a checkbox and nothing else carries none', () => {
    // The checkbox is stripped whole, and what is left of a checkbox that
    // was cut in half is a bracket: a bracket is not a criterion.
    expect(carriesAcceptanceCriteria('- [ ]')).toBe(false);
    expect(carriesAcceptanceCriteria('- [x]')).toBe(false);
    expect(carriesAcceptanceCriteria(']')).toBe(false);
    expect(carriesAcceptanceCriteria('[]')).toBe(false);
  });
});

describe('sliceExternalContext — comments', () => {
  it('keeps only the comments added after the pull request was created', () => {
    const slice = sliceExternalContext({ jiraComments: comments, prCreatedAt: createdAt });
    expect(slice.comments.map((comment) => comment.createdAt)).toEqual([
      '2026-11-23T11:40:00.000Z',
      '2026-11-24T08:05:00.000Z',
    ]);
  });

  it('names the author and keeps the text', () => {
    const slice = sliceExternalContext({ jiraComments: comments, prCreatedAt: createdAt });
    expect(slice.comments[0]?.author).toBe('Bao Tran');
    expect(slice.comments[0]?.body).toContain('keep the conversion in the service layer');
  });

  it('keeps every comment when the pull request carries no creation time', () => {
    const slice = sliceExternalContext({ jiraComments: comments });
    expect(slice.comments).toHaveLength(3);
  });

  it('leaves out a comment that carries no usable timestamp', () => {
    const slice = sliceExternalContext({
      jiraComments: [{ body: 'no timestamp' }],
      prCreatedAt: createdAt,
    });
    expect(slice.comments).toEqual([]);
  });

  it('degrades to an empty list when there are no comments', () => {
    expect(sliceExternalContext({ jiraComments: [], prCreatedAt: createdAt }).comments).toEqual([]);
    expect(sliceExternalContext({ prCreatedAt: createdAt }).comments).toEqual([]);
  });
});

describe('sliceExternalContext — Confluence sections', () => {
  it('keeps the sections whose heading matches a keyword', () => {
    const slice = sliceExternalContext({
      confluencePage: page,
      confluenceKeywords: ['timezone', 'file layout'],
    });

    expect(slice.confluenceSections.map((section) => section.heading)).toEqual([
      'Timezones',
      'File layout',
    ]);
  });

  it('keeps the text of a matched section, without its markup', () => {
    const slice = sliceExternalContext({
      confluencePage: page,
      confluenceKeywords: ['currency'],
    });

    expect(slice.confluenceSections[0]?.body).toBe(
      'Conversion happens once, in the service layer, and never in the export writer. The writer receives an amount that is already in the invoice currency.',
    );
  });

  it('reads a heading without regard to case', () => {
    const slice = sliceExternalContext({
      confluencePage: page,
      confluenceKeywords: ['RETRIES'],
    });
    expect(slice.confluenceSections.map((section) => section.heading)).toEqual(['Retries']);
  });

  it('changes with a changed heading', () => {
    const slice = sliceExternalContext({
      confluencePage: page,
      confluenceKeywords: ['timezone'],
    });
    const changed = sliceExternalContext({
      confluencePage: pageWithChangedHeading,
      confluenceKeywords: ['timezone'],
    });

    expect(slice.confluenceSections[0]?.heading).toBe('Timezones');
    expect(changed.confluenceSections[0]?.heading).toBe('Timezone handling');
    expect(slicedContextText(changed)).not.toBe(slicedContextText(slice));
  });

  it('degrades to an empty list when the page carries no body', () => {
    expect(
      sliceExternalContext({ confluencePage: { body: null }, confluenceKeywords: ['timezone'] })
        .confluenceSections,
    ).toEqual([]);
    expect(
      sliceExternalContext({
        confluencePage: { body: { storage: { value: '' } } },
        confluenceKeywords: ['timezone'],
      }).confluenceSections,
    ).toEqual([]);
  });

  it('matches a keyword that starts a word, and not one that starts inside a word', () => {
    const withCapitalisation: ConfluencePagePayload = {
      title: 'Capitalisation',
      body: { storage: { value: '<h1>Capitalisation</h1><p>The rules of capitalisation.</p>' } },
    };

    expect(
      sliceExternalContext({ confluencePage: withCapitalisation, confluenceKeywords: ['api'] })
        .confluenceSections,
    ).toEqual([]);
    expect(
      sliceExternalContext({
        confluencePage: withCapitalisation,
        confluenceKeywords: ['capitalisation'],
      }).confluenceSections.map((section) => section.heading),
    ).toEqual(['Capitalisation']);
  });

  it('degrades to an empty list when no keyword is given', () => {
    expect(sliceExternalContext({ confluencePage: page }).confluenceSections).toEqual([]);
    expect(
      sliceExternalContext({ confluencePage: page, confluenceKeywords: [] }).confluenceSections,
    ).toEqual([]);
  });
});

describe('sliceExternalContext — nothing to slice', () => {
  it('returns empty slices for a null context', () => {
    expect(sliceExternalContext(null)).toEqual({
      acceptanceCriteria: [],
      comments: [],
      confluenceSections: [],
    });
  });

  it('returns empty slices for an absent context', () => {
    expect(sliceExternalContext(undefined)).toEqual({
      acceptanceCriteria: [],
      comments: [],
      confluenceSections: [],
    });
  });

  it('returns empty slices for an issue without fields', () => {
    expect(sliceExternalContext({ jiraIssue: { fields: null } }).acceptanceCriteria).toEqual([]);
  });
});
