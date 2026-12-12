/**
 * The id of a proposal of the forget surface.
 *
 * It lives apart from `forgetSurface.ts` on purpose: that module holds the
 * words and the views of the surface, and the panel imports it **as values**,
 * so its graph is bundled for the browser — where `node:crypto` does not
 * resolve. The hash stays here, next to the one caller that needs it, and the
 * surface receives the id as an argument.
 *
 * The id is the digest of the scope and the account: the second click
 * recomputes it, and a scope or an account that changed between the two
 * clicks does not match it any more. The id is also the key of the record
 * the server keeps of the proposal — a record of its own, which the platform
 * is asked to keep for a day and which the confirmation spends. The id
 * proves what was proposed; the record is what proves that something was
 * proposed at all.
 */

import { createHash } from 'node:crypto';

import { canonicalJson } from './diffHash';
import type { ForgetScope } from './forgetSurface';

/**
 * The id of a proposal.
 *
 * @param scope what would be forgotten
 * @param requestedBy the account that asked
 * @returns the id of the proposal
 */
export function proposalIdOf(scope: ForgetScope, requestedBy: string): string {
  return createHash('sha256')
    .update(canonicalJson({ scope, requestedBy }))
    .digest('hex');
}
