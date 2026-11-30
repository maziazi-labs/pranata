import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { sliceExternalContext, slicedContextText } from './contextSlice';
import type {
  ConfluencePagePayload,
  JiraCommentPayload,
  JiraIssuePayload,
} from './contextSlice';

/** The Jira issue the pull request belongs to. */
const issue = JSON.parse(
  readFileSync(new URL('./__fixtures__/jira-issue.json', import.meta.url), 'utf8'),
) as JiraIssuePayload;

/** The same issue, with its criteria held in a custom field. */
const issueInCustomField = JSON.parse(
  readFileSync(new URL('./__fixtures__/jira-issue-custom-field.json', import.meta.url), 'utf8'),
) as JiraIssuePayload;

/** The comments on that issue. */
const comments = JSON.parse(
  readFileSync(new URL('./__fixtures__/jira-comments.json', import.meta.url), 'utf8'),
) as JiraCommentPayload[];

/** The Confluence page the pull request is checked against. */
const page = JSON.parse(
  readFileSync(new URL('./__fixtures__/confluence-page.json', import.meta.url), 'utf8'),
) as ConfluencePagePayload;

/** The same page, with one heading changed. */
const pageWithChangedHeading = JSON.parse(
  readFileSync(new URL('./__fixtures__/confluence-page-changed-heading.json', import.meta.url), 'utf8'),
) as ConfluencePagePayload;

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

  it('degrades to an empty list when the issue carries no criteria', () => {
    expect(sliceExternalContext({ jiraIssue: { fields: { acceptanceCriteria: [] } } }).acceptanceCriteria).toEqual([]);
    expect(sliceExternalContext({ jiraIssue: { fields: {} } }).acceptanceCriteria).toEqual([]);
    expect(sliceExternalContext({}).acceptanceCriteria).toEqual([]);
  });
});

describe('sliceExternalContext — comments', () => {
  it('keeps only the comments added after the pull request was created', () => {
    const slice = sliceExternalContext({ jiraComments: comments, prCreatedAt: createdAt });
    expect(slice.comments.map((comment) => comment.createdAt)).toEqual([
      '2026-11-23T11:40:00.000+0000',
      '2026-11-24T08:05:00.000+0000',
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
