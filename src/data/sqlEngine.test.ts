import type { Connection } from 'mysql2/promise';
import { describe, expect, it } from 'vitest';

import {
  attributionStatement,
  bugHistoryReadStatement,
  bugHistoryStatement,
  ownershipFilesStatement,
  STATEMENTS,
} from './ownershipRepo';
import { SCHEMA_STATEMENTS } from './sqlSchema';

/**
 * The statements, run against a real engine.
 *
 * The unit tests check the statements by reading them. This file checks
 * them by running them: the DDL is applied to a real MySQL, and every
 * statement the repository runs is executed with real values.
 *
 * The engine is not part of the ordinary test run — there is no database
 * in CI — so the file is skipped unless `PRANATA_SQL_URL` points at one.
 * The platform's engine is TiDB, which speaks the MySQL protocol and
 * understands the same statements; a MySQL 8 server is the closest thing
 * to it that runs on a laptop.
 *
 * **The test empties the tables it uses.** It drops the four tables of
 * the schema at the start and deletes their rows at the end, so that it
 * can be run again and always answer the same. Point it at a database
 * that holds something you want to keep, and the test will take it away.
 *
 * ```
 * docker run -d --name pranata-mysql -p 3307:3306 \
 *   -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=pranata mysql:8
 * PRANATA_SQL_URL=mysql://root@127.0.0.1:3307/pranata npm run test
 * ```
 */

const ENGINE_URL = process.env['PRANATA_SQL_URL'];

/**
 * The rows an answer holds.
 *
 * The driver answers with a tuple: the rows and the fields. Only the rows
 * are of interest here.
 *
 * @param answer the answer of the driver
 * @returns the rows it holds
 */
function rowsOf(answer: unknown): Record<string, unknown>[] {
  const rows = (answer as [Record<string, unknown>[], unknown])[0];
  return Array.isArray(rows) ? rows : [];
}

/**
 * The engine, or nothing when there is none to talk to.
 *
 * The connection is made with `dateStrings`, so that a `DATETIME` comes
 * back as the text that was written. The driver would otherwise hand it
 * over as a `Date` read in the time zone of the machine, and the round
 * trip could not be checked at all.
 */
async function engine(): Promise<Connection> {
  const mysql = await import('mysql2/promise');
  const url = new globalThis.URL(
    ENGINE_URL ?? 'mysql://root@127.0.0.1:3306/pranata',
  );
  return await mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    dateStrings: true,
  });
}

