import { beforeEach, describe, expect, it, vi } from 'vitest';

import { compileBrief, readBrief } from './briefCompiler';
import type { BriefInput } from './briefCompiler';
import {
  PANEL_BADGE_COMPILED,
  PANEL_BADGE_EMPTY,
  PANEL_BADGE_UNKNOWN,
  REASON_COMMENTS_NOT_READABLE,
  REASON_COMMENTS_PARTIAL,
  REASON_COMMENTS_UNREADABLE,
  REASON_BUG_HISTORY_UNREADABLE,
  REASON_CRITERIA_UNREADABLE,
  REASON_PAGE_NOT_READABLE,
  REASON_PAGE_UNREADABLE,
  REASON_LINKS_NOT_READABLE,
  REASON_LINKS_UNREADABLE,
  REASON_PAGE_UNKNOWN,
  REASON_PANEL_BRIEF_EMPTY,
  REASON_PANEL_BRIEF_READY,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_TICKET_NOT_READABLE,
} from './reasons';
import { parsePrBrief } from '../../../../../src/core/pranataBrief';
import type { ConfluencePagePayload, JiraIssuePayload } from '../../../../../src/core/contextSlice';
import type { JiraIssueRead } from '../../api/jira';
import type { BugHistoryEntry } from '../../../../../src/core/riskRank';
import { adfToText } from '../../api/adf';

/**
 * The answer of a read, as the stand-ins of the clients give it.
 */
interface StandIn<T> {
  /** Whether the read answered. */
  ok: boolean;
  /** What it answered, when it answered. */
  value?: T;
  /** Why it did not answer, when it did not. */
  failure?: { code: string; status: number | null };
}

// The compiler reads the ticket through the clients of the app, and the
// clients talk to the platform. They are stood in for, so that the rules of
// the brief are read without a Forge runtime.
const fake = vi.hoisted(() => ({
  ticket: null as StandIn<JiraIssueRead> | null,
  comments: null as StandIn<{ comments: readonly unknown[]; complete: boolean }> | null,
  links: null as StandIn<{ links: readonly { url: string }[]; complete: boolean }> | null,
  page: null as StandIn<ConfluencePagePayload> | null,
  history: [] as BugHistoryEntry[],
  historyFailure: false,
}));

vi.mock('../../api/jira', () => ({
  readJiraIssue: async () =>
    fake.ticket ?? { ok: false, failure: { code: 'unreachable', status: null } },
  readJiraComments: async () =>
    fake.comments ?? { ok: false, failure: { code: 'unreachable', status: null } },
  readJiraRemoteLinks: async () =>
    fake.links ?? { ok: false, failure: { code: 'unreachable', status: null } },
}));

vi.mock('../../api/confluence', () => ({
  readConfluencePage: async () =>
    fake.page ?? { ok: false, failure: { code: 'unreachable', status: null } },
}));

// The compiler reads the bug history out of the database of this app, and
// the scope of the bug is read by the helper of the attribution, which talks
// to the model and to the store. They are stood in for, so that the rules of
// the brief are read without a Forge runtime.
vi.mock('@forge/sql', () => ({
  sql: {},
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: async () => ({}),
  list: async () => [],
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '../../../../../src/data/ownershipRepo',
  );
  return {
    ...actual,
    readBugHistory: async () => {
      if (fake.historyFailure) throw new Error('the store could not answer');
      return fake.history;
    },
    readBugHistoryByPrefix: async () => {
      if (fake.historyFailure) throw new Error('the store could not answer');
      return [];
    },
    readTopBugHistory: async () => {
      if (fake.historyFailure) throw new Error('the store could not answer');
      return fake.history;
    },
  };
});

/**
 * A ticket that carries its criteria in the field the app reads.
 */
const TICKET: JiraIssuePayload = {
  key: 'PROJ-1',
  fields: {
    summary: 'Export the invoices',
    description: 'The export runs in the timezone of the request.',
    customfield_10111: ['The export names the tenant.'],
  },
};

/**
 * The inputs of a compilation, with the parts a test does not care about
 * filled in.
 *
 * @param over the parts the test changes
 * @returns the inputs of the compilation
 */
function inputsOf(over: Partial<BriefInput> = {}): BriefInput {
  return {
    issueKey: 'PROJ-1',
    issue: TICKET,
    criteriaField: 'customfield_10111',
    unreadableCriteriaFields: [],
    unreadableFields: [],
    comments: [],
    commentsReadable: true,
    commentsComplete: true,
    linksReadable: true,
    page: null,
    pageKnown: true,
    pageLinked: false,
    pageReadable: false,
    compiledAt: '2026-12-05T09:00:00.000Z',
    ...over,
  };
}

