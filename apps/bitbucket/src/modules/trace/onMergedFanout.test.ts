import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { onMergedFanout } from './onMergedFanout';
import type { MergedEvent } from './onMergedFanout';
import { parseTrailEnvelope } from '../../../../../src/core/traceEnvelope';
import { MAX_OWNERSHIP_BYTES, toSqlDateTime } from '../../../../../src/data/ownershipRepo';
import type { DeliveryEventRecord, OwnershipRecord } from '../../../../../src/data/ownershipRepo';
import { unwrapUuid } from '../../../../../src/core/uuid';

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
  new URL('./__fixtures__/pullrequest-fulfilled.json', import.meta.url),
);

/** The payload of the trigger, as the file holds it. */
const PAYLOAD = JSON.parse(readFileSync(PAYLOAD_FILE, 'utf8')) as MergedEvent;

/** The uuid of the repository of the payload, as the handler reads it. */
const REPO_UUID = unwrapUuid(PAYLOAD.repository?.uuid ?? '');

/** The number of the pull request of the payload. */
const PR_ID = PAYLOAD.pullrequest?.id ?? 0;

/** The pull request of the payload, as the rows of the tables name it. */
const PR_KEY = `${REPO_UUID}:${PR_ID}`;

/**
 * The stand-ins of the boundary.
 *
 * The clients have their own tests, and the store is used **as it is** —
 * the scope of a write and the cleanup of a pull request are the behaviour
 * this test is about, so only the writes and the reads of the outside world
 * are stood in for.
 */

/** What the clients answer, and what they were asked. */
const clients = vi.hoisted(() => ({
  resolved: null as unknown,
  ownership: null as unknown,
  diffstat: null as unknown,
  comments: null as unknown,
  written: [] as { prId: number; body: string; existingId: number | null }[],
  calls: [] as string[],
}));

/** What the database answered, and what it was asked to write. */
const database = vi.hoisted(() => ({
  ownership: [] as unknown[],
  events: [] as unknown[],
  ownershipError: null as unknown,
  eventError: null as unknown,
}));

/** What the store was asked to clean, and what it answered. */
const store = vi.hoisted(() => ({
  cleanups: [] as { repoUuid: string; prId: number }[],
  survivors: [] as string[],
  listingComplete: true,
  error: null as unknown,
}));

/** What the overlap radar found. */
const radar = vi.hoisted(() => ({
  calls: [] as unknown[],
  result: null as unknown,
  error: null as unknown,
}));

vi.mock('../../api/bitbucket', () => ({
  resolveRepository: async () => {
    clients.calls.push('resolveRepository');
    return clients.resolved;
  },
  readPullRequestOwnership: async () => {
    clients.calls.push('readPullRequestOwnership');
    return clients.ownership;
  },
  readPullRequestDiffstat: async () => {
    clients.calls.push('readPullRequestDiffstat');
    return clients.diffstat;
  },
  readPullRequestComments: async () => {
    clients.calls.push('readPullRequestComments');
    return clients.comments;
  },
  upsertPullRequestComment: async (
    _repository: unknown,
    prId: number,
    body: string,
    existingId: number | null,
  ) => {
    clients.calls.push('upsertPullRequestComment');
    clients.written.push({ prId, body, existingId });
    return { ok: true, value: existingId ?? 1, status: 200 };
  },
}));

vi.mock('../../../../../src/data/ownershipRepo', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/data/ownershipRepo');
  return {
    ...actual,
    saveOwnership: async (record: OwnershipRecord) => {
      if (database.ownershipError !== null) throw database.ownershipError;
      database.ownership.push(record);
    },
    recordDeliveryEvent: async (event: DeliveryEventRecord) => {
      if (database.eventError !== null) throw database.eventError;
      database.events.push(event);
    },
  };
});

