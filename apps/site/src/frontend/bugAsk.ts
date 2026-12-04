/**
 * What the page of the Bug Trace panel asks the server.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which issue the panel was opened for. A page that
 * could not read its context has nothing of its own to send — so it sends an
 * empty payload and asks anyway, and the sentence about a bug the panel
 * could not tell comes back in the answer of the server.
 *
 * The words of the page are a **fallback** for the server, and they are sent
 * when the page has them: the server takes the issue from its own context
 * first, and the page may not name another bug while the platform names one.
 */

import { invoke, view } from '@forge/bridge';

import type { BugAssignAnswer, BugTraceAnswer } from '../../../../src/core/bugTrace';
import { bugAssignAnswerOf, bugTraceAnswerOf } from './bugAnswer';

/**
 * What the page sends about the bug it is about.
 */
export interface BugPayload {
  /** The key of the bug, such as `PROJ-114`. */
  issueKey?: string;
}

/**
 * The bug this page is about.
 *
 * A context that cannot be read, or one that names no bug, leaves the page
 * with nothing to send. Nothing here throws.
 *
 * @returns what to send, or `null` when the page does not know its bug
 */
export async function readBugPayload(): Promise<BugPayload | null> {
  try {
    const context = await view.getContext();
    const record = context as { extension?: { issue?: { key?: unknown } } } | null;
    const key = record?.extension?.issue?.key;
    if (typeof key !== 'string' || key.trim().length === 0) return null;
    return { issueKey: key.trim() };
  } catch {
    // The context could not be read. The page has nothing of its own to
    // send — and it asks anyway: the server names the bug from its own
    // context, and the sentence comes back in that answer.
    return null;
  }
}

/**
 * Asks the server what the app knows about this bug.
 *
 * @param payload what the page read from its own context, when it read it
 * @returns the answer of the server, or `null` when it is not one the page can show
 */
export async function askBugTrace(payload: BugPayload | null): Promise<BugTraceAnswer | null> {
  const response = await invoke<BugTraceAnswer>('getBugTrace', payload ?? {});
  return bugTraceAnswerOf(response);
}

/**
 * Asks the server to assign this bug to the author of the pull request it
 * was traced to, because a person pressed the button of the panel.
 *
 * @param payload what the page read from its own context, when it read it
 * @returns the answer of the server, or `null` when it is not one the page can show
 */
export async function askAssign(payload: BugPayload | null): Promise<BugAssignAnswer | null> {
  const response = await invoke<BugAssignAnswer>('assignBugToAuthor', payload ?? {});
  return bugAssignAnswerOf(response);
}
