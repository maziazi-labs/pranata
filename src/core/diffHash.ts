/**
 * The hashes that key the cache and the audit trail.
 *
 * Both hashes are SHA-256 over a canonical UTF-8 string, so the same logical
 * content always produces the same digest — on any machine, in any order of
 * object keys, in any run of the app.
 *
 * The diff hash is taken over the **filtered** diff, never over the raw diff
 * and never over the commit SHA. A push that only touches a lockfile
 * produces an identical filtered diff, and therefore an identical key: the
 * cache answers it for free instead of billing a second call. Keying on the
 * commit SHA would re-bill every push, which is the one mistake the LLM free
 * allowance cannot absorb.
 *
 * The context digest covers the sliced Jira and Confluence context, so that a
 * changed acceptance criterion or a changed document heading invalidates a
 * verdict that was reached against the older context.
 */

import { createHash } from 'node:crypto';

/**
 * The hash of a filtered diff, as lowercase hexadecimal.
 *
 * @param filteredDiff the diff that survived {@link filterCleanDiff}
 * @returns the SHA-256 digest, 64 hexadecimal characters
 */
export function diffHash(filteredDiff: string): string {
  return sha256(filteredDiff);
}

/**
 * The hash of the sliced external context, as lowercase hexadecimal.
 *
 * @param slicedContext the canonical text of the sliced Jira and Confluence context
 * @returns the SHA-256 digest, 64 hexadecimal characters
 */
export function contextDigest(slicedContext: string): string {
  return sha256(slicedContext);
}

/**
 * The key the audit verdict is stored under.
 *
 * @param diffHashValue the hash of the filtered diff
 * @param contextDigestValue the hash of the sliced external context
 * @returns the key, `audit:{diffHash}:{contextDigest}`
 */
export function auditKey(diffHashValue: string, contextDigestValue: string): string {
  return `audit:${diffHashValue}:${contextDigestValue}`;
}

/**
 * The key the reading guide is stored under.
 *
 * The guide depends on the diff alone: it says what to read, and the context
 * the reading came from does not change what the diff asks for.
 *
 * @param diffHashValue the hash of the filtered diff
 * @returns the key, `guide:{diffHash}`
 */
export function guideKey(diffHashValue: string): string {
  return `guide:${diffHashValue}`;
}

/**
 * The key the cut-off marker is stored under.
 *
 * The marker is not an answer, so it does not live under the key of the
 * answer: a key that holds a marker reads as a key that holds an answer, and
 * a pull request whose answer was cut off would then look audited for as long
 * as the marker lives. The marker has its own key, its own short lifetime,
 * and it is read by the code that asks the model — not by the merge gate.
 *
 * @param diffHashValue the hash of the filtered diff
 * @param contextDigestValue the hash of the sliced external context
 * @returns the key, `cutoff:{diffHash}:{contextDigest}`
 */
export function cutOffKey(diffHashValue: string, contextDigestValue: string): string {
  return `cutoff:${diffHashValue}:${contextDigestValue}`;
}

/**
 * The digest of a UTF-8 string.
 *
 * The encoding is named rather than left to the platform: the same bytes
 * must be hashed everywhere, or two instances of the app would keep two
 * different caches for one pull request.
 */
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * The canonical text of a value: JSON with sorted keys and no whitespace.
 *
 * Two values that hold the same content in a different key order produce the
 * same text, so the digest taken over it follows the content and not the
 * order in which a payload happened to be read.
 *
 * The value is plain data — objects, arrays, strings, numbers, booleans and
 * null. A value of any other kind (a `Date`, a `Map`, a class instance) is
 * written as the plain object it carries, so a caller that hashes something
 * else must not expect the digest of that something.
 */
export function canonicalJson(value: unknown): string {
  return stringify(value);
}

/** Writes a value as canonical JSON. */
function stringify(value: unknown): string {
  if (value === null) return 'null';

  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'undefined' || typeof value === 'function') return 'null';

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stringify(entry)).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => typeof entry !== 'undefined' && typeof entry !== 'function')
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${stringify(entry)}`)
      .join(',')}}`;
  }

  return 'null';
}
