import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The candidate rows of the site app, written and read back.
 *
 * The site app may not read Bitbucket, and the pull request app may not read
 * Jira: each app has its own database, and the rows of the pull request app
 * are not the rows of this one. The trail of a merged pull request therefore
 * reaches this app as **text a person carried**, and this app writes its own
 * candidate rows for it.
 *
 * This test writes those rows with **the repository of this app** and reads
 * them back with **the lookup of this app**, so that the loop is proved on
 * the side of the app that owns it: the row that is written is the row that
 * the attribution finds.
 *
 * The store is a stand-in that keeps the rows of the two tables the
 * attribution reads. The engine is not re-implemented here: the statements
 * are the ones the repository runs, and the stand-in answers the two that
 * matter — the write of a row of the ownership, and the lookup that joins it
 * with its files.
 */

vi.mock('@forge/sql', () => {
  const store = {
    ownership: [] as Record<string, unknown>[],
    files: [] as { pr_key: string; file_path: string; module_prefix: string }[],
  };

  return {
    sql: {
      prepare: (query: string) => ({
        bindParams: (...params: unknown[]) => ({
          execute: async () => {
            if (query.includes('INSERT INTO pr_ownership (')) {
              store.ownership.push({
                pr_key: params[0],
                author_id: params[1],
                reviewer_id: params[2],
                jira_keys: params[3],
                merged_at: params[4],
                summary: params[5],
              });
              return { rows: { affectedRows: 1 } };
            }
            if (query.includes('DELETE FROM pr_ownership_file')) {
              const prKey = params[0];
              store.files = store.files.filter((file) => file.pr_key !== prKey);
              return { rows: { affectedRows: 1 } };
            }
            if (query.includes('INSERT INTO pr_ownership_file')) {
              for (let index = 0; index < params.length; index += 3) {
                store.files.push({
                  pr_key: String(params[index]),
                  file_path: String(params[index + 1]),
                  module_prefix: String(params[index + 2]),
                });
              }
              return { rows: { affectedRows: 1 } };
            }
            if (query.includes('FROM pr_ownership_file')) {
              const files = placeholdersOf(query, 'f.file_path');
              const modules = placeholdersOf(query, 'f.module_prefix');
              const fileParams = params.slice(0, files) as string[];
              const moduleParams = params.slice(files, files + modules) as string[];
              const rows = store.files
                .filter(
                  (file) =>
                    fileParams.includes(file.file_path) ||
                    moduleParams.includes(file.module_prefix),
                )
                .map((file) => store.ownership.find((row) => row['pr_key'] === file.pr_key))
                .filter((row): row is Record<string, unknown> => row !== undefined);
              return { rows };
            }
            return { rows: [] };
          },
        }),
      }),
    },
    migrationRunner: {
      enqueue: (): void => undefined,
      run: async (): Promise<string[]> => [],
    },
  };
});

/**
 * How many values a condition of the lookup is bound to.
 *
 * @param query the statement of the lookup
 * @param column the column of the condition
 * @returns the number of the values
 */
function placeholdersOf(query: string, column: string): number {
  const match = new RegExp(`${column} IN \\(([^)]*)\\)`).exec(query);
  if (match === null || match[1] === undefined) return 0;
  return (match[1].match(/\?/g) ?? []).length;
}

import { saveOwnership, topBugAttribution } from '../../../../../src/data/ownershipRepo';
import type { OwnershipRecord } from '../../../../../src/data/ownershipRepo';

/**
 * The candidate row of a trail, as the handler of the bug writes it.
 */
const candidate: OwnershipRecord = {
  prKey: 'repo-uuid-1:42',
  authorId: 'account-author',
  reviewerId: 'account-approver',
  jiraKeys: ['PROJ-114'],
  mergedAt: new Date('2026-12-01T10:00:00.000Z'),
  summary: 'The export writes one file per invoice',
  files: ['src/export/report.ts'],
};

beforeEach(() => {
  // The stand-in keeps its rows between the tests of this file, and the
  // tests are run in order: the row of one test is not the row of another.
  // The store is emptied by the module instance that is warmed between the
  // tests, so the rows of the last test are not the rows of this one.
  vi.clearAllMocks();
});

describe('the candidate rows of the site app', () => {
  it('are found by the lookup of the site app', async () => {
    await saveOwnership(candidate);

    const found = await topBugAttribution({
      paths: ['src/export/report.ts'],
      modulePrefixes: [],
    });

    expect(found).toEqual([
      {
        prKey: 'repo-uuid-1:42',
        authorId: 'account-author',
        reviewerId: 'account-approver',
        jiraKeys: ['PROJ-114'],
        mergedAt: '2026-12-01T10:00:00.000Z',
        summary: 'The export writes one file per invoice',
      },
    ]);
  });

  it('are found by the module the bug names', async () => {
    await saveOwnership(candidate);

    const found = await topBugAttribution({
      paths: [],
      modulePrefixes: ['src/export'],
    });

    expect(found.map((row) => row.prKey)).toEqual(['repo-uuid-1:42']);
  });

  it('are nothing when the report names other files', async () => {
    await saveOwnership(candidate);

    const found = await topBugAttribution({
      paths: ['src/other/report.ts'],
      modulePrefixes: [],
    });

    expect(found).toEqual([]);
  });
});