vi.mock('../../../../../src/data/kvsStore', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../../../src/data/kvsStore');
  return {
    ...actual,
    cleanupPullRequest: async (_scope: unknown, repoUuid: string, prId: number) => {
      if (store.error !== null) throw store.error;
      store.cleanups.push({ repoUuid, prId });
      return {
        deletedKeys: [],
        failedKeys: [],
        survivors: store.survivors,
        listingComplete: store.listingComplete,
        attempts: 1,
      };
    },
  };
});

vi.mock('../watch/overlapRadar', () => ({
  runOverlapRadar: async (merged: unknown) => {
    radar.calls.push(merged);
    if (radar.error !== null) throw radar.error;
    return radar.result;
  },
}));

/**
 * The event the platform delivers when a pull request lands.
 *
 * The base of the event is the payload of the file; the overrides are the
 * few shapes a test needs to ask about.
 */
function event(overrides: Partial<MergedEvent> = {}): MergedEvent {
  return { ...PAYLOAD, ...overrides };
}

/** What the platform says about the pull request that landed. */
function ownership(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    value: {
      authorId: 'account-author',
      reviewerId: 'account-reviewer',
      title: 'PROJ-114: the export writes one file per invoice',
      description: 'The export must write one file per invoice.',
      updatedOn: '2026-12-01T10:00:00.000Z',
    },
    status: 200,
    ...overrides,
  };
}

/** What the platform says the pull request changed. */
function diffstat(paths: string[]): Record<string, unknown> {
  return {
    ok: true,
    value: {
      files: paths.map((path) => ({
        path,
        status: 'modified',
        linesAdded: 3,
        linesRemoved: 1,
      })),
      complete: true,
    },
    status: 200,
  };
}

/** The ownership rows that were written. */
function writtenOwnership(): OwnershipRecord[] {
  return database.ownership as OwnershipRecord[];
}

/** The decisions that were written. */
function writtenEvents(): DeliveryEventRecord[] {
  return database.events as DeliveryEventRecord[];
}