/**
 * A ticket that was read, with the criteria in the field the app reads.
 *
 * @returns the read of a ticket that carries its criteria
 */
function readableTicket(): JiraIssueRead {
  return {
    issue: TICKET,
    refusedCriteriaFields: [],
    unreadableCriteriaFields: [],
    unreadableFields: [],
    siteHost: 'example.atlassian.net',
  };
}

/**
 * A page that carries an architecture section and a section about something
 * else.
 */
const PAGE: ConfluencePagePayload = {
  id: '42',
  title: 'Payments Architecture',
  body: {
    storage: {
      value: [
        '<h2>Payments Architecture</h2>',
        '<p>Never place currency conversion in controllers.</p>',
        '<h2>Release process</h2>',
        '<p>The release is cut on Friday.</p>',
      ].join(''),
    },
  },
};

describe('compiling the brief of a ticket', () => {
  beforeEach(() => {
    // Every read starts unanswered: a test that sets one of them says so
    // for that test alone.
    fake.ticket = null;
    fake.comments = null;
    fake.links = null;
    fake.page = null;
    fake.history = [];
    fake.historyFailure = false;
  });

  it('compiles the acceptance criteria of the ticket into the envelope', () => {
    const answer = compileBrief(inputsOf());

    expect(answer.view.state).toBe('compiled');
    expect(answer.view.badge).toBe(PANEL_BADGE_COMPILED);
    expect(answer.view.headline).toBe(REASON_PANEL_BRIEF_READY);
    expect(answer.view.brief).toContain('- [ ] [AC-1] The export names the tenant.');
    expect(answer.view.criteriaCount).toBe(1);
  });

  it('writes an envelope that the pull request app can read back', () => {
    const answer = compileBrief(inputsOf());

    const brief = parsePrBrief(answer.view.brief);
    expect(brief?.issueKey).toBe('PROJ-1');
    expect(brief?.source).toBe('tag');
    expect(brief?.acceptanceCriteria).toEqual(['The export names the tenant.']);
  });

  it('says that there is nothing to compile when the ticket carries no criteria', () => {
    const answer = compileBrief(
      inputsOf({
        issue: { key: 'PROJ-1', fields: { summary: 'Export the invoices' } },
        criteriaField: null,
      }),
    );

    expect(answer.view.state).toBe('empty');
    expect(answer.view.badge).toBe(PANEL_BADGE_EMPTY);
    expect(answer.view.headline).toBe(REASON_PANEL_BRIEF_EMPTY);
    expect(answer.view.brief).toBeNull();
  });

  it('says that it could not read the ticket when the ticket could not be read', () => {
    const answer = compileBrief(inputsOf({ issue: null }));

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.badge).toBe(PANEL_BADGE_UNKNOWN);
    expect(answer.view.headline).toBe(REASON_PANEL_STATE_UNREADABLE);
    expect(answer.view.brief).toBeNull();
  });

  it('says that this account may not read the ticket when the platform forbids the read', async () => {
    // The read runs as the person who is looking, so a refusal is a ticket
    // this account may not read — and the panel says that, rather than that
    // the ticket could not be read at all.
    fake.ticket = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await readBrief('PROJ-1');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.headline).toBe(REASON_TICKET_NOT_READABLE);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_TICKET_NOT_READABLE,
    );
  });

  it('says that this account may not read the ticket when the ticket is not there either', async () => {
    // Jira answers 404 for an issue the account may not read as well as for
    // one that is not there, so the two look the same from the outside. The
    // panel says the same thing for both: this account may not read it.
    fake.ticket = { ok: false, failure: { code: 'not_found', status: 404 } };

    const answer = await readBrief('PROJ-1');

    expect(answer.view.state).toBe('unknown');
    expect(answer.view.headline).toBe(REASON_TICKET_NOT_READABLE);
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_TICKET_NOT_READABLE,
    );
  });

  it('says that this account may not read the comments when the platform forbids the read', async () => {
    // The comments are read as the person who is looking, so a refusal is
    // about that account — and the panel says that, rather than that the
    // comments could not be read at all.
    fake.ticket = { ok: true, value: readableTicket() };
    fake.comments = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await readBrief('PROJ-1');

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_COMMENTS_NOT_READABLE,
    );
  });

  it('says that this account may not read the links when the platform forbids the read', async () => {
    // The links are read as the person who is looking, so a refusal is about
    // that account — and the page is not known because of it.
    fake.ticket = { ok: true, value: readableTicket() };
    fake.links = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await readBrief('PROJ-1');

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_LINKS_NOT_READABLE,
    );
  });

  it('says that this account may not read the page when the platform forbids the read', async () => {
    // The page is read as the person who is looking, so a refusal is about
    // that account — and the panel says that, rather than that the page
    // could not be read at all.
    fake.ticket = { ok: true, value: readableTicket() };
    fake.links = {
      ok: true,
      value: {
        links: [{ url: 'https://example.atlassian.net/wiki/pages/42' }],
        complete: true,
      },
    };
    fake.page = { ok: false, failure: { code: 'forbidden', status: 403 } };

    const answer = await readBrief('PROJ-1');

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_PAGE_NOT_READABLE,
    );
  });

  it('reads the criteria of a section of the description that names them', () => {
    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: {
            summary: 'Export the invoices',
            description: [
              '## Acceptance Criteria',
              '- The summary names the tenant.',
              '- The export runs in the timezone of the request.',
            ].join('\n'),
          },
        },
        criteriaField: null,
      }),
    );

    expect(answer.view.state).toBe('compiled');
    expect(answer.view.brief).toContain('- [ ] [AC-1] The summary names the tenant.');
    expect(answer.view.brief).toContain('- [ ] [AC-2] The export runs in the timezone of the request.');
  });

  it('reads the criteria of a comment that carries a checklist', () => {
    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: { summary: 'Export the invoices' },
        },
        criteriaField: null,
        comments: [{ body: '- [ ] The export names the tenant.', created: '2026-12-01T09:00:00.000Z' }],
      }),
    );

    expect(answer.view.state).toBe('compiled');
    expect(answer.view.brief).toContain('- [ ] [AC-1] The export names the tenant.');
  });

  it('carries a criterion that is written twice only once', () => {
    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: {
            summary: 'Export the invoices',
            description: ['## Acceptance Criteria', '- The export names the tenant.'].join('\n'),
          },
        },
        criteriaField: null,
      }),
    );

    expect(answer.view.criteriaCount).toBe(1);
  });

  it('carries the architecture rules of the page, and nothing else', () => {
    const answer = compileBrief(inputsOf({ page: PAGE, pageReadable: true }));

    expect(answer.view.rulesCount).toBe(1);
    expect(answer.view.brief).toContain('## Architecture Rules (Payments Architecture)');
    expect(answer.view.brief).toContain('Never place currency conversion in controllers.');
    expect(answer.view.brief).not.toContain('The release is cut on Friday.');
  });

  it('carries the items that are out of scope', () => {
    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: {
            summary: 'Export the invoices',
            description: ['## Out of Scope', '- Do not refactor the PDF renderer.'].join('\n'),
            customfield_10111: ['The export names the tenant.'],
          },
        },
      }),
    );

    expect(answer.view.outOfScopeCount).toBe(1);
    expect(answer.view.brief).toContain('## Out of Scope');
    expect(answer.view.brief).toContain('- Do not refactor the PDF renderer.');
  });

  it('says that it could not read the criteria when a field could not be read', () => {
    const answer = compileBrief(inputsOf({ unreadableCriteriaFields: ['customfield_10111'] }));

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_CRITERIA_UNREADABLE,
    );
  });

  it('says that it could not read the comments when they could not be read', () => {
    const answer = compileBrief(inputsOf({ commentsReadable: false }));

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_COMMENTS_UNREADABLE,
    );
  });

  it('says that it has only part of the comments when a part of them was read', () => {
    const answer = compileBrief(inputsOf({ commentsComplete: false }));

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_COMMENTS_PARTIAL,
    );
  });

  it('says that it could not read the links of the ticket when they could not be read', () => {
    const answer = compileBrief(inputsOf({ linksReadable: false, pageKnown: false }));

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_LINKS_UNREADABLE,
    );
  });

  it('says that the page of the ticket is not known when it could not be named', () => {
    const answer = compileBrief(inputsOf({ pageKnown: false, pageReadable: false }));

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_PAGE_UNKNOWN,
    );
  });

  it('says that the page of the ticket could not be read when the read failed', () => {
    // The ticket links to a page, and the page could not be read: the words
    // of it are missing, and the panel says so.
    const answer = compileBrief(
      inputsOf({ pageKnown: true, pageLinked: true, pageReadable: false }),
    );

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_PAGE_UNREADABLE,
    );
  });

  it('says nothing about a page when the ticket links to no page', () => {
    // A ticket that links to no Confluence page has no page to read: there is
    // nothing that was missed, and a warning about a page that was never
    // there is a warning about nothing.
    const answer = compileBrief(
      inputsOf({ pageKnown: true, pageLinked: false, pageReadable: false }),
    );

    expect(answer.degradations).toEqual([]);
    expect(answer.view.state).toBe('compiled');
  });

  it('says nothing about a page when a ticket without a page link is read', async () => {
    // The links were read and they name no page: the ticket links to no
    // Confluence page, and the brief compiles without a warning about a page
    // that does not exist.
    fake.ticket = { ok: true, value: readableTicket() };
    fake.comments = { ok: true, value: { comments: [], complete: true } };
    fake.links = { ok: true, value: { links: [], complete: true } };

    const answer = await readBrief('PROJ-1');

    expect(answer.view.state).toBe('compiled');
    expect(answer.degradations).toEqual([]);
  });

  it('says that the page could not be read when the ticket links to one', async () => {
    // The links name a page and the page could not be read: the warning is
    // about a page that is really there.
    fake.ticket = { ok: true, value: readableTicket() };
    fake.links = {
      ok: true,
      value: {
        links: [{ url: 'https://example.atlassian.net/wiki/pages/42' }],
        complete: true,
      },
    };
    fake.page = { ok: false, failure: { code: 'unreachable', status: null } };

    const answer = await readBrief('PROJ-1');

    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_PAGE_UNREADABLE,
    );
  });

  it('reads the criteria of a description that was written in rich text', () => {
    // A ticket that keeps its criteria in a rich-text description: the
    // criteria are written as bullets and as a checklist, and the text that
    // reaches the compiler carries the marks of both.
    const description = adfToText({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'The summary names the tenant.' }],
                },
              ],
            },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { state: 'DONE' },
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'The export runs in the timezone of the request.' }],
                },
              ],
            },
          ],
        },
      ],
    });

    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: { summary: 'Export the invoices', description },
        },
        criteriaField: null,
      }),
    );

    expect(answer.view.state).toBe('compiled');
    expect(answer.view.criteriaCount).toBe(2);
    expect(answer.view.brief).toContain('The summary names the tenant.');
    expect(answer.view.brief).toContain('The export runs in the timezone of the request.');
    // A ticket that links to no page carries no warning about a page.
    expect(answer.degradations).toEqual([]);
  });

  it('calls no model and writes nothing', () => {
    const answer = compileBrief(inputsOf());

    expect(answer.view.brief).not.toBeNull();
    expect(Object.keys(answer)).toEqual(['view', 'degradations']);
  });
});

