import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assignJiraIssue,
  canReadJiraIssue,
  findConfluencePageInRemoteLinks,
  pickAcceptanceCriteriaField,
  readIssuesMentioningModule,
  readJiraComments,
  readJiraIssue,
  readJiraRemoteLinks,
} from './jira';
import type { JiraIssuePayload } from '../../../../src/core/contextSlice';

/**
 * The stand-in for `@forge/api`.
 *
 * The client asks for one path at a time, so the stand-in answers with one
 * queued body per call, in the order the calls come. A call that was not
 * queued throws: a test that does not expect a call should fail rather than
 * read an answer it never arranged.
 *
 * The stand-in for `route` behaves like the real one: a path is written as
 * it is, a query is written as it is encoded, and a parameter that would
 * change the path is refused — by throwing, as the real one does. A test
 * therefore sees the path the platform would see, and a client that sends an
 * unsafe path fails its own test.
 */
const fake = vi.hoisted(() => {
  const calls: { method: string; url: string; options?: unknown }[] = [];
  const queues = new Map<string, { status: number; body: string }[]>();
  return { calls, queues };
});

vi.mock('@forge/api', () => {
  const asRoute = (value: unknown): { value: string } | null => {
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as { value?: unknown };
    return typeof candidate.value === 'string' ? { value: candidate.value } : null;
  };

  const buildRoute = (
    template: TemplateStringsArray,
    ...parameters: unknown[]
  ): { value: string } => {
    let mode: 'path' | 'query' = 'path';
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      const fragment = template[index] ?? '';
      if (fragment.includes('?') || fragment.includes('#')) mode = 'query';
      result += fragment;
      if (index >= parameters.length) break;

      const parameter = parameters[index];
      if (parameter instanceof URLSearchParams) {
        result += parameter.toString();
        continue;
      }

      const route = asRoute(parameter);
      if (mode === 'query') {
        result += encodeURIComponent(route === null ? String(parameter) : route.value);
        continue;
      }
      if (route !== null) {
        result += route.value;
        continue;
      }

      const text = String(parameter);
      if (/[/?#\\]/.test(text) || text.includes('..')) {
        throw new Error('Disallowing path manipulation attempt.');
      }
      result += text;
    }
    return { value: result };
  };

  const respond = async (method: string, url: string, options?: unknown) => {
    fake.calls.push({ method, url, options });
    const queue = fake.queues.get(method);
    const next = queue?.shift();
    if (next === undefined) {
      throw new Error(`unexpected ${method} call: ${url}`);
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => next.body,
      headers: { get: () => null },
    };
  };

  const urlOf = (path: { value: string } | string): string =>
    typeof path === 'string' ? path : path.value;

  return {
    default: {
      // The site app reads as the person who is looking, and as nobody else:
      // the app's own grant answers for everybody and guards nothing. A read
      // that asks for it fails the test, rather than falling back to it.
      asApp: () => {
        throw new Error('the site app may not read as the app');
      },
      asUser: () => ({
        requestJira: (path: { value: string } | string, options?: unknown) =>
          respond('jira-user', urlOf(path), options),
      }),
    },
    route: buildRoute,
  };
});

/** Queues one answer for the next call of a method. */
function queue(method: string, status: number, body: string): void {
  const list = fake.queues.get(method) ?? [];
  list.push({ status, body });
  fake.queues.set(method, list);
}

