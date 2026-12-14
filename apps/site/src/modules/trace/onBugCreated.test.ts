import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { onBugCreated, readPriorBugs } from './onBugCreated';
import type { BugCreatedEvent } from './onBugCreated';
import { extractBugScope } from './attribution';
import { readTextField } from '../../api/adf';
import type { DeliveryEventRecord } from '../../../../../src/data/ownershipRepo';
import type { BugHistoryEntryToSave } from '../../../../../src/data/ownershipRepo';
import type { OwnershipRecord } from '../../../../../src/data/ownershipRepo';
import { formatTrailEnvelope } from '../../../../../src/core/traceEnvelope';

/**
 * The payload of the trigger.
 *
 * The payload is **held in a file**, not built here: the file is what a
 * payload copied from the platform's own event log would replace, and the
 * test reads it rather than writes it out.
 *
 * The file holds a hand-written payload in the shape the platform sends. It
 * is not a recording of a live trigger — see the README of the directory.
 */
const PAYLOAD_FILE = fileURLToPath(
  new URL('./__fixtures__/issue-created.json', import.meta.url),
);

/** The payload of the trigger, as the file holds it. */
const PAYLOAD = JSON.parse(readFileSync(PAYLOAD_FILE, 'utf8')) as BugCreatedEvent;

/** The key of the issue of the payload. */
const ISSUE_KEY = PAYLOAD.issue?.key ?? '';

/** The moment the issue of the payload was created. */
const CREATED_AT = PAYLOAD.issue?.fields?.created ?? '';

/**
 * The report of the payload, as the handler reads it.
 *
 * The report is the title of the issue and its description, and it is what
 * the files the report names are read out of. The reading of the report is
 * the attribution module's own; the test reads the scope out of the payload
 * so that a payload copied from the platform can replace the file without
 * the test being written again.
 */
const SCOPE = extractBugScope(
  `${PAYLOAD.issue?.fields?.summary ?? ''}\n${readTextField(PAYLOAD.issue?.fields?.description) ?? ''}`,
);

/**
 * Whether a decision of the log is about a bug.
 *
 * The read of the log asks the engine for the decisions that name a bug,
 * and the answer is read again here: a row that only looks like the one
 * asked for is dropped.
 *
 * @param detail the detail of the decision
 * @param issueKey the key of the bug
 * @returns whether the decision is about that bug
 */
function namesIssue(detail: string, issueKey: string): boolean {
  try {
    const parsed: unknown = JSON.parse(detail);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const issue = (parsed as Record<string, unknown>)['issue'];
    return typeof issue === 'string' && issue === issueKey;
  } catch {
    return false;
  }
}

/**
 * The stand-ins of the boundary.
 *
 * The store of the app and the model are stood in for; the rules of the
 * module are not. The engine of the store is stood in for as well, because
 * the rule of the module prefix lives in the module of the data layer.
 */
vi.mock('@forge/sql', () => ({
  sql: {},
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: async () => ({}),
  list: async () => [],
}));

