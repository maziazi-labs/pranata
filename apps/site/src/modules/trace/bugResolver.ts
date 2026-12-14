/**
 * The resolver of the Bug Trace panel.
 *
 * Two definitions, and the difference between them is the whole design:
 *
 * - `getBugTrace` **reads.** It reads the likely owner of the bug and it
 *   writes nothing: no key, no claim, no model. Rendering the panel goes
 *   through this definition and through nothing else.
 * - `assignBugToAuthor` **writes**, because a person pressed a button. It
 *   assigns the bug to the likely owner the panel names, and it does it with
 *   the permissions of the person who pressed it.
 *
 * The bug is named by the **server's own context** first: the platform names
 * the issue the panel was opened for. The words of the page are the fallback,
 * for a page that cannot read its own context — and they are the fallback of
 * the writing definition too, because what the platform delivers in the
 * context of an issue panel is not measured. The context wins over the page,
 * so a page may not name another bug while the platform names one.
 *
 * Neither definition throws, and neither of them holds a catch of its own:
 * the **module** is the one that holds the failures it knows about — a Jira
 * that said no is an owner the app does not know, and a graph that said no is
 * a workload the app does not know.
 */

import Resolver from '@forge/resolver';

import type { BugAssignAnswer, BugTraceAnswer } from '../../../../../src/core/bugTrace';
import type { Degradation } from '../../../../../src/core/types';
import { assignBugToAuthor, readBugTrace } from './bugPanel';
import {
  PANEL_BADGE_UNKNOWN,
  REASON_PANEL_STATE_UNREADABLE,
  assignWithoutIssueSentence,
} from './reasons';

const resolver = new Resolver();

/**
 * What the page may send.
 *
 * The page names the bug it is about, and the server's own context wins
 * over it.
 */
export interface BugPanelPayload {
  /** The key of the bug, such as `PROJ-114`. */
  issueKey?: string;
}

/**
 * Reads what the Trace module knows about a bug.
 *
 * @returns what the panel shows, and what it could not tell
 */
resolver.define<BugPanelPayload, BugTraceAnswer>('getBugTrace', async ({ payload, context }) => {
  const issueKey = issueKeyOf(payload, context);
  if (issueKey === null) {
    // The panel was opened for a bug the server cannot name: there is
    // nothing to read, and the panel says that it does not know.
    return noIssueAnswer();
  }
  return readBugTrace(issueKey);
});

/**
 * Assigns a bug to the person the panel names — the likely owner of the bug,
 * which this app reads out of the issues that mention the modules the report
 * names. The person comes from the Jira issues alone: this app may not read
 * Bitbucket.
 *
 * @returns what the assignment did
 */
resolver.define<BugPanelPayload, BugAssignAnswer>('assignBugToAuthor', async (request) => {
  const issueKey = issueKeyOf(request.payload, request.context);
  if (issueKey === null) {
    return noIssueAssignAnswer();
  }
  return assignBugToAuthor(issueKey);
});

export const handler = resolver.getDefinitions();

/**
 * The bug the panel is about.
 *
 * The server's own context wins: the platform names the issue the panel was
 * opened for, and a page that names another bug does not get another bug.
 * The words of the page are the fallback, for a page that cannot read its
 * own context.
 *
 * @param payload what the page sent
 * @param context the context the platform delivered
 * @returns the key of the bug, or `null` when none is named
 */
function issueKeyOf(payload: unknown, context: unknown): string | null {
  const fromContext = issueKeyOfContext(context);
  if (fromContext !== null) return fromContext;
  return issueKeyOfPayload(payload);
}

/**
 * The key of the bug in the context of the platform.
 *
 * @param context the context the platform delivered
 * @returns the key of the bug, or `null` when the context names none
 */
function issueKeyOfContext(context: unknown): string | null {
  const extension = recordOf(recordOf(context)?.['extension']);
  const issue = recordOf(extension?.['issue']);
  return keyOf(issue?.['key']);
}

/**
 * The key of the bug in what the page sent.
 *
 * @param payload what the page sent
 * @returns the key of the bug, or `null` when the page names none
 */
function issueKeyOfPayload(payload: unknown): string | null {
  return keyOf(recordOf(payload)?.['issueKey']);
}

/**
 * A text that could be a key of a bug.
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
 * What the panel shows when the bug is not known.
 *
 * @returns what the panel shows, and what it could not tell
 */
function noIssueAnswer(): BugTraceAnswer {
  const degradations: Degradation[] = [
    { status: 'unknown', reason: REASON_PANEL_STATE_UNREADABLE },
  ];

  return {
    view: {
      state: 'unknown',
      badge: PANEL_BADGE_UNKNOWN,
      headline: REASON_PANEL_STATE_UNREADABLE,
      owner: null,
      modules: [],
      workload: null,
      attribution: null,
      candidates: [],
      recommendation: null,
      assignable: false,
      issueKey: '',
    },
    degradations,
  };
}

/**
 * What the assignment answers when the bug is not known.
 *
 * @returns what the assignment did
 */
function noIssueAssignAnswer(): BugAssignAnswer {
  return {
    result: 'refused',
    sentence: assignWithoutIssueSentence(),
    issueKey: '',
  };
}
