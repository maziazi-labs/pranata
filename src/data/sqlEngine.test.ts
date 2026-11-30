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
 * ```
 * docker run -d --name pranata-mysql -p 3307:3306 \
 *   -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=pranata mysql:8
 * PRANATA_SQL_URL=mysql://root@127.0.0.1:3307/pranata npm run test
 * ```
 */

const URL = process.env['PRANATA_SQL_URL'];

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

/** The engine, or nothing when there is none to talk to. */
async function engine(): Promise<Connection> {
  const mysql = await import('mysql2/promise');
  return await mysql.createConnection(URL ?? 'mysql://root@127.0.0.1:3306/pranata');
}

// The test is skipped, not passed, when there is no engine to talk to: a
// check that did not run must not look like a check that passed.
describe.skipIf(URL === undefined)('the statements, against a real engine', () => {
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

      const files = ownershipFilesStatement(prKey, ['src/core/invoice.ts', 'tests/invoice.test.ts']);
      await connection.execute(files.query, files.params);

      await connection.execute(STATEMENTS.recordDeliveryEvent, [
        prKey,
        'CHECK_PASS',
        'author-1',
        '2026-12-01 10:00:00',
        '{"reason":"nothing was wrong"}',
      ]);

      const history = bugHistoryStatement([
        {
          filePath: './src/core/invoice.ts',
          bugCountDelta: 1,
          lastBugAt: new Date('2026-11-30T08:00:00.000Z'),
          lastPrKey: prKey,
        },
      ]);
      await connection.execute(history.query, history.params);

      const read = bugHistoryReadStatement(['src/core/invoice.ts']);
      const historyRows = await connection.execute(read.query, read.params);
      expect(rowsOf(historyRows)).toHaveLength(1);

      const attribution = attributionStatement(['src/core/invoice.ts'], ['src/core']);
      const attributionRows = await connection.execute(attribution.query, attribution.params);
      expect(rowsOf(attributionRows)).toHaveLength(1);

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
        '2026-12-01 10:00:00',
        '{"reason":"nothing was wrong"}',
      ]);
      const totalAgain = await connection.execute(STATEMENTS.countDeliveryEvents, []);
      expect(rowsOf(totalAgain)[0]?.total).toBe(1);

      // The bug count is added, and the newest bug wins the date.
      const later = bugHistoryStatement([
        {
          filePath: 'src/core/invoice.ts',
          bugCountDelta: 2,
          lastBugAt: new Date('2026-12-01T08:00:00.000Z'),
          lastPrKey: prKey,
        },
      ]);
      await connection.execute(later.query, later.params);
      const historyAgain = await connection.execute(read.query, read.params);
      expect(rowsOf(historyAgain)[0]?.bug_count).toBe(3);

      await connection.execute(STATEMENTS.deleteOwnershipFiles, [prKey]);
      await connection.execute(STATEMENTS.deleteOwnership, [prKey]);
    } finally {
      await connection.end();
    }
  });
});
