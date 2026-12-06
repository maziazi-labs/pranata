/**
 * The resolver of the PR Criteria Brief panel.
 *
 * One definition, and it **reads**: `compilePrBrief` reads the ticket of the
 * issue the panel was opened for and compiles the brief out of it. It writes
 * nothing — no key, no claim, no model — and the panel shows what was
 * compiled.
 *
 * The ticket is named by the **server's own context** first: the platform
 * names the issue the panel was opened for. The words of the page are the
 * fallback, for a page that cannot read its own context — and they are the
 * fallback because the context wins over the page, so that a page may not
 * name another ticket while the platform names one.
 *
 * The resolver holds no catch of its own: the **module** is the one that
 * holds the failures it knows about — a Jira that said no is a brief the app
 * could not compile, and it says so in the answer.
 */

import Resolver from '@forge/resolver';

import { readBrief } from './briefCompiler';
import type { BriefAnswer } from './briefCompiler';
import { PANEL_BADGE_UNKNOWN, REASON_PANEL_STATE_UNREADABLE } from './reasons';

const resolver = new Resolver();

/**
 * What the page may send.
 *
 * The page names the ticket it is about, and the server's own context wins
 * over it.
 */
export interface BriefPanelPayload {
  /** The key of the ticket, such as `PROJ-114`. */
  issueKey?: string;
}

/**
 * Compiles the brief of the ticket the panel was opened for.
 *
 * @returns what the panel shows, and what it could not tell
 */
resolver.define<BriefPanelPayload, BriefAnswer>('compilePrBrief', async ({ payload, context }) => {
  const issueKey = issueKeyOf(payload, context);
  if (issueKey === null) {
    // The panel was opened for a ticket the server cannot name: there is
    // nothing to compile, and the panel says that it does not know.
    return noIssueAnswer();
  }
  return readBrief(issueKey);
});

export const handler = resolver.getDefinitions();

/**
 * The ticket the panel is about.
 *
 * The server's own context wins: the platform names the issue the panel was
 * opened for, and a page that names another ticket does not get another
 * ticket. The words of the page are the fallback, for a page that cannot
 * read its own context.
 *
 * @param payload what the page sent
 * @param context the context the platform delivered
 * @returns the key of the ticket, or `null` when none is named
 */
function issueKeyOf(payload: unknown, context: unknown): string | null {
  const fromContext = issueKeyOfContext(context);
  if (fromContext !== null) return fromContext;
  return issueKeyOfPayload(payload);
}

/**
 * The key of the ticket in the context of the platform.
 *
 * @param context the context the platform delivered
 * @returns the key of the ticket, or `null` when the context names none
 */
function issueKeyOfContext(context: unknown): string | null {
  const extension = recordOf(recordOf(context)?.['extension']);
  const issue = recordOf(extension?.['issue']);
  return keyOf(issue?.['key']);
}

/**
 * The key of the ticket in what the page sent.
 *
 * @param payload what the page sent
 * @returns the key of the ticket, or `null` when the page names none
 */
function issueKeyOfPayload(payload: unknown): string | null {
  return keyOf(recordOf(payload)?.['issueKey']);
}

/**
 * A text that could be a key of a ticket.
 *
 * @param value the value to read
 * @returns the key, or `null` when the value is not one
 */
function keyOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (key.length === 0 || key.length > 64) return null;
  return key;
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
 * What the panel shows when the ticket is not known.
 *
 * @returns what the panel shows, and what it could not tell
 */
function noIssueAnswer(): BriefAnswer {
  return {
    view: {
      state: 'unknown',
      badge: PANEL_BADGE_UNKNOWN,
      headline: REASON_PANEL_STATE_UNREADABLE,
      issueKey: '',
      brief: null,
      criteriaCount: 0,
      rulesCount: 0,
      outOfScopeCount: 0,
    },
    degradations: [],
  };
}