/** What the database was asked, and what it answered. */
const database = vi.hoisted(() => ({
  candidates: [] as unknown[],
  logRows: [] as unknown[],
  events: [] as unknown[],
  history: [] as unknown[],
  ownership: [] as unknown[],
  historyReads: [] as unknown[],
  historyRows: [] as unknown[],
  attributionReads: [] as string[],
  noCandidates: false,
  candidatesError: null as unknown,
  eventsError: null as unknown,
  historyError: null as unknown,
  historyReadError: null as unknown,
  attributionError: null as unknown,
  ownershipError: null as unknown,
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/data/ownershipRepo');
  return {
    ...actual,
    topBugAttribution: async (query: unknown) => {
      if (database.candidatesError !== null) throw database.candidatesError;
      database.candidates.push(query);
      if (database.noCandidates) return [];
      return [
        {
          prKey: 'repo-uuid-1:42',
          authorId: 'account-author',
          reviewerId: null,
          jiraKeys: ['PROJ-114'],
          mergedAt: '2026-12-01T10:00:00.000Z',
          summary: 'PROJ-114: the export writes one file per invoice',
        },
      ];
    },
    /**
     * The stand-in of the read of the log.
     *
     * The read is asked for the decisions that name one bug, and the
     * stand-in answers out of the rows the test wrote down.
     */
    readBugAttribution: async (issueKey: string) => {
      if (database.attributionError !== null) throw database.attributionError;
      database.attributionReads.push(issueKey);
      for (const row of database.logRows) {
        const record = row as {
          eventType?: string;
          detail?: string;
          prKey?: string;
          occurredAt?: string;
        };
        if (record.eventType !== 'BUG_ATTRIBUTED') continue;
        if (!namesIssue(record.detail ?? '', issueKey)) continue;
        return {
          prKey: record.prKey ?? '',
          occurredAt: record.occurredAt ?? '',
          source: null,
        };
      }
      return null;
    },
    recordDeliveryEvent: async (event: DeliveryEventRecord) => {
      if (database.eventsError !== null) throw database.eventsError;
      database.events.push(event);
    },
    saveOwnership: async (record: OwnershipRecord) => {
      if (database.ownershipError !== null) throw database.ownershipError;
      database.ownership.push(record);
    },
    upsertFileBugHistory: async (entries: BugHistoryEntryToSave[]) => {
      if (database.historyError !== null) throw database.historyError;
      database.history.push(entries);
    },
    readBugHistory: async (paths: readonly string[]) => {
      if (database.historyReadError !== null) throw database.historyReadError;
      database.historyReads.push(paths);
      return database.historyRows;
    },
  };
});

/** What the model answered, and what it was asked. */
const model = vi.hoisted(() => ({
  answers: [] as unknown[],
  answer: null as unknown,
}));

vi.mock('../../../../../src/llm/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/llm/client');
  return {
    ...actual,
    runTool: async (request: unknown) => {
      model.answers.push(request);
      return model.answer;
    },
  };
});

/**
 * The event the platform delivers when an issue is created.
 *
 * The base of the event is the payload of the file; the overrides are the
 * few shapes a test needs to ask about.
 */
function event(overrides: Partial<BugCreatedEvent> = {}): BugCreatedEvent {
  return { ...PAYLOAD, ...overrides };
}

/** The model named the candidate. */
function answered() {
  return {
    kind: 'answered',
    value: {
      candidates: [
        {
          prKey: 'repo-uuid-1:42',
          confidence: 'high',
          reason: 'It wrote one file too many.',
        },
      ],
      summary: 'The export wrote one file too many.',
    },
    model: 'claude-haiku-4-5',
    fromCache: false,
    cached: false,
    grounding: null,
  };
}

/** The model could not be reached. */
function unreachable() {
  return {
    kind: 'unknown',
    reason: "Couldn't check this one — the model could not be reached.",
    code: 'unreachable',
  };
}

/** The decisions that were written. */
function writtenEvents(): DeliveryEventRecord[] {
  return database.events as DeliveryEventRecord[];
}

/** The bug history that was written. */
function writtenHistory(): BugHistoryEntryToSave[][] {
  return database.history as BugHistoryEntryToSave[][];
}

/** The candidate rows that were written into the database of this app. */
function writtenOwnership(): OwnershipRecord[] {
  return database.ownership as OwnershipRecord[];
}

/**
 * The trail of a merged pull request, as a person carries it into a ticket.
 */
const trail = {
  prKey: 'repo-uuid-1:42',
  authorId: 'account-author',
  approverId: 'account-approver',
  jiraKeys: ['PROJ-114'],
  mergedAt: '2026-12-01T10:00:00.000Z',
  title: 'The export writes one file per invoice',
  files: ['src/export/report.ts'],
};