beforeEach(() => {
  clients.calls = [];
  clients.resolved = { ok: true, value: { uuid: REPO_UUID, root: 'ws/repo' }, status: 200 };
  clients.ownership = ownership();
  clients.diffstat = diffstat(['src/export/report.ts', 'src/export/report.test.ts']);
  clients.comments = { ok: true, value: [], status: 200 };
  clients.written = [];

  database.ownership = [];
  database.events = [];
  database.ownershipError = null;
  database.eventError = null;

  store.cleanups = [];
  store.survivors = [];
  store.listingComplete = true;
  store.error = null;

  radar.calls = [];
  radar.error = null;
  radar.result = {
    collisions: [],
    complete: true,
    reason: null,
    transitioned: 0,
    notified: 0,
    summary: null,
    summaryKnown: true,
    advice: [],
  };

  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

/**
 * The block of code the comment carries.
 *
 * The trail is a block of text a person copies, and a rendered comment
 * hides the HTML comments the envelope is made of: the envelope is carried
 * in a fenced block, so the rendered comment shows it whole.
 *
 * @param body the text of the comment
 * @returns the text inside the fence, or `null` when there is none
 */
function fencedBlockOf(body: string): string | null {
  const fence = /```[^\n]*\n([\s\S]*?)\n```/.exec(body);
  return fence === null ? null : (fence[1] ?? null);
}

/** What was said out loud. */
function warnings(): string[] {
  return vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
}

describe('the payload of the trigger', () => {
  it('carries the event the trigger is subscribed to', () => {
    expect(PAYLOAD.eventType).toBe('avi:bitbucket:fulfilled:pullrequest');
  });

  it('carries nothing the handler does not read', () => {
    expect(Object.keys(PAYLOAD).sort()).toEqual([
      'context',
      'eventType',
      'pullrequest',
      'repository',
      'selfGenerated',
      'workspace',
    ]);
  });

  it('carries the repository the handler reads', () => {
    // The uuid of the platform is spelled with braces, and the handler
    // unwraps it once, at the boundary.
    expect(PAYLOAD.repository?.uuid).toMatch(/^\{.+\}$/);
    expect(typeof PAYLOAD.repository?.slug).toBe('string');
    expect(typeof PAYLOAD.workspace?.uuid).toBe('string');
    expect(typeof PAYLOAD.context?.cloudId).toBe('string');
  });

  it('carries the number of the pull request the handler reads', () => {
    expect(Number.isSafeInteger(PAYLOAD.pullrequest?.id)).toBe(true);
    expect(PAYLOAD.pullrequest?.id).toBeGreaterThan(0);
  });

  it('is not an event the app caused itself', () => {
    expect(PAYLOAD.selfGenerated).not.toBe(true);
  });

  it('is a payload the handler acts on', async () => {
    await onMergedFanout(PAYLOAD);

    expect(clients.calls).toContain('readPullRequestOwnership');
  });
});

describe('the fan-out of the merge event', () => {
  it('stops the event the app itself caused', async () => {
    await onMergedFanout(event({ selfGenerated: true }));

    expect(clients.calls).toEqual([]);
    expect(writtenOwnership()).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(store.cleanups).toEqual([]);
  });

  it('writes down who owns the work of the pull request that landed', async () => {
    await onMergedFanout(event());

    expect(writtenOwnership()).toEqual([
      {
        prKey: PR_KEY,
        authorId: 'account-author',
        reviewerId: 'account-reviewer',
        jiraKeys: ['PROJ-114'],
        mergedAt: new Date('2026-12-01T10:00:00.000Z'),
        summary: 'PROJ-114: the export writes one file per invoice',
        files: ['src/export/report.ts', 'src/export/report.test.ts'],
      },
    ]);
  });

  it('leaves the trail of the work in a comment, for a person to carry', async () => {
    await onMergedFanout(event());

    expect(clients.written).toHaveLength(1);
    const written = clients.written[0];
    expect(written?.prId).toBe(42);
    expect(written?.existingId).toBeNull();
    expect(written?.body).toContain('The trail of this pull request.');
    expect(written?.body).toContain('pranata:trail:v1');
    expect(written?.body).toContain('pr=repo-uuid-1:42');
    expect(written?.body).toContain('author=account-author');
    expect(written?.body).toContain('approver=account-reviewer');
    expect(written?.body).toContain('jira=PROJ-114');
    expect(written?.body).toContain('src/export/report.ts');
  });

  it('carries the envelope in a fenced block, so a rendered comment shows it whole', async () => {
    await onMergedFanout(event());

    const body = clients.written[0]?.body ?? '';
    const fenced = fencedBlockOf(body);
    expect(fenced).not.toBeNull();
    expect(fenced).toContain('<!-- pranata:trail:v1');
    expect(fenced).toContain('<!-- /pranata:trail -->');
    expect(fenced).toContain('pr=repo-uuid-1:42');
    expect(fenced).toContain('author=account-author');
    expect(fenced).toContain('approver=account-reviewer');
    expect(fenced).toContain('jira=PROJ-114');
    expect(fenced).toContain('src/export/report.ts');
  });

  it('parses the trail back out of the comment it wrote', async () => {
    await onMergedFanout(event());

    const body = clients.written[0]?.body ?? '';
    const fenced = fencedBlockOf(body) ?? '';
    expect(parseTrailEnvelope(fenced)).toEqual({
      prKey: 'repo-uuid-1:42',
      authorId: 'account-author',
      approverId: 'account-reviewer',
      jiraKeys: ['PROJ-114'],
      mergedAt: '2026-12-01T10:00:00.000Z',
      title: 'PROJ-114: the export writes one file per invoice',
      files: ['src/export/report.ts', 'src/export/report.test.ts'],
    });
  });

  it('updates the comment it wrote before, rather than writing a second one', async () => {
    clients.comments = {
      ok: true,
      value: [
        { id: 7, body: 'A comment of a person.' },
        { id: 8, body: '**The trail of this pull request.**\n\n<!-- pranata:trail:v1 pr=old -->' },
      ],
      status: 200,
    };

    await onMergedFanout(event());

    expect(clients.written).toHaveLength(1);
    expect(clients.written[0]?.existingId).toBe(8);
  });

  it('updates the last of the comments it wrote before', async () => {
    clients.comments = {
      ok: true,
      value: [
        { id: 8, body: '**The trail of this pull request.**\n\n<!-- pranata:trail:v1 pr=old -->' },
        { id: 9, body: '**The trail of this pull request.**\n\n<!-- pranata:trail:v1 pr=older -->' },
      ],
      status: 200,
    };

    await onMergedFanout(event());

    expect(clients.written).toHaveLength(1);
    expect(clients.written[0]?.existingId).toBe(9);
  });

  it('writes nothing when the comment already says it', async () => {
    const first = await onMergedFanout(event());
    expect(first).toBeUndefined();

    const body = clients.written[0]?.body ?? '';
    clients.comments = { ok: true, value: [{ id: 8, body }], status: 200 };

    await onMergedFanout(event());

    expect(clients.written).toHaveLength(1);
  });

  it('writes the trail even when the comments could not be read', async () => {
    clients.comments = { ok: false, failure: { code: 'unreadable', status: null } };

    await onMergedFanout(event());

    expect(clients.written).toHaveLength(1);
    expect(clients.written[0]?.existingId).toBeNull();
  });

  it('says that the trail of the work may be written twice, when the comments could not be read', async () => {
    clients.comments = { ok: false, failure: { code: 'unreadable', status: null } };

    await onMergedFanout(event());

    expect(warnings().some((line) => line.includes('may be written twice'))).toBe(true);
  });

  it('writes the merge down in the delivery log', async () => {
    await onMergedFanout(event());

    expect(writtenEvents()).toEqual([
      {
        prKey: PR_KEY,
        eventType: 'MERGED',
        actorId: '',
        occurredAt: new Date('2026-12-01T10:00:00.000Z'),
        detail: JSON.stringify({ files: 2 }),
      },
    ]);
  });

  it('asks the overlap radar about the pull request that landed', async () => {
    await onMergedFanout(event());

    expect(radar.calls).toEqual([
      {
        repoUuid: REPO_UUID,
        prId: PR_ID,
        files: ['src/export/report.ts', 'src/export/report.test.ts'],
        // The address of the repository comes with the pull request that
        // landed: the platform answers a repository under its workspace and
        // its slug and never under the repository alone.
        root: 'ws/repo',
      },
    ]);
  });

  it('writes a warning against the open pull request the radar found', async () => {
    radar.result = {
      collisions: [
        { prKey: `${REPO_UUID}:9`, prId: 9, files: ['src/export/report.ts'] },
      ],
      complete: true,
      reason: null,
      transitioned: 1,
      notified: 1,
      summary: null,
      summaryKnown: true,
      advice: [],
    };

    await onMergedFanout(event());

    expect(writtenEvents()).toContainEqual({
      prKey: `${REPO_UUID}:9`,
      eventType: 'WATCH_WARNED',
      actorId: '',
      occurredAt: new Date('2026-12-01T10:00:00.000Z'),
      detail: JSON.stringify({
        merged: PR_KEY,
        files: ['src/export/report.ts'],
        more: 0,
      }),
    });
  });

  it('cleans the store of everything the pull request left behind', async () => {
    await onMergedFanout(event());

    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('says that the cleanup could not look at every key of the pull request', async () => {
    store.listingComplete = false;

    await onMergedFanout(event());

    expect(warnings().join('\n')).toContain(
      `the cleanup of ${PR_KEY} could not look at every key`,
    );
  });

  it('cleans the store even when the database refused the ownership', async () => {
    database.ownershipError = new Error('the database is away');

    await onMergedFanout(event());

    expect(writtenOwnership()).toEqual([]);
    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('runs the overlap radar even when the database refused the ownership', async () => {
    database.ownershipError = new Error('the database is away');

    await onMergedFanout(event());

    expect(radar.calls).toHaveLength(1);
  });

  it('cleans the store even when the overlap radar fell over', async () => {
    radar.error = new Error('the radar fell over');

    await onMergedFanout(event());

    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('cleans the store even when the database refused the merge', async () => {
    database.eventError = new Error('the database is away');

    await onMergedFanout(event());

    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('cleans the store when the repository could not be addressed', async () => {
    clients.resolved = { ok: false, failure: { code: 'unreadable', status: null } };

    await onMergedFanout(event());

    expect(writtenOwnership()).toEqual([]);
    expect(writtenEvents()).toEqual([]);
    expect(radar.calls).toEqual([]);
    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('reads nothing when the event carries no repository', async () => {
    await onMergedFanout({
      eventType: 'avi:bitbucket:fulfilled:pullrequest',
      pullrequest: { id: PR_ID },
    });

    expect(clients.calls).toEqual([]);
    expect(store.cleanups).toEqual([]);
  });

  it('reads nothing when the event carries no pull request number', async () => {
    await onMergedFanout(event({ pullrequest: { id: 0 } }));

    expect(clients.calls).toEqual([]);
    expect(store.cleanups).toEqual([]);
  });

  it('reads nothing when the event is not about a pull request', async () => {
    await onMergedFanout(event({ eventType: 'avi:bitbucket:created:repository' }));

    expect(clients.calls).toEqual([]);
    expect(store.cleanups).toEqual([]);
  });

  it('says that the people of the pull request could not be read', async () => {
    clients.ownership = { ok: false, failure: { code: 'unreadable', status: null } };

    await onMergedFanout(event());

    expect(writtenOwnership()).toEqual([]);
    expect(warnings().join('\n')).toContain(`the people of ${PR_KEY} could not be read`);
    expect(store.cleanups).toEqual([{ repoUuid: REPO_UUID, prId: PR_ID }]);
  });

  it('records the pull request without files when the diffstat could not be read', async () => {
    clients.diffstat = { ok: false, failure: { code: 'unreadable', status: null } };

    await onMergedFanout(event());

    expect(writtenOwnership()[0]?.files).toEqual([]);
    expect(radar.calls).toEqual([]);
  });

  it('keeps the ownership row under a kilobyte when the title is enormous', async () => {
    // The title is written in characters that take more than one byte, so
    // the column of the summary is not the bound that matters: the row is.
    clients.ownership = ownership({ title: '🙂'.repeat(4000) });

    await onMergedFanout(event());

    const record = writtenOwnership()[0];
    expect(record).toBeDefined();
    const row = [
      record?.prKey,
      record?.authorId,
      record?.reviewerId,
      record?.jiraKeys.join(','),
      toSqlDateTime(record?.mergedAt ?? new Date(0)),
      record?.summary,
    ].join(' ');
    expect(new TextEncoder().encode(row).length).toBeLessThanOrEqual(MAX_OWNERSHIP_BYTES);
  });

  it('writes no summary when the other parts of the row leave no room for one', async () => {
    // The row is bound to a number of bytes, and the other parts of it are
    // longer than the row: there is no room for a summary at all. A summary
    // that is cut to a room of no bytes is cut for ever, and the handler
    // spins until the platform kills it.
    clients.ownership = ownership({
      value: {
        authorId: 'a'.repeat(MAX_OWNERSHIP_BYTES + 1),
        reviewerId: null,
        title: 'PROJ-114: the export writes one file per invoice',
        description: '',
        updatedOn: '2026-12-01T10:00:00.000Z',
      },
    });

    await onMergedFanout(event());

    const record = writtenOwnership()[0];
    expect(record).toBeDefined();
    expect(record?.summary).toBe('');
  });

  it('names no author when the platform says none', async () => {
    clients.ownership = ownership({
      value: {
        authorId: null,
        reviewerId: null,
        title: 'A pull request',
        description: '',
        updatedOn: null,
      },
    });

    await onMergedFanout(event());

    const record = writtenOwnership()[0];
    expect(record?.authorId).toBe('');
    expect(record?.reviewerId).toBeNull();
    expect(record?.jiraKeys).toEqual([]);
  });
});
