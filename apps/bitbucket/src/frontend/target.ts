/**
 * What the page of a panel sends to the server.
 *
 * The page reads its own context — the platform measured it on the
 * development site on 2026-12-01: `extension.pullRequest.id` and
 * `extension.repository.uuid`, the uuid wrapped in braces — and it sends
 * what it read. The server reads its own context as well, and what the
 * server knows wins: the words of the page are a fallback, never the truth.
 */

import { view } from '@forge/bridge';

import type { PanelPayload } from '../../../../src/core/panelContext';
import { readPanelContextTarget } from '../../../../src/core/panelContext';

/**
 * The pull request this page is about.
 *
 * A context that cannot be read, or one that names no pull request, leaves
 * the page with nothing to ask about. Nothing here throws.
 *
 * @returns what to send, or `null` when the page does not know its pull request
 */
export async function readPanelPayload(): Promise<PanelPayload | null> {
  try {
    const context = await view.getContext();
    const target = readPanelContextTarget(context);
    if (target === null) {
      return null;
    }
    return { repositoryUuid: target.repoUuid, prId: target.prId };
  } catch {
    // The context could not be read. The page has nothing of its own to
    // send — and it asks anyway: the server names the pull request from its
    // own context, and the sentence comes back in that answer.
    return null;
  }
}
