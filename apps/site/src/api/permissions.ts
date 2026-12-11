/**
 * The permissions of the person who is looking.
 *
 * The reads of the site app run **as the person who is looking at the
 * panel** (`api.asUser()`), so a refusal is about that person and not about
 * the app. The app has to say so in one sentence, and it has to be the same
 * sentence wherever the refusal is read — the brief, the bug panel and the
 * Rovo tool are three faces of one answer.
 *
 * The rule is here, in a module of its own, because a rule that is written
 * down twice is a rule that is written down wrongly once.
 *
 * Nothing here is a `@forge` call: the rule is a shape of data, and a shape
 * of data is read by a pure function.
 */

import type { ApiFailure } from '../../../../src/api/http';

/**
 * Whether a failed Jira read means that this account may not read the thing.
 *
 * Jira answers 404 for an issue the account may not read as well as for one
 * that is not there, so a refusal and a missing ticket look the same from the
 * outside. The panel says that this account may not read it — one sentence
 * for both causes, because naming the cause would tell the reader whether
 * the ticket is there.
 *
 * A failure that is neither is a failure of the read itself: the platform
 * had a bad day, or the answer could not be fetched, and the panel says
 * that instead of blaming the account for it.
 *
 * @param failure the failure of the read
 * @returns whether the read was refused for this account
 */
export function isAccountNotReadable(failure: ApiFailure): boolean {
  return failure.code === 'forbidden' || failure.code === 'not_found';
}