/** A document of one paragraph of words. */
function document(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

describe('the Jira client', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
  });

  it('reads an issue', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        id: '10001',
        fields: { summary: 'Export respects the timezone', labels: ['export'] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.key).toBe('PROJ-114');
    expect(answer.value.issue.id).toBe('10001');
    expect(answer.value.issue.fields?.summary).toBe('Export respects the timezone');
    expect(answer.value.refusedCriteriaFields).toEqual([]);
  });

  it('asks for the fields it needs', async () => {
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));

    await readJiraIssue('PROJ-114');

    // The fields of a query are written as they are encoded, so the commas
    // between them arrive as `%2C`.
    expect(fake.calls[0]?.url).toBe(
      '/rest/api/3/issue/PROJ-114?fields=summary%2Cdescription%2Clabels%2Ccustomfield_10111%2CacceptanceCriteria',
    );
  });

  it('refuses a key that is not an issue key', async () => {
    const answer = await readJiraIssue('../../other');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses a key that holds a dot', async () => {
    // A dot has a meaning in a path: a key that holds one would change the
    // path that is called.
    const answer = await readJiraIssue('PROJ.114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('reads a key that is written in lower case', async () => {
    // A key in lower case holds no character that has a meaning in a path:
    // it is read as it is written, and the site says whether it knows it.
    queue('jira-user', 200, JSON.stringify({ key: 'proj-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('proj-114');

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.url).toContain('/rest/api/3/issue/proj-114?');
  });

  it('asks for a field one time only', async () => {
    // The caller named a field of the ticket as a field of the criteria: the
    // query names every field one time, because a query that names a field
    // twice is not a shape the API documents.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    await readJiraIssue('PROJ-114', ['summary']);

    expect(fake.calls[0]?.url).toBe('/rest/api/3/issue/PROJ-114?fields=summary%2Cdescription%2Clabels');
  });

  it('says the answer could not be read when it is not a record', async () => {
    // The site answered 200 with a body that is not a ticket: the answer is
    // there and unreadable, which is not the same as no answer.
    queue('jira-user', 200, JSON.stringify(['not', 'a', 'ticket']));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('names a criteria field whose document could not be read whole', async () => {
    // The criteria are written as a document, and the document holds a node
    // this client cannot read: the words of the document would be missing,
    // so the field is named and not carried.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: {
          summary: 'A ticket',
          customfield_10111: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'A criterion' }] },
              'not a node',
            ],
          },
        },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual([
      'customfield_10111',
      'acceptanceCriteria',
    ]);
    expect(answer.value.issue.fields?.['customfield_10111']).toBeUndefined();
  });

  it('names a refused field of the ticket once', async () => {
    // The caller named a field of the ticket as a field of the criteria, and
    // the site refused it: the field is named among the criteria, and it is
    // not named again among the fields of the ticket.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { labels: [] } }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114', ['summary']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.refusedCriteriaFields).toEqual(['summary']);
    expect(answer.value.unreadableFields).toEqual(['description']);
    expect(answer.value.unreadableCriteriaFields).toEqual([]);
  });

  it('reads a key whose project holds an underscore', async () => {
    // A project key may hold an underscore: such a ticket is a ticket, and
    // refusing it would send the whole check to unknown.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ_1-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ_1-114');

    expect(answer.ok).toBe(true);
    expect(fake.calls[0]?.url).toContain('/rest/api/3/issue/PROJ_1-114?');
  });

  it('names every field of the ticket when the answer carries no fields at all', async () => {
    // One shape of answer has one answer: the site answered, and the answer
    // carries no fields at all. Nothing of the ticket is known to be there,
    // so every field of it is named — and the read goes on.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114' }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['summary', 'description', 'labels']);
    expect(answer.value.unreadableCriteriaFields).toEqual([
      'customfield_10111',
      'acceptanceCriteria',
    ]);
    expect(answer.value.refusedCriteriaFields).toEqual([]);
  });

  it('says the platform forbade the read when it answers 403', async () => {
    queue('jira-user', 403, '{"message":"no"}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });

  it('reads a description that is written as a document', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: {
          summary: 'Export respects the timezone',
          description: document('The export uses the ticket timezone.'),
        },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.description).toContain(
      'The export uses the ticket timezone.',
    );
  });

  it('reads the acceptance criteria as text', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: {
          customfield_10111: document('The export uses the ticket timezone.'),
        },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.['customfield_10111']).toContain(
      'The export uses the ticket timezone.',
    );
  });

  it('reads the acceptance criteria as a list, and keeps the list', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { customfield_10111: ['The export uses the ticket timezone.'] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.['customfield_10111']).toEqual([
      'The export uses the ticket timezone.',
    ]);
  });

  it('does not carry a summary that is not a text against its type', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({ key: 'PROJ-114', fields: { summary: null, labels: ['export'] } }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.summary).toBeUndefined();
    expect(answer.value.issue.fields?.['labels']).toEqual(['export']);
  });

  it('asks again without the criteria fields when the site refuses them', async () => {
    queue('jira-user', 400, '{"errorMessages":["Field customfield_10111 does not exist"]}');
    queue(
      'jira-user',
      200,
      JSON.stringify({ key: 'PROJ-114', fields: { summary: 'Export respects the timezone' } }),
    );
    queue('jira-user', 400, '{"errorMessages":["Field customfield_10111 does not exist"]}');
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'Export respects the timezone', acceptanceCriteria: 'One criterion' },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.summary).toBe('Export respects the timezone');
    expect(answer.value.issue.fields?.['acceptanceCriteria']).toBe('One criterion');
    expect(answer.value.refusedCriteriaFields).toEqual(['customfield_10111']);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114?fields=summary%2Cdescription%2Clabels',
    );
    // Each criteria field is asked for on its own, so that a field the site
    // does not have does not take the other fields with it.
    expect(fake.calls[2]?.url).toBe('/rest/api/3/issue/PROJ-114?fields=customfield_10111');
    expect(fake.calls[3]?.url).toBe('/rest/api/3/issue/PROJ-114?fields=acceptanceCriteria');
  });

  it('asks for every criteria field, and takes the one that carries them', async () => {
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue(
      'jira-user',
      200,
      JSON.stringify({ key: 'PROJ-114', fields: { summary: 'Export respects the timezone' } }),
    );
    // The first field is there but empty, and the second one carries the
    // criteria: a client that stopped at the first field would say that the
    // ticket has none.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { customfield_10111: null } }));
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { acceptanceCriteria: ['The export uses the ticket timezone.'] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.['acceptanceCriteria']).toEqual([
      'The export uses the ticket timezone.',
    ]);
    expect(answer.value.refusedCriteriaFields).toEqual([]);
    expect(fake.calls).toHaveLength(4);
  });

  it('names every criteria field the site refused', async () => {
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.refusedCriteriaFields).toEqual([
      'customfield_10111',
      'acceptanceCriteria',
    ]);
    expect(answer.value.unreadableCriteriaFields).toEqual([]);
  });

  it('names a criteria field it cannot read', async () => {
    // The site answered for both fields and carried one of them: the field
    // it could not read is named, and so is the field it did not carry.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: {
          customfield_10111: [{ text: 'The export uses the ticket timezone.' }],
        },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual([
      'customfield_10111',
      'acceptanceCriteria',
    ]);
    expect(answer.value.issue.fields?.['customfield_10111']).toBeUndefined();
  });

  it('names a criteria field the site answered for without carrying', async () => {
    // The site answered 200 for a field it did not send: whether the field
    // is there is not known, and a field that is not known to be there is
    // not a ticket without criteria.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual([
      'customfield_10111',
      'acceptanceCriteria',
    ]);
    expect(answer.value.issue.fields?.['customfield_10111']).toBeUndefined();
  });

  it('names a criteria field a probe answered for without carrying', async () => {
    // The site refused the request that asked for the criteria, and the
    // probe that asked for one field on its own answered 200 without it.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['customfield_10111']);
    expect(answer.value.refusedCriteriaFields).toEqual(['acceptanceCriteria']);
  });

  it('asks for a bounded number of criteria fields', async () => {
    // A caller that names a long list of fields does not get a long list of
    // calls: the fields beyond the bound are not asked for, and they are
    // named, because the criteria may live in one of them.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { one: 'One criterion' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { two: 'Two criteria' } }));

    const answer = await readJiraIssue('PROJ-114', ['one', 'two', 'three', 'four', 'five']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    // The request that was refused, the issue without the criteria and one
    // read for each field that was asked for.
    expect(fake.calls).toHaveLength(4);
    expect(answer.value.unreadableCriteriaFields).toEqual(['three', 'four', 'five']);
  });

  it('does not carry a field it did not ask for', async () => {
    // The site volunteered a field beyond the bound of the read: the field is
    // named as one this client could not read, and the answer may not carry
    // it as well — the two answers would contradict each other.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket', three: 'Three' } }));

    const answer = await readJiraIssue('PROJ-114', ['one', 'two', 'three']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['one', 'two', 'three']);
    expect(answer.value.issue.fields?.['three']).toBeUndefined();
  });

  it('does not carry a field of the site that nobody asked for', async () => {
    // The site volunteered a field of its own that this client did not ask
    // for. It is not carried: it would travel in the answer in a shape
    // nobody read, and the shape of the acceptance criteria is read by name
    // — a field nobody looked for may not become the criteria of the ticket.
    // It is named instead, like every other field this client could not read.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: [], status: 'Open' },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['status']);
    expect(answer.value.issue.fields?.['status']).toBeUndefined();
  });

  it('does not let a field the site volunteered become the criteria of the ticket', async () => {
    // The caller named one field for the criteria, and the site carried
    // another one that carries them as well. The field that was named is the
    // one that is read; the other is not read, and it is named.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: [], acceptanceCriteria: 'A criterion' },
      }),
    );

    const answer = await readJiraIssue('PROJ-114', ['customfield_10111']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.['acceptanceCriteria']).toBeUndefined();
    expect(answer.value.unreadableFields).toEqual(['acceptanceCriteria']);
  });

  it('names a probe that could not be read, and does not lose the other fields', async () => {
    // One of the two fields the site refused to answer for could not be read
    // at all: the site answered with an error. One field that could not be
    // read does not take the other fields with it — the field is named, the
    // ticket is read, and the field that answered is read as the criteria.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket', labels: [] } }));
    queue('jira-user', 500, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { acceptanceCriteria: 'A criterion' } }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['customfield_10111']);
    expect(answer.value.refusedCriteriaFields).toEqual([]);
    expect(answer.value.issue.fields?.summary).toBe('A ticket');
    expect(answer.value.issue.fields?.['acceptanceCriteria']).toBe('A criterion');
  });

  it('names a title the site carried empty', async () => {
    // A ticket always has a title: a site that carries an empty one has not
    // told this client what the ticket is about, and the title is named.
    queue(
      'jira-user',
      200,
      JSON.stringify({ key: 'PROJ-114', fields: { summary: '', description: null, labels: [] } }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['summary']);
    expect(answer.value.issue.fields?.summary).toBeUndefined();
  });

  it('names the labels when the site carried nothing at all', async () => {
    // `null` is not a list of labels: the labels are not known, and they are
    // named — a ticket without labels is not a ticket whose labels could not
    // be read.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: null },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['labels']);
    expect(answer.value.issue.fields?.['labels']).toBeUndefined();
  });

  it('carries the labels in the shape the core declares', async () => {
    // The labels are a list of texts, and the core declares them as such: a
    // caller reads them without casting them.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: ['export'] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    const labels: string[] | undefined = answer.value.issue.fields?.labels;
    expect(labels).toEqual(['export']);
  });

  it('names the fields of the ticket that the site did not carry', async () => {
    // The site answered 200 and did not send the description and the labels:
    // whether they are empty is not known, and a ticket whose summary could
    // not be read is not a ticket that has one.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['description', 'labels']);
  });

  it('names the fields of the ticket that the site carried in a shape it cannot read', async () => {
    // The site carried all three fields, and none of them is a shape this
    // client can read: a title that is not a text, a description that is
    // neither a text nor a document, labels that are not a list of texts. A
    // field this client cannot read is a field that is not known — the same
    // answer the criteria path gives.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 42, description: {}, labels: 'export' },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['summary', 'description', 'labels']);
    expect(answer.value.issue.fields?.summary).toBeUndefined();
    expect(answer.value.issue.fields?.description).toBeUndefined();
    expect(answer.value.issue.fields?.['labels']).toBeUndefined();
  });

  it('names the labels when the site carried them as something else than a list of texts', async () => {
    // The labels are a list of texts: a list that carries something else is
    // not a list of labels, and it is not an empty list either.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', labels: ['export', 7] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['description', 'labels']);
    expect(answer.value.issue.fields?.['labels']).toBeUndefined();
  });

  it('carries the fields of the ticket that the site carried as empty', async () => {
    // The site carried the description and the labels and both are empty:
    // the ticket has no description and no labels, and that is known.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: [] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual([]);
    expect(answer.value.issue.fields?.description).toBeNull();
    expect(answer.value.issue.fields?.['labels']).toEqual([]);
  });

  it('names the fields of the ticket that the site did not carry, when it refused the criteria', async () => {
    // The site refused the request that asked for the criteria, and the issue
    // it answered with carried only the title: the fields it did not carry are
    // named here too, and not only in the path where the site answered at
    // once.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['description', 'labels']);
  });

  it('reads the ticket field when the caller named it as a field of the criteria', async () => {
    // The caller named a field of the ticket as a field of the criteria: the
    // ticket's own field is the one that is read, and the criteria of that
    // field are not read as criteria — which is said, and not hidden.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', labels: ['export'] },
      }),
    );

    const answer = await readJiraIssue('PROJ-114', ['summary']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.issue.fields?.summary).toBe('A ticket');
    expect(answer.value.issue.fields?.['labels']).toEqual(['export']);
    expect(answer.value.unreadableCriteriaFields).toEqual(['summary']);
  });

  it('names a field of the ticket that the caller named as a field of the criteria once', async () => {
    // The site did not carry the title, and the caller named the title as a
    // field of the criteria. One thing went wrong, and it is named once: the
    // check asks about the criteria first, and the title is not named again
    // among the fields of the ticket.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { labels: [] } }));

    const answer = await readJiraIssue('PROJ-114', ['summary']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['summary']);
    expect(answer.value.unreadableFields).toEqual(['description']);
  });

  it('does not let a field of the prototype change the prototype of the world', async () => {
    // The site sent a field whose name is a name every object carries. The
    // field is carried under its own name in an object of no prototype, and
    // the prototype of the world is not changed by it.
    queue(
      'jira-user',
      200,
      '{"key":"PROJ-114","fields":{"summary":"A ticket","__proto__":"A criterion"}}',
    );

    const answer = await readJiraIssue('PROJ-114', ['__proto__']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(Object.getPrototypeOf(answer.value.issue.fields ?? {})).toBeNull();
    expect(({} as Record<string, unknown>)['__proto__']).not.toBe('A criterion');
    expect((Object.prototype as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(answer.value.issue.fields?.['__proto__']).toBe('A criterion');
  });

  it('reads a field the site carried as empty as empty, and not as unknown', async () => {
    // The site carried the field and it was empty: the ticket has no
    // criteria in it, which is not the same as criteria this client cannot
    // read.
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', customfield_10111: null },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['acceptanceCriteria']);
    expect(answer.value.issue.fields?.['customfield_10111']).toBeUndefined();
  });

  it('does not read a field a probe volunteered', async () => {
    // The probe asked for one field and the site answered with another one:
    // the client asked for one field and reads one field, and the field it
    // asked for is named as one it cannot read.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { acceptanceCriteria: 'A criterion' } }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['customfield_10111']);
    expect(answer.value.issue.fields?.['acceptanceCriteria']).toBeUndefined();
  });

  it('names a field the site volunteered to a probe', async () => {
    // The probe asked for one field and the site answered with that field
    // and with another one. The field the probe asked for is read, and the
    // other is named — the same answer the batch gives for a field of the
    // site that nobody asked for.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: [] },
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { customfield_10111: 'A criterion', status: 'Open' },
      }),
    );
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['status']);
    expect(answer.value.issue.fields?.['status']).toBeUndefined();
    expect(answer.value.issue.fields?.['customfield_10111']).toBe('A criterion');
  });

  it('names a field once, however many times it came by', async () => {
    // The site carried a field of its own in the issue and volunteered it to
    // a probe as well. It is one field that was not read, and a list that
    // names it twice says that two things went wrong.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { summary: 'A ticket', description: null, labels: [], status: 'Open' },
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        fields: { customfield_10111: 'A criterion', status: 'Open' },
      }),
    );
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableFields).toEqual(['status']);
  });

  it('does not read a field named `__proto__` as a field of the ticket', async () => {
    // `__proto__` is a name every object carries, and a name that the
    // platform sends is a name of its own: it is not a field of the ticket,
    // and the prototype of the world is not changed by it.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114', ['__proto__']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(Object.hasOwn(answer.value.issue.fields ?? {}, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(answer.value.issue.fields ?? {})).toBeNull();
    expect(({} as Record<string, unknown>)['__proto__']).not.toBe('A criterion');
    expect(answer.value.unreadableCriteriaFields).toEqual(['__proto__']);
  });

  it('says the read was refused when the site refuses it twice', async () => {
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'refused', status: 400 } });
  });

  it('reads the comments of an issue', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [
          {
            id: '1',
            created: '2026-11-30T10:00:00.000+0000',
            body: 'Please split this.',
            author: { displayName: 'Dita', accountId: 'acc-1' },
          },
        ],
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(true);
    expect(answer.value.comments).toHaveLength(1);
    expect(answer.value.comments[0]?.body).toBe('Please split this.');
    expect(answer.value.comments[0]?.author?.displayName).toBe('Dita');
    expect(fake.calls[0]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&startAt=0',
    );
  });

  it('reads a comment whose body is written as a document', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: document('Please split this.') }],
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments[0]?.body).toContain('Please split this.');
  });

  it('reads a page of comments that is a plain list', async () => {
    queue('jira-user', 200, JSON.stringify([{ id: '1', body: 'A comment' }]));

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(1);
  });

  it('refuses an answer that carries no comments', async () => {
    queue('jira-user', 200, JSON.stringify({ total: 0 }));

    const answer = await readJiraComments('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('stops at the page the platform says is the last', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        isLast: true,
        total: 1,
        maxResults: 100,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(1);
    expect(fake.calls).toHaveLength(1);
  });

  it('follows the start of the next page the platform names', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        total: 2,
        maxResults: 1,
        nextPage: { startAt: 1 },
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        total: 2,
        maxResults: 1,
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&startAt=1',
    );
  });

  it('follows the cursor the platform names in the address of the next page', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        isLast: false,
        nextPage: 'https://site.atlassian.net/rest/api/3/issue/PROJ-114/comment?cursor=abc%3D',
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&cursor=abc%3D',
    );
  });

  it('goes on when the platform says there is more, however short the page was', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        isLast: false,
        maxResults: 100,
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(answer.value.complete).toBe(true);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&startAt=1',
    );
  });

  it('goes on when the platform says there is more, whatever the count says', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        total: 1,
        isLast: false,
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(answer.value.complete).toBe(true);
  });

  it('carries the query of the address the platform names', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        isLast: false,
        nextPage:
          'https://site.atlassian.net/rest/api/3/issue/PROJ-114/comment?pageToken=xyz&pageSize=50',
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    // The platform named the page, and the way of asking for it is carried
    // as it is — even the names this client does not know.
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&pageToken=xyz&pageSize=50',
    );
  });

  it('says a comment that could not be read is missing', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }, 'not a comment'],
        total: 2,
        maxResults: 100,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.comments).toHaveLength(1);
  });

  it('says the whole read failed when a page after the first cannot be read', async () => {
    queue('jira-user', 200, JSON.stringify({ comments: [{ id: '1', body: 'A comment' }], isLast: false }));
    queue('jira-user', 500, 'oops');

    const answer = await readJiraComments('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('reads the links of an issue that point outside Jira', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify([
        {
          id: 1,
          object: {
            url: 'https://site.atlassian.net/wiki/spaces/DOC/pages/98765/Export',
            title: 'Export design',
          },
        },
        { id: 2, object: { url: 'https://example.com/other' } },
      ]),
    );

    const answer = await readJiraRemoteLinks('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.links).toHaveLength(2);
    expect(answer.value.links[0]?.url).toContain('/pages/98765/');
    expect(answer.value.links[0]?.title).toBe('Export design');
    expect(answer.value.complete).toBe(true);
    expect(fake.calls[0]?.url).toBe('/rest/api/3/issue/PROJ-114/remotelink');
  });

  it('says the links are a part of the list when one of them could not be read', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify([
        {
          id: 1,
          object: {
            url: 'https://site.atlassian.net/wiki/spaces/DOC/pages/98765/Export',
            title: 'Export design',
          },
        },
        { id: 2, object: { title: 'No address at all' } },
      ]),
    );

    const answer = await readJiraRemoteLinks('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.links).toHaveLength(1);
    expect(answer.value.complete).toBe(false);
  });

  it('says the links are a part of the list when there are more of them than are read', async () => {
    // The endpoint answers with a plain list and names no page and no count.
    // The number of links this client reads is bounded, and a list that holds
    // more than the bound is a part of one: the links that were not read are
    // not known to be there.
    const links = Array.from({ length: 101 }, (_, index) => ({
      object: { url: `https://example.com/link/${index}` },
    }));
    queue('jira-user', 200, JSON.stringify(links));

    const answer = await readJiraRemoteLinks('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.links).toHaveLength(100);
    expect(answer.value.complete).toBe(false);
  });

  it('says the links could not be read when the answer is not a list', async () => {
    queue('jira-user', 200, JSON.stringify({ links: [] }));

    const answer = await readJiraRemoteLinks('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('says the platform had a bad day when it answers 500', async () => {
    queue('jira-user', 500, 'oops');

    const answer = await readJiraRemoteLinks('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('finds the page among the links of an issue', async () => {
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/wiki/spaces/DOC/pages/98765/Export' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: '98765', known: true });
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/wiki/viewpage.action?pageId=98765' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: '98765', known: true });
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://example.com/other' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: null, known: true });
    expect(findConfluencePageInRemoteLinks([], 'site.atlassian.net', true)).toEqual({
      pageId: null,
      known: true,
    });
  });

  it('does not read a link to another site as a page of this one', () => {
    // The shape of a page link is not enough: the link has to name a page of
    // the site the ticket lives on.
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://example.com/wiki/spaces/DOC/pages/98765/Export' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: null, known: true });
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/pages/98765/Export' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: null, known: true });
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/wiki/viewpage.action?pageId=98765' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: '98765', known: true });
  });

  it('does not read a link to another Atlassian site as a page of this one', () => {
    // Another site of Atlassian has pages of its own, with ids of its own:
    // the id of a page of another site is not a page of this one.
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://other-team.atlassian.net/wiki/spaces/DOC/pages/98765/Export' }],
        'site.atlassian.net',
        true,
      ),
    ).toEqual({ pageId: null, known: true });
  });

  it('says the page is not known when the site of the ticket could not be named', () => {
    // A site this client could not name names no page: a caller that cannot
    // name the site may not say that the ticket links to no page.
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/wiki/spaces/DOC/pages/98765/Export' }],
        null,
        true,
      ),
    ).toEqual({ pageId: null, known: false });
  });

  it('says the page is not known when the links are a part of one', () => {
    // The page may be in a link that was not read: the answer is not "the
    // ticket links to no page", it is "the page is not known". The id that
    // was found is carried all the same — the id is a fact, and only the
    // trust of the answer is in doubt.
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://site.atlassian.net/wiki/spaces/DOC/pages/98765/Export' }],
        'site.atlassian.net',
        false,
      ),
    ).toEqual({ pageId: '98765', known: false });
    expect(
      findConfluencePageInRemoteLinks(
        [{ url: 'https://example.com/other' }],
        'site.atlassian.net',
        false,
      ),
    ).toEqual({ pageId: null, known: false });
  });

  it('names the site the ticket lives on', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        key: 'PROJ-114',
        self: 'https://pranata-demo.atlassian.net/rest/api/3/issue/10231',
        fields: { summary: 'A ticket' },
      }),
    );

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.siteHost).toBe('pranata-demo.atlassian.net');
  });

  it('names no site when the answer does not name one', async () => {
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.siteHost).toBeNull();
  });

  it('names a criteria field the site answered with no fields at all', async () => {
    // The site answered the probe with a body that carries no fields: whether
    // the field is there is not known, and the field is named.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114' }));
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await readJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unreadableCriteriaFields).toEqual(['customfield_10111']);
    expect(answer.value.refusedCriteriaFields).toEqual(['acceptanceCriteria']);
  });

  it('does not read a field of the prototype as a field of the ticket', async () => {
    // `toString` is a name every object carries: it is not a field of the
    // ticket, and a client that believes it is would say that the ticket
    // has a criteria field it never read. The site did not carry the field
    // either, so the field is named as one this client cannot read.
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await readJiraIssue('PROJ-114', ['toString']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(Object.hasOwn(answer.value.issue.fields ?? {}, 'toString')).toBe(false);
    expect(answer.value.unreadableCriteriaFields).toEqual(['toString']);
    expect(answer.value.refusedCriteriaFields).toEqual([]);
  });

  it('does not read a field of the prototype as a field of the ticket in a probe', async () => {
    // The probe path reads the field the same way: only a field of its own
    // is a field, and the function of the prototype is never carried.
    queue('jira-user', 400, '{"errorMessages":["no"]}');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));

    const answer = await readJiraIssue('PROJ-114', ['toString']);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(Object.hasOwn(answer.value.issue.fields ?? {}, 'toString')).toBe(false);
    expect(answer.value.unreadableCriteriaFields).toEqual(['toString']);
    expect(answer.value.refusedCriteriaFields).toEqual([]);
  });

  it('says a plain list of comments is a part of one when it is full', async () => {
    // A plain list holds no address of a page after it: a list of as many
    // comments as one page may hold is a list the platform may have cut
    // short.
    const values = Array.from({ length: 100 }, (_, index) => ({
      id: `${index}`,
      body: 'A comment',
    }));
    queue('jira-user', 200, JSON.stringify(values));

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.comments).toHaveLength(100);
  });

  it('says the comments were not all read when the pages run out', async () => {
    for (let page = 0; page < 20; page += 1) {
      const values = Array.from({ length: 100 }, (_, index) => ({
        id: `${page}-${index}`,
        body: 'A comment',
      }));
      queue('jira-user', 200, JSON.stringify({ values }));
    }

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.comments).toHaveLength(2000);
  });

  it('goes on when the platform says there are more comments than were read', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        total: 3,
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        total: 3,
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(answer.value.complete).toBe(true);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&startAt=1',
    );
  });

  it('goes on when the page came back full and the platform named no next page', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }],
        maxResults: 1,
      }),
    );
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '2', body: 'Another comment' }],
        maxResults: 1,
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.comments).toHaveLength(2);
    expect(answer.value.complete).toBe(true);
    expect(fake.calls[1]?.url).toBe(
      '/rest/api/3/issue/PROJ-114/comment?maxResults=100&startAt=1',
    );
  });

  it('says a comment whose body cannot be read is missing', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        comments: [{ id: '1', body: 'A comment' }, { id: '2' }],
        isLast: true,
      }),
    );

    const answer = await readJiraComments('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.complete).toBe(false);
    expect(answer.value.comments).toHaveLength(1);
  });

  it('asks for the issue and for the criteria at once, even when the issue fails', async () => {
    queue('jira-user', 400, '{"errorMessages":["Field customfield_10111 cannot be set"]}');
    queue('jira-user', 500, 'oops');
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));

    const answer = await readJiraIssue('PROJ-114');

    // The issue could not be read, and the criteria were asked for all the
    // same: the reads do not wait for one another.
    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
    expect(fake.calls).toHaveLength(4);
  });
});