// The test is skipped, not passed, when there is no engine to talk to: a
// check that did not run must not look like a check that passed.
describe.skipIf(ENGINE_URL === undefined)('the statements, against a real engine', () => {
  it('applies the schema and runs every statement', async () => {
    const connection = await engine();

    try {
      // The test starts from an empty database, so that it can be run
      // again and again and always answer the same.
      for (const table of [
        'file_bug_history',
        'delivery_event',
        'pr_ownership_file',
        'pr_ownership',
      ]) {
        await connection.query(`DROP TABLE IF EXISTS ${table}`);
      }

      for (const migration of SCHEMA_STATEMENTS) {
        await connection.query(migration.statement);
      }

      // The schema can be applied again: every statement is one the engine
      // can run twice.
      for (const migration of SCHEMA_STATEMENTS) {
        await connection.query(migration.statement);
      }

      const prKey = 'repo-uuid:42';
      await connection.execute(STATEMENTS.saveOwnership, [
        prKey,
        'author-1',
        null,
        'PROJ-114',
        '2026-12-01 10:00:00',
        'Adds the timezone handling to the invoice export.',
      ]);

      // The instant is written in UTC and read back in UTC: the text that
      // comes back is the text that went in.
      const owned = await connection.execute(
        'SELECT merged_at FROM pr_ownership WHERE pr_key = ?',
        [prKey],
      );
      expect(rowsOf(owned)[0]?.merged_at).toBe('2026-12-01 10:00:00');

      const files = ownershipFilesStatement(prKey, ['src/core/invoice.ts', 'tests/invoice.test.ts']);
      await connection.execute(files.query, files.params);

      await connection.execute(STATEMENTS.recordDeliveryEvent, [
        prKey,
        'CHECK_PASS',
        'author-1',
        '2026-12-01 10:00:00.000',
        '{"reason":"nothing was wrong"}',
      ]);

      const history = bugHistoryStatement([
        {
          filePath: './src/core/invoice.ts',
          bugCountDelta: 1,
          lastBugAt: new Date('2026-12-01T08:00:00.000Z'),
          lastPrKey: prKey,
        },
      ]);
      await connection.execute(history.query, history.params);

      const read = bugHistoryReadStatement(['src/core/invoice.ts']);
      const historyRows = await connection.execute(read.query, read.params);
      expect(rowsOf(historyRows)).toHaveLength(1);
      // The bug history carries its instant too.
      expect(rowsOf(historyRows)[0]?.last_bug_at).toBe('2026-12-01 08:00:00');
      expect(rowsOf(historyRows)[0]?.bug_count).toBe(1);

      const attribution = attributionStatement(['src/core/invoice.ts'], ['src/core']);
      const attributionRows = await connection.execute(attribution.query, attribution.params);
      expect(rowsOf(attributionRows)).toHaveLength(1);

      // A lookup that names only files is an ordinary one, and the
      // statement that answers it is a statement the engine can run.
      const filesOnly = attributionStatement(['src/core/invoice.ts'], []);
      const filesOnlyRows = await connection.execute(filesOnly.query, filesOnly.params);
      expect(rowsOf(filesOnlyRows)).toHaveLength(1);

      const page = await connection.execute(STATEMENTS.readDeliveryEvents, [20, 0]);
      expect(rowsOf(page)).toHaveLength(1);

      const total = await connection.execute(STATEMENTS.countDeliveryEvents, []);
      expect(rowsOf(total)[0]?.total).toBe(1);

      const byType = await connection.execute(STATEMENTS.countDeliveryEventsByType, []);
      expect(rowsOf(byType)).toHaveLength(1);

      // The same decision twice is one decision: the trigger that is
      // retried does not count it twice.
      await connection.execute(STATEMENTS.recordDeliveryEvent, [
        prKey,
        'CHECK_PASS',
        'author-1',
        '2026-12-01 10:00:00.000',
        '{"reason":"nothing was wrong"}',
      ]);
      const totalAgain = await connection.execute(STATEMENTS.countDeliveryEvents, []);
      expect(rowsOf(totalAgain)[0]?.total).toBe(1);

      // Two decisions of the same kind, taken in the same second, are two
      // decisions: the key holds the thousandth of the second.
      await connection.execute(STATEMENTS.recordDeliveryEvent, [
        prKey,
        'CHECK_PASS',
        'author-1',
        '2026-12-01 10:00:00.500',
        '{"reason":"a second check passed"}',
      ]);
      const totalThird = await connection.execute(STATEMENTS.countDeliveryEvents, []);
      expect(rowsOf(totalThird)[0]?.total).toBe(2);

      // The bug count is added. An older bug does not take the date, and
      // it does not take the pull request that belongs to the newer date:
      // the two have to belong to the same bug.
      const later = bugHistoryStatement([
        {
          filePath: 'src/core/invoice.ts',
          bugCountDelta: 2,
          lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
          lastPrKey: 'repo-uuid:7',
        },
      ]);
      await connection.execute(later.query, later.params);
      const historyAgain = await connection.execute(read.query, read.params);
      expect(rowsOf(historyAgain)[0]?.bug_count).toBe(3);
      expect(rowsOf(historyAgain)[0]?.last_bug_at).toBe('2026-12-01 08:00:00');

      const paired = await connection.execute(
        'SELECT last_bug_at, last_pr_key FROM file_bug_history WHERE file_path = ?',
        ['src/core/invoice.ts'],
      );
      expect(rowsOf(paired)[0]?.last_bug_at).toBe('2026-12-01 08:00:00');
      expect(rowsOf(paired)[0]?.last_pr_key).toBe(prKey);

      await connection.execute(STATEMENTS.deleteOwnershipFiles, [prKey]);
      await connection.execute(STATEMENTS.deleteOwnership, [prKey]);

      // The attribution of a bug is read out of the log by the key its
      // detail holds, and the engine is the one that looks for it: the
      // pattern is bound as a value, and the row that comes back is the
      // decision about that bug.
      await connection.execute(STATEMENTS.recordDeliveryEvent, [
        prKey,
        'BUG_ATTRIBUTED',
        '',
        '2026-12-01 11:00:00.000',
        JSON.stringify({ issue: 'PROJ-114', files: ['src/core/invoice.ts'], source: 'model' }),
      ]);
      const bugAttribution = await connection.execute(STATEMENTS.readBugAttributions, [
        '%"issue":"PROJ-114"%',
        100,
      ]);
      expect(rowsOf(bugAttribution)).toHaveLength(1);
      expect(rowsOf(bugAttribution)[0]?.pr_key).toBe(prKey);

      // A bug the log does not name is answered with no row at all.
      const other = await connection.execute(STATEMENTS.readBugAttributions, [
        '%"issue":"PROJ-9"%',
        100,
      ]);
      expect(rowsOf(other)).toHaveLength(0);

      // The ownership of a pull request is read by its key.
      await connection.execute(STATEMENTS.saveOwnership, [
        prKey,
        'author-1',
        null,
        'PROJ-114',
        '2026-12-01 10:00:00',
        'Adds the timezone handling to the invoice export.',
      ]);
      const ownership = await connection.execute(STATEMENTS.readOwnershipByPrKey, [prKey]);
      expect(rowsOf(ownership)).toHaveLength(1);
      expect(rowsOf(ownership)[0]?.author_id).toBe('author-1');

      const notOwned = await connection.execute(STATEMENTS.readOwnershipByPrKey, ['repo-uuid:7']);
      expect(rowsOf(notOwned)).toHaveLength(0);

      // The trail of one repository: the rows of one repository go, and
      // the rows of another stay.
      await connection.execute(STATEMENTS.saveOwnership, [
        'other-uuid:7',
        'author-2',
        null,
        'PROJ-120',
        '2026-12-01 10:00:00',
        'Another pull request.',
      ]);
      const counted = await connection.execute(STATEMENTS.countOwnershipOfRepository, [
        'repo-uuid:%',
      ]);
      expect(rowsOf(counted)[0]?.total).toBe(1);

      const decisionsBefore = await connection.execute(
        STATEMENTS.countDeliveryEventsOfRepository,
        ['repo-uuid:%'],
      );
      expect(rowsOf(decisionsBefore)[0]?.total).toBeGreaterThan(0);

      await connection.execute(STATEMENTS.deleteOwnershipFilesOfRepository, ['repo-uuid:%']);
      await connection.execute(STATEMENTS.deleteOwnershipOfRepository, ['repo-uuid:%']);
      await connection.execute(STATEMENTS.deleteDeliveryEventsOfRepository, ['repo-uuid:%']);

      const gone = await connection.execute(STATEMENTS.countOwnershipOfRepository, [
        'repo-uuid:%',
      ]);
      expect(rowsOf(gone)[0]?.total).toBe(0);
      const decisionsGone = await connection.execute(
        STATEMENTS.countDeliveryEventsOfRepository,
        ['repo-uuid:%'],
      );
      expect(rowsOf(decisionsGone)[0]?.total).toBe(0);

      // The counter of the files is not part of the trail of a
      // repository: it belongs to the file, and it stays.
      const historyKept = await connection.execute(STATEMENTS.countAllFileBugHistory, []);
      expect(rowsOf(historyKept)[0]?.total).toBe(1);

      // The rows of the other repository are still there.
      const otherCount = await connection.execute(STATEMENTS.countOwnershipOfRepository, [
        'other-uuid:%',
      ]);
      expect(rowsOf(otherCount)[0]?.total).toBe(1);

      // The whole installation: every row of every table goes.
      const allOwned = await connection.execute(STATEMENTS.countAllOwnership, []);
      expect(rowsOf(allOwned)[0]?.total).toBe(1);

      await connection.execute(STATEMENTS.deleteAllOwnershipFiles, []);
      await connection.execute(STATEMENTS.deleteAllOwnership, []);
      await connection.execute(STATEMENTS.deleteAllDeliveryEvents, []);
      await connection.execute(STATEMENTS.deleteAllFileBugHistory, []);

      const emptyOwned = await connection.execute(STATEMENTS.countAllOwnership, []);
      expect(rowsOf(emptyOwned)[0]?.total).toBe(0);
      const emptyHistory = await connection.execute(STATEMENTS.countAllFileBugHistory, []);
      expect(rowsOf(emptyHistory)[0]?.total).toBe(0);
      const emptyDecisions = await connection.execute(STATEMENTS.countAllDeliveryEvents, []);
      expect(rowsOf(emptyDecisions)[0]?.total).toBe(0);
    } finally {
      // The tables are left as they were found: empty.
      await connection.query('DELETE FROM delivery_event');
      await connection.query('DELETE FROM file_bug_history');
      await connection.query('DELETE FROM pr_ownership_file');
      await connection.query('DELETE FROM pr_ownership');
      await connection.end();
    }
  });
});