/** What was said out loud. */
function warnings(): string[] {
  return vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  database.candidates = [];
  database.logRows = [];
  database.events = [];
  database.history = [];
  database.ownership = [];
  database.historyReads = [];
  database.historyRows = [];
  database.attributionReads = [];
  database.noCandidates = false;
  database.candidatesError = null;
  database.eventsError = null;
  database.historyError = null;
  database.historyReadError = null;
  database.attributionError = null;
  database.ownershipError = null;
  model.answers = [];
  model.answer = answered();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('the payload of the trigger', () => {
  it('carries the event the trigger is subscribed to', () => {
    expect(PAYLOAD.eventType).toBe('avi:jira:created:issue');
  });

  it('carries the event it is of, and nothing else', () => {
    expect(Object.keys(PAYLOAD).sort()).toEqual(['eventType', 'issue', 'selfGenerated']);
  });

  it('carries the key of the issue the handler reads', () => {
    expect(typeof PAYLOAD.issue?.key).toBe('string');
    expect(PAYLOAD.issue?.key?.trim().length).toBeGreaterThan(0);
  });

  it('carries the kind of the issue the handler reads', () => {
    const issuetype = PAYLOAD.issue?.fields?.issuetype;
    const name = typeof issuetype === 'string' ? issuetype : issuetype?.name;
    expect(typeof name).toBe('string');
    // A story and a task are not attributed, so the payload has to carry a
    // kind the handler attributes.
    expect(String(name).toLowerCase()).toMatch(/^(bug|incident)$/);
  });

  it('carries the report the handler reads', () => {
    expect(typeof PAYLOAD.issue?.fields?.summary).toBe('string');
    expect(typeof PAYLOAD.issue?.fields?.description).toBe('string');
  });

  it('carries the moment the issue was created', () => {
    expect(Number.isNaN(Date.parse(CREATED_AT))).toBe(false);
  });

  it('is not an event the app caused itself', () => {
    expect(PAYLOAD.selfGenerated).not.toBe(true);
  });

  it('names a file, so that the handler has something to look for', () => {
    expect(SCOPE.paths.length).toBeGreaterThan(0);
  });

  it('is a payload the handler acts on', async () => {
    await onBugCreated(PAYLOAD);

    expect(database.candidates.length).toBeGreaterThan(0);
  });
});

describe('the handler of the bug report', () => {
  it('stops the event the app itself caused', async () => {
    await onBugCreated(event({ selfGenerated: true }));

    expect(database.candidates).toEqual([]);
    expect(model.answers).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
  });

  it('attributes nothing when the event carries no issue', async () => {
    await onBugCreated({ eventType: 'avi:jira:created:issue' });

    expect(database.candidates).toEqual([]);
    expect(writtenEvents()).toEqual([]);
  });

  it('attributes nothing when the kind of the issue is not a bug', async () => {
    await onBugCreated(
      event({
        issue: {
          key: ISSUE_KEY,
          fields: { issuetype: { name: 'Story' }, summary: 'A story' },
        },
      }),
    );

    expect(database.candidates).toEqual([]);
    expect(writtenEvents()).toEqual([]);
  });

  it('attributes nothing when the kind of the issue could not be read', async () => {
    await onBugCreated(
      event({
        issue: { key: ISSUE_KEY, fields: { summary: 'A report without a kind' } },
      }),
    );

    expect(database.candidates).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(warnings().join('\n')).toContain(`the kind of ${ISSUE_KEY} could not be read`);
  });

  it('attributes nothing when the report names no file', async () => {
    await onBugCreated(
      event({
        issue: {
          key: ISSUE_KEY,
          fields: {
            issuetype: { name: 'Bug' },
            summary: 'The export writes one file per invoice',
            description: 'It happens in the export.',
          },
        },
      }),
    );

    expect(database.candidates).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(warnings().join('\n')).toContain('names no file');
  });

  it('writes the attribution down and the history of the files with it', async () => {
    await onBugCreated(event());

    expect(writtenEvents()).toEqual([
      {
        prKey: 'repo-uuid-1:42',
        eventType: 'BUG_ATTRIBUTED',
        actorId: '',
        occurredAt: new Date(CREATED_AT),
        detail: JSON.stringify({ issue: ISSUE_KEY, files: SCOPE.paths.length, source: 'model', priorBugs: null }),
      },
    ]);
    expect(writtenHistory()).toEqual([
      SCOPE.paths.map((filePath) => ({
        filePath,
        bugCountDelta: 1,
        lastBugAt: new Date(CREATED_AT),
        lastPrKey: 'repo-uuid-1:42',
      })),
    ]);
  });

  it('looks for the files and the modules the report names', async () => {
    await onBugCreated(event());

    expect(database.candidates).toEqual([
      { paths: SCOPE.paths, modulePrefixes: SCOPE.modulePrefixes },
    ]);
  });

  it('reads the history of the files it blames, in its own database', async () => {
    database.historyRows = [
      { path: 'src/export/report.ts', bugCount: 3, lastBugAt: '2026-11-01T10:00:00.000Z' },
    ];

    await onBugCreated(event());

    expect(database.historyReads).toEqual([['src/export/report.ts']]);
    expect(writtenEvents()[0]?.detail).toBe(
      JSON.stringify({ issue: 'PROJ-114', files: 1, source: 'model', priorBugs: 3 }),
    );
  });

  it('says that the history could not be read, rather than that it was empty', async () => {
    database.historyReadError = new Error('the database is away');

    await onBugCreated(event());

    expect(writtenEvents()[0]?.detail).toBe(
      JSON.stringify({ issue: 'PROJ-114', files: 1, source: 'model', priorBugs: null }),
    );
    expect(warnings().join('\n')).toContain('the bug history could not be read');
  });

  it('writes the trail a person carried into the rows of this app', async () => {
    await onBugCreated(
      event({
        issue: {
          key: 'PROJ-114',
          fields: {
            issuetype: { name: 'Bug' },
            summary: 'The export writes one file per invoice',
            description: `It happens in src/export/report.ts.\n\n${formatTrailEnvelope(trail)}`,
            created: '2026-12-02T09:00:00.000Z',
          },
        },
      }),
    );

    expect(writtenOwnership()).toEqual([
      {
        prKey: 'repo-uuid-1:42',
        authorId: 'account-author',
        reviewerId: 'account-approver',
        jiraKeys: ['PROJ-114'],
        mergedAt: new Date('2026-12-01T10:00:00.000Z'),
        summary: 'The export writes one file per invoice',
        files: ['src/export/report.ts'],
      },
    ]);
  });

  it('writes no row when nobody carried a trail', async () => {
    await onBugCreated(event());

    expect(writtenOwnership()).toEqual([]);
  });

  it('looks for the files of the trail when the report names none', async () => {
    await onBugCreated(
      event({
        issue: {
          key: 'PROJ-114',
          fields: {
            issuetype: { name: 'Bug' },
            summary: 'The export writes one file per invoice',
            description: formatTrailEnvelope(trail),
            created: '2026-12-02T09:00:00.000Z',
          },
        },
      }),
    );

    expect(database.candidates).toEqual([
      { paths: ['src/export/report.ts'], modulePrefixes: ['src/export'] },
    ]);
  });

  it('carries on when the trail could not be written', async () => {
    database.ownershipError = new Error('the database is away');

    await onBugCreated(
      event({
        issue: {
          key: 'PROJ-114',
          fields: {
            issuetype: { name: 'Bug' },
            summary: 'The export writes one file per invoice',
            description: formatTrailEnvelope(trail),
            created: '2026-12-02T09:00:00.000Z',
          },
        },
      }),
    );

    expect(writtenOwnership()).toEqual([]);
    expect(warnings().join('\n')).toContain('the trail of PROJ-114 was not written');
  });

  it('writes nothing down when the model cannot be reached', async () => {
    model.answer = unreachable();

    await onBugCreated(event());

    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
    expect(warnings().join('\n')).toContain('the model could not be reached');
  });

  it('writes nothing down when there is no candidate', async () => {
    database.noCandidates = true;

    await onBugCreated(event());

    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
    expect(warnings().join('\n')).toContain('no merged pull request touched');
  });

  it('writes nothing down when the candidates could not be read', async () => {
    database.candidatesError = new Error('the database is away');

    await onBugCreated(event());

    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
    expect(warnings().join('\n')).toContain(`the candidates of ${ISSUE_KEY} could not be read`);
  });

  it('does not write the history of the files when the decision could not be written', async () => {
    database.eventsError = new Error('the database is away');

    await onBugCreated(event());

    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
  });

  it('asks the model about a bug that has not been attributed', async () => {
    await onBugCreated(event());

    expect(model.answers).toHaveLength(1);
  });

  it('does not ask the model about a bug that has already been attributed', async () => {
    database.logRows = [
      {
        id: 1,
        prKey: 'repo-uuid-1:42',
        eventType: 'BUG_ATTRIBUTED',
        actorId: '',
        occurredAt: CREATED_AT,
        detail: JSON.stringify({ issue: ISSUE_KEY, files: 1, source: 'model', priorBugs: 0 }),
      },
    ];

    await onBugCreated(event());

    expect(model.answers).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
  });

  it('asks the log for the decisions that name this bug', async () => {
    await onBugCreated(event());

    // The log is asked for the decisions about this bug, and not for its
    // last few hundred rows: a scan of the log answered about a bug that
    // was traced a week ago as a bug that was never traced.
    expect(database.attributionReads).toEqual([ISSUE_KEY]);
  });

  it('does not ask the model about a bug that was attributed long ago', async () => {
    const decisions = Array.from({ length: 400 }, (_unused, index) => ({
      id: index + 1,
      prKey: 'repo-uuid-1:42',
      eventType: 'BUG_ATTRIBUTED',
      actorId: '',
      occurredAt: CREATED_AT,
      detail: JSON.stringify({ issue: `PROJ-${index + 1}`, files: 1, source: 'model', priorBugs: 0 }),
    }));
    database.logRows = [
      ...decisions,
      {
        id: 401,
        prKey: 'repo-uuid-1:42',
        eventType: 'BUG_ATTRIBUTED',
        actorId: '',
        occurredAt: CREATED_AT,
        detail: JSON.stringify({ issue: ISSUE_KEY, files: 1, source: 'model', priorBugs: 0 }),
      },
    ];

    await onBugCreated(event());

    expect(model.answers).toEqual([]);
    expect(writtenEvents()).toEqual([]);
  });

  it('asks the model when the log holds a decision about another bug', async () => {
    database.logRows = [
      {
        id: 1,
        prKey: 'repo-uuid-1:42',
        eventType: 'BUG_ATTRIBUTED',
        actorId: '',
        occurredAt: CREATED_AT,
        detail: JSON.stringify({ issue: 'PROJ-7', files: 1, source: 'model', priorBugs: 0 }),
      },
    ];

    await onBugCreated(event());

    expect(model.answers).toHaveLength(1);
  });

  it('does not ask the model when the cache could not be read', async () => {
    database.attributionError = new Error('the database is away');

    await onBugCreated(event());

    expect(model.answers).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(writtenHistory()).toEqual([]);
    expect(warnings().join('\n')).toContain(
      `the cache of the attribution of ${ISSUE_KEY} could not be read`,
    );
  });
});

describe('the number of bugs the files had already carried', () => {
  it('is nothing when there is no file to read the history of', async () => {
    expect(await readPriorBugs([])).toBeNull();
    expect(database.historyReads).toEqual([]);
  });

  it('is the highest count of the files, not their sum', async () => {
    database.historyRows = [
      { path: 'src/export/report.ts', bugCount: 3, lastBugAt: '2026-11-01T10:00:00.000Z' },
      { path: 'src/export/other.ts', bugCount: 5, lastBugAt: '2026-11-01T10:00:00.000Z' },
    ];

    expect(await readPriorBugs(['src/export/report.ts', 'src/export/other.ts'])).toBe(5);
  });

  it('is nothing when the history holds no row for the files', async () => {
    expect(await readPriorBugs(['src/export/report.ts'])).toBeNull();
  });

  it('is nothing when the history could not be read', async () => {
    database.historyReadError = new Error('the database is away');

    expect(await readPriorBugs(['src/export/report.ts'])).toBeNull();
    expect(warnings().join('\n')).toContain('the bug history could not be read');
  });
});