describe('the issues that mention a module', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
  });

  /** The query the client sent, as the platform would see it. */
  function queryOf(url: string): URLSearchParams {
    return new URLSearchParams(url.slice(url.indexOf('?') + 1));
  }

  it('reads them as the person who is looking', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        issues: [
          {
            key: 'PROJ-9',
            fields: {
              assignee: { accountId: '5b10a2844c20165700ede21g', displayName: 'Sam Lee' },
              summary: 'The export of src/core',
              updated: '2026-11-30T09:00:00.000Z',
            },
          },
        ],
      }),
    );

    const answer = await readIssuesMentioningModule('src/core');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([
      {
        accountId: '5b10a2844c20165700ede21g',
        displayName: 'Sam Lee',
        updated: '2026-11-30T09:00:00.000Z',
      },
    ]);
    expect(fake.calls[0]?.method).toBe('jira-user');
  });

  it('searches the text of the issues for the phrase of the module', async () => {
    queue('jira-user', 200, JSON.stringify({ issues: [] }));

    await readIssuesMentioningModule('src/core');

    const call = fake.calls[0];
    expect(call?.url).toContain('/rest/api/3/search/jql?');
    expect(queryOf(call?.url ?? '').get('jql')).toBe(
      'text ~ "\\"src/core\\"" ORDER BY updated DESC',
    );
    expect(queryOf(call?.url ?? '').get('fields')).toBe('assignee,summary,updated');
    expect(queryOf(call?.url ?? '').get('maxResults')).toBe('25');
  });

  it('leaves out an issue that nobody is assigned to', async () => {
    queue(
      'jira-user',
      200,
      JSON.stringify({
        issues: [
          { key: 'PROJ-9', fields: { summary: 'A bug', updated: '2026-11-30T09:00:00.000Z' } },
          { key: 'PROJ-10', fields: { assignee: { displayName: 'Nobody' } } },
        ],
      }),
    );

    const answer = await readIssuesMentioningModule('src/core');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toEqual([]);
  });

  it('says the search could not be read when the answer carries no list', async () => {
    queue('jira-user', 200, JSON.stringify({ total: 0 }));

    const answer = await readIssuesMentioningModule('src/core');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('says the platform forbade the search', async () => {
    queue('jira-user', 403, '{"message":"no"}');

    const answer = await readIssuesMentioningModule('src/core');

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });

  it('does not call Jira for a module that cannot be written', async () => {
    const answer = await readIssuesMentioningModule('');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('leaves the bug that is being looked at out of the search', async () => {
    queue('jira-user', 200, JSON.stringify({ issues: [] }));

    await readIssuesMentioningModule('src/core', 'PROJ-114');

    expect(queryOf(fake.calls[0]?.url ?? '').get('jql')).toBe(
      'text ~ "\\"src/core\\"" AND key != "PROJ-114" ORDER BY updated DESC',
    );
  });

  it('escapes the key of the bug that is left out of the search', async () => {
    queue('jira-user', 200, JSON.stringify({ issues: [] }));

    await readIssuesMentioningModule('src/core', 'PROJ"114');

    expect(queryOf(fake.calls[0]?.url ?? '').get('jql')).toBe(
      'text ~ "\\"src/core\\"" AND key != "PROJ\\"114" ORDER BY updated DESC',
    );
  });

  it('does not search at all when the key of the bug cannot be written', async () => {
    const answer = await readIssuesMentioningModule('src/core', 'PROJ\n114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the acceptance criteria of an issue', () => {
  it('names the field that carries them', () => {
    const issue: JiraIssuePayload = {
      fields: { customfield_10111: ['The export uses the timezone of the ticket'] },
    };

    expect(pickAcceptanceCriteriaField(issue)).toBe('customfield_10111');
  });

  it('names the field that carries them as text', () => {
    const issue: JiraIssuePayload = { fields: { acceptanceCriteria: 'One criterion' } };

    expect(pickAcceptanceCriteriaField(issue)).toBe('acceptanceCriteria');
  });

  it('names no field when the issue carries no criteria', () => {
    expect(pickAcceptanceCriteriaField({ fields: { summary: 'A ticket' } })).toBeNull();
    expect(pickAcceptanceCriteriaField({ fields: {} })).toBeNull();
    expect(pickAcceptanceCriteriaField({})).toBeNull();
  });

  it('names no field when the field is there but empty', () => {
    const issue: JiraIssuePayload = { fields: { customfield_10111: ['  '] } };

    expect(pickAcceptanceCriteriaField(issue)).toBeNull();
  });

  it('never names a field of the ticket', () => {
    // The title, the description and the labels are the ticket's own fields:
    // a picker that named one of them would hand the title to the model as
    // the acceptance criteria of the ticket.
    const issue: JiraIssuePayload = {
      fields: {
        summary: 'Export respects the timezone',
        description: 'The export uses the ticket timezone.',
        labels: ['export'],
      },
    };

    expect(pickAcceptanceCriteriaField(issue, ['summary'])).toBeNull();
    expect(pickAcceptanceCriteriaField(issue, ['description'])).toBeNull();
    expect(pickAcceptanceCriteriaField(issue, ['labels'])).toBeNull();
    expect(
      pickAcceptanceCriteriaField(
        { fields: { summary: 'Export respects the timezone', customfield_10111: ['A criterion'] } },
        ['summary', 'customfield_10111'],
      ),
    ).toBe('customfield_10111');
  });

  it('names no field when the field carries a bullet and nothing else', () => {
    // The rule the core reads: the bullet is stripped before the question is
    // asked, and a field that holds a bullet and nothing else holds no
    // criterion. The two layers must not disagree about the same value.
    const issue: JiraIssuePayload = { fields: { customfield_10111: '- ' } };

    expect(pickAcceptanceCriteriaField(issue)).toBeNull();
  });
});

describe('the assignment of an issue', () => {
  // The account id of a person, as Atlassian's own documentation writes it.
  // It is a public example, and it is held in one place so that no line of
  // this file carries it next to a word the secret scan reads as a label.
  const ACCOUNT_ID = '5b10a2844c20165700ede21g';

  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
  });

  it('assigns the issue as the person who is looking', async () => {
    queue('jira-user', 204, '');

    const answer = await assignJiraIssue('PROJ-114', ACCOUNT_ID);

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toBeNull();
    expect(answer.status).toBe(204);
    // The write runs as the user, and the body names the person.
    expect(fake.calls[0]?.method).toBe('jira-user');
    expect(fake.calls[0]?.url).toBe('/rest/api/3/issue/PROJ-114/assignee');
    expect(fake.calls[0]?.options).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ accountId: ACCOUNT_ID }),
    });
  });

  it('says that Jira refused the assignment', async () => {
    queue('jira-user', 403, '');

    const answer = await assignJiraIssue('PROJ-114', ACCOUNT_ID);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('forbidden');
    expect(answer.failure.status).toBe(403);
  });

  it('says that Jira could not be reached', async () => {
    // Nothing is queued, so the call throws the way a platform that cannot
    // be reached throws.
    const answer = await assignJiraIssue('PROJ-114', ACCOUNT_ID);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreachable');
  });

  it('does not call Jira for a key that is not one', async () => {
    const answer = await assignJiraIssue('not a key', ACCOUNT_ID);

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
    expect(fake.calls).toHaveLength(0);
  });

  it('does not call Jira for an account id that cannot be one', async () => {
    const answer = await assignJiraIssue('PROJ-114', 'an id with a space');

    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.failure.code).toBe('unreadable');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('the access check of an issue', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
  });

  it('says the ticket may be read when the site answers', async () => {
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: { summary: 'A ticket' } }));

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value).toBe(true);
    expect(answer.status).toBe(200);
  });

  it('asks for the ticket as the person who is asking', async () => {
    queue('jira-user', 200, JSON.stringify({ key: 'PROJ-114', fields: {} }));

    await canReadJiraIssue('PROJ-114');

    // The check is about the permissions of the caller, so it runs as the
    // caller and never as the app.
    expect(fake.calls.map((call) => call.method)).toEqual(['jira-user']);
    expect(fake.calls[0]?.url).toBe('/rest/api/3/issue/PROJ-114?fields=summary');
    expect(fake.calls[0]?.url).toMatch(/fields=summary$/);
  });

  it('says the app may not read the ticket when the site answers 403', async () => {
    queue('jira-user', 403, '{"message":"no"}');

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });

  it('says the app may not read the ticket when the site answers 401', async () => {
    queue('jira-user', 401, '{"message":"no"}');

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 401 } });
  });

  it('says there is no such ticket when the site answers 404', async () => {
    queue('jira-user', 404, '{"message":"no"}');

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'not_found', status: 404 } });
  });

  it('says the site refused the request when it answers 400', async () => {
    queue('jira-user', 400, '{"errorMessages":["no"]}');

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'refused', status: 400 } });
  });

  it('says the platform had a bad day when it answers 500', async () => {
    queue('jira-user', 500, 'oops');

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('says the platform could not be reached when the call throws', async () => {
    // Nothing is queued, so the call throws the way a platform that cannot
    // be reached throws.
    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreachable', status: null } });
  });

  it('says the answer could not be read when the body is not one', async () => {
    queue('jira-user', 200, JSON.stringify(['not', 'a', 'ticket']));

    const answer = await canReadJiraIssue('PROJ-114');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('does not call Jira for a key that is not an issue key', async () => {
    const answer = await canReadJiraIssue('../../other');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });
});