describe('the historical bug risk in the brief', () => {
  it('carries the files that carried the most bugs', () => {
    const answer = compileBrief(
      inputsOf({
        issue: {
          key: 'PROJ-1',
          fields: {
            summary: 'The export of src/core/billing.ts is wrong',
            description: 'The export runs in the timezone of the request.',
            customfield_10111: ['The export names the tenant.'],
          },
        },
        bugHistory: [
          { path: 'src/core/billing.ts', bugCount: 3, lastBugAt: '2026-11-30T09:00:00.000Z' },
        ],
      }),
    );

    expect(answer.view.brief).toContain('## Historical Bug Risk');
    expect(answer.view.brief).toContain(
      '- `src/core/billing.ts` | bugs=3 | last=2026-11-30T09:00:00.000Z',
    );
  });

  it('carries no section when the history holds nothing', () => {
    const answer = compileBrief(inputsOf());

    expect(answer.view.brief).not.toContain('## Historical Bug Risk');
  });

  it('reads the history of the files of the ticket out of the database of the app', async () => {
    fake.ticket = { ok: true, value: readableTicket() };
    fake.history = [
      { path: 'src/core/billing.ts', bugCount: 2, lastBugAt: '2026-11-30T09:00:00.000Z' },
    ];

    const answer = await readBrief('PROJ-1');

    expect(answer.view.brief).toContain('- `src/core/billing.ts` | bugs=2');
  });

  it('says that it could not read the history when the store could not answer', async () => {
    fake.ticket = { ok: true, value: readableTicket() };
    fake.historyFailure = true;

    const answer = await readBrief('PROJ-1');

    expect(answer.view.brief).not.toContain('## Historical Bug Risk');
    expect(answer.degradations.map((degradation) => degradation.reason)).toContain(
      REASON_BUG_HISTORY_UNREADABLE,
    );
  });
});
