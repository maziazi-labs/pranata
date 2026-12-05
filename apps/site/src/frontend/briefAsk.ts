/**
 * What the page of the PR Criteria Brief panel asks the server.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which ticket the panel was opened for. A page that
 * could not read its context has nothing of its own to send — so it sends an
 * empty payload and asks anyway, and the sentence about a ticket the panel
 * could not tell comes back in the answer of the server.
 *
 * The words of the page are a **fallback** for the server, and they are sent
 * when the page has them: the server takes the ticket from its own context
 * first, and the page may not name another ticket while the platform names
 * one.
 *
 * The guards live here and not in the page, so that the page holds no rule
 * of its own: the page decides what to draw, and this file decides what it
 * may draw. An answer that is not one the page knows how to read is not
 * shown at all — a page that renders half of an answer is worse than a page
 * that says it could not read one.
 */

import { invoke, view } from '@forge/bridge';

import type { BriefAnswer, BriefState } from '../modules/brief/briefCompiler';
import type { Degradation } from '../../../../src/core/types';

/** The states a brief can be in. */
const STATES: readonly string[] = ['compiled', 'empty', 'unknown'];

/**
 * What the page sends about the ticket it is about.
 */
export interface BriefPayload {
  /** The key of the ticket, such as `PROJ-114`. */
  issueKey?: string;
}

/**
 * The ticket this page is about.
 *
 * A context that cannot be read, or one that names no ticket, leaves the
 * page with nothing to send. Nothing here throws.
 *
 * @returns what to send, or `null` when the page does not know its ticket
 */
export async function readBriefPayload(): Promise<BriefPayload | null> {
  try {
    const context = await view.getContext();
    const record = context as { extension?: { issue?: { key?: unknown } } } | null;
    const key = record?.extension?.issue?.key;
    if (typeof key !== 'string' || key.trim().length === 0) return null;
    return { issueKey: key.trim() };
  } catch {
    // The context could not be read. The page has nothing of its own to
    // send — and it asks anyway: the server names the ticket from its own
    // context, and the sentence comes back in that answer.
    return null;
  }
}

/**
 * Asks the server to compile the brief of this ticket.
 *
 * @param payload what the page read from its own context, when it read it
 * @returns the answer of the server, or `null` when it is not one the page can show
 */
export async function askBrief(payload: BriefPayload | null): Promise<BriefAnswer | null> {
  const response = await invoke<BriefAnswer>('compilePrBrief', payload ?? {});
  return briefAnswerOf(response);
}

/**
 * The answer of the compilation, when the page can show it.
 *
 * @param response what the server sent
 * @returns the answer, or `null` when it is not one the page can show
 */
export function briefAnswerOf(response: unknown): BriefAnswer | null {
  const record = recordOf(response);
  if (record === null) return null;

  const view = viewOf(record['view']);
  if (view === null) return null;

  const degradations = degradationsOf(record['degradations']);
  if (degradations === null) return null;

  return { view, degradations };
}

/**
 * The view the panel shows, when the answer carries one.
 *
 * @param value the value to read
 * @returns the view, or `null` when it is not one
 */
function viewOf(value: unknown): {
  state: BriefState;
  badge: string;
  headline: string;
  issueKey: string;
  brief: string | null;
  criteriaCount: number;
  rulesCount: number;
  outOfScopeCount: number;
} | null {
  const record = recordOf(value);
  if (record === null) return null;

  const state = record['state'];
  if (typeof state !== 'string' || !STATES.includes(state)) return null;
  const badge = textOf(record['badge']);
  const headline = textOf(record['headline']);
  const issueKey = textOf(record['issueKey']);
  if (badge === null || headline === null || issueKey === null) return null;

  const brief = record['brief'];
  if (brief !== null && brief !== undefined && textOf(brief) === null) return null;

  const criteriaCount = countOf(record['criteriaCount']);
  const rulesCount = countOf(record['rulesCount']);
  const outOfScopeCount = countOf(record['outOfScopeCount']);
  if (criteriaCount === null || rulesCount === null || outOfScopeCount === null) return null;

  return {
    state: state as BriefState,
    badge,
    headline,
    issueKey,
    brief: brief === null || brief === undefined ? null : textOf(brief),
    criteriaCount,
    rulesCount,
    outOfScopeCount,
  };
}

/**
 * The degradations the answer carries, when they are degradations.
 *
 * @param value the value to read
 * @returns the degradations, or `null` when they are not ones
 */
function degradationsOf(value: unknown): Degradation[] | null {
  if (!Array.isArray(value)) return null;
  const read = value.map((entry) => {
    const record = recordOf(entry);
    if (record === null) return null;
    const status = record['status'];
    if (status !== 'unknown' && status !== 'skipped') return null;
    const reason = textOf(record['reason']);
    if (reason === null) return null;
    return { status, reason };
  });
  if (read.some((entry) => entry === null)) return null;

  return read as Degradation[];
}

/**
 * A record, when the value is one.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not one
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * A text, when the value is one.
 *
 * @param value the value to read
 * @returns the text, or `null` when the value is not one
 */
function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * A count, when the value is one.
 *
 * @param value the value to read
 * @returns the count, or `null` when the value is not one
 */
function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
