/**
 * Reads a fixture and checks that it is what the test expects.
 *
 * A fixture is a boundary like any other: it arrives from outside the code
 * under test, and a fixture that changed its shape should fail the test
 * rather than be read as an empty payload.
 */

import { readFileSync } from 'node:fs';

import type {
  ConfluencePagePayload,
  JiraCommentPayload,
  JiraIssuePayload,
} from '../contextSlice';

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a fixture as the kind of payload it stands for.
 *
 * @param name the name of the file under `__fixtures__`
 * @param guard the check that says what the fixture holds
 * @returns the payload, once it has passed the check
 * @throws when the fixture does not hold what the test expects
 */
export function readFixture<T>(name: string, guard: (value: unknown) => value is T): T {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'),
  );

  if (!guard(raw)) {
    throw new Error(`The fixture ${name} does not hold what the test expects.`);
  }

  return raw;
}

/** Whether a value is a Jira issue. */
export function isJiraIssue(value: unknown): value is JiraIssuePayload {
  if (!isRecord(value)) return false;
  const fields = value.fields;
  return fields === undefined || fields === null || isRecord(fields);
}

/** Whether a value is a list of Jira comments. */
export function isJiraComments(value: unknown): value is JiraCommentPayload[] {
  return Array.isArray(value) && value.every((entry) => isRecord(entry));
}

/** Whether a value is a Confluence page. */
export function isConfluencePage(value: unknown): value is ConfluencePagePayload {
  if (!isRecord(value)) return false;
  const body = value.body;
  return body === undefined || body === null || isRecord(body);
}
