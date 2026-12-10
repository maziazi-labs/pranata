import { readAuditCache, readCutOffMarker, writeAuditCache, writeCutOffMarker } from '../data/kvsStore';
import type { CacheRead, WriteScope } from '../data/kvsStore';
import { DEFAULT_TOKEN_BUDGET } from '../core/contextPacker';
import { AUDIT_TOOL, cachedAuditParser, groundAudit, parsePrAudit } from './schemas';
import type { CachedAudit, PrAudit } from './schemas';
import type { BuiltPrompt } from './prompts';
import { DEFAULT_MODEL_TIER, requestCost, runTool } from './client';
import type { LlmOutcome, ModelTier } from './client';
import {
  REASON_CACHE_UNREADABLE,
  REASON_CUT_OFF,
  REASON_NO_CHANGED_FILES,
  REASON_OUT_OF_BUDGET,
} from './reasons';

/**
 * The half of the reasoning layer that keeps the answer.
 *
 * The cache lives here, and here alone, because the cache is a key-value
 * store and the key-value store is a permission. The site app declares no
 * storage scope, so the module that reaches the store is imported only by the
 * pull request app; `client.ts` keeps the half that spends nothing and
 * touches no store, and the site app imports that half only.
 *
 * The order is the one the rules ask for: the cache first, then the model,
 * then the grounding gate, and only then the write back into the cache.
 */

/**
 * What the audit needs to know.
 */
export interface AuditRequest {
  /** The hash of the filtered diff the cache is keyed by. */
  diffHash: string;
  /** The digest of the sliced context the cache is keyed by. */
  contextDigest: string;
  /** The files the pull request changed — the set the answer is grounded in. */
  changedFiles: readonly string[];
  /** The prompt to send. */
  prompt: BuiltPrompt;
  /**
   * The scope the cache is written under.
   *
   * A write to the store needs one: the store refuses a write that did not
   * come from an event or from a person pressing a button.
   */
  scope: WriteScope;
  /**
   * The moment the cache is judged from, in epoch milliseconds.
   *
   * The run has **one** clock: the claim that checks the cache and the read
   * of the cache use the same one, so the two cannot disagree about the same
   * entry. Defaults to now.
   */
  now?: number;
  /** Which class of model may answer. Defaults to the cheap one. */
  tier?: ModelTier;
}

/** What a read of the answer cache found. */
export type CachedAuditRead =
  /** The answer is there and can be read. */
  | { kind: 'answered'; value: PrAudit }
  /** The answer is not there: it was never written, or it is too old. */
  | { kind: 'missing' }
  /** The cache could not be reached, or holds something that cannot be read. */
  | { kind: 'unreadable'; reason: string };

/**
 * Answers the audit of a pull request, from the cache when it is there.
 *
 * The order is the one the rules ask for: the cache first, then the model,
 * then the grounding gate, and only then the write back into the cache. An
 * answer that could not be reached comes back as `unknown` with the reason a
 * person reads, and no answer is written — a failed run leaves no answer, so
 * the next run is allowed to try again.
 *
 * A cut-off answer leaves a marker of its own, under a key of its own, and
 * the marker lives for an hour. It is not an answer, so it never makes the
 * pull request look audited, and the merge gate never reads it. A person who
 * presses "Run check" is not held back by it: the marker is for the events,
 * not for the person asking.
 *
 * A pull request with no changed files is refused before anything is spent:
 * the grounding of an answer is against the files the diff changed, and an
 * empty set of files would take every file-backed finding out of the answer
 * and cache that for a week.
 *
 * @param request the hashes, the files, the prompt and the scope
 * @returns the audit, or the reason there is none
 */
export async function auditDiff(request: AuditRequest): Promise<LlmOutcome<PrAudit>> {
  if (request.changedFiles.length === 0) {
    return {
      kind: 'unknown',
      reason: REASON_NO_CHANGED_FILES,
      code: 'no_changed_files',
    };
  }

  // The clock of the run: the cache is read with it and written with it, so
  // that the moment a value was written is the moment the run happened. The
  // wall clock would be a different moment, and a run that judges from
  // another one would read its own answer as too old.
  const now = request.now ?? Date.now();

  let cached: CacheRead<CachedAudit>;
  try {
    cached = await readAuditCache(
      request.diffHash,
      request.contextDigest,
      cachedAuditParser,
      now,
    );
  } catch {
    return {
      kind: 'unknown',
      reason: REASON_CACHE_UNREADABLE,
      code: 'cache_unreadable',
    };
  }

  if (cached.kind === 'hit') {
    const stored = cached.value;
    return {
      kind: 'answered',
      value: stored.audit,
      model: null,
      fromCache: true,
      cached: true,
      grounding: {
        audit: stored.audit,
        droppedPaths: stored.droppedPaths,
        droppedFindings: stored.droppedFindings,
        movedCoverage: stored.movedCoverage,
        lostMixedClaim: stored.lostMixedClaim,
      },
    };
  }

  if (requestCost(request.prompt, AUDIT_TOOL) > DEFAULT_TOKEN_BUDGET) {
    // The request does not fit into one call. This is decided before
    // anything else: a request that cannot be sent is refused whatever the
    // cache and the marker say.
    return {
      kind: 'unknown',
      reason: REASON_OUT_OF_BUDGET,
      code: 'out_of_budget',
    };
  }

  if (request.scope.kind === 'event') {
    // The answer was cut off the last time and the marker of it is still
    // fresh. Asking again would pay for the same cut-off answer again, so
    // the run answers what is known instead. A person asking is not held
    // back by a marker: the marker is for the events, and both an action of
    // the platform and a press of the panel are a person asking.
    const marker = await readCutOffMarker(request.diffHash, request.contextDigest, now);
    if (marker.kind === 'fresh') {
      return {
        kind: 'unknown',
        reason: REASON_CUT_OFF,
        code: 'cut_off',
      };
    }
    // A marker that cannot be read is treated as no marker at all: the
    // marker only saves a call, and the call is worth spending when the
    // marker is not known to be there.
  }

  const outcome = await runTool<PrAudit>({
    tool: AUDIT_TOOL,
    prompt: request.prompt,
    tier: request.tier ?? DEFAULT_MODEL_TIER,
    parse: parsePrAudit,
  });

  if (outcome.kind !== 'answered') {
    if (outcome.code === 'cut_off') {
      // The answer was cut off. The same diff is asked about again on the
      // next event, and it would be cut off again, so the cut-off is marked
      // under a key of its own: the next run answers "it was cut off"
      // without paying for the same cut-off answer twice. The marker lives
      // for an hour, and it never stands in for an answer.
      try {
        await writeCutOffMarker(request.scope, request.diffHash, request.contextDigest, now);
      } catch {
        // The marker could not be stored. The reason still says what
        // happened, and the next run pays for the answer again.
      }
    }
    return outcome;
  }

  const grounding = groundAudit(
    outcome.value,
    request.changedFiles,
    request.prompt.allowed,
  );

  let written = false;
  try {
    await writeAuditCache(
      request.scope,
      request.diffHash,
      request.contextDigest,
      {
        kind: 'answered',
        audit: grounding.audit,
        droppedPaths: grounding.droppedPaths,
        droppedFindings: grounding.droppedFindings,
        movedCoverage: grounding.movedCoverage,
        lostMixedClaim: grounding.lostMixedClaim,
      },
      now,
    );
    written = true;
  } catch {
    // The answer stands even when it cannot be stored: the person waiting
    // for the check gets an answer, and the next run pays for another call.
  }

  return {
    kind: 'answered',
    value: grounding.audit,
    model: outcome.model,
    fromCache: false,
    cached: written,
    grounding,
    ...(outcome.detail ? { detail: outcome.detail } : {}),
  };
}

/**
 * Reads the answer of a diff and a context from the cache.
 *
 * This is the door a run that may **not** ask the model comes through: a run
 * that holds no claim may not spend a credit, so it may only read what the
 * cache already holds. The clock is the caller's, so that the read and the
 * claim that decided there was an answer agree about the same entry.
 *
 * The answer that is read is the **grounded** one — the answer as the gate
 * left it — so a run that answers from the cache says the same thing about
 * the answer as the run that paid for it.
 *
 * @param request the hashes of the diff and the context, and the clock
 * @returns the answer, or why there is none
 */
export async function readCachedAudit(request: {
  diffHash: string;
  contextDigest: string;
  now?: number;
}): Promise<CachedAuditRead> {
  let cached: CacheRead<CachedAudit>;
  try {
    cached = await readAuditCache(
      request.diffHash,
      request.contextDigest,
      cachedAuditParser,
      request.now ?? Date.now(),
    );
  } catch {
    return { kind: 'unreadable', reason: REASON_CACHE_UNREADABLE };
  }
  if (cached.kind === 'hit') {
    return { kind: 'answered', value: cached.value.audit };
  }
  if (cached.kind === 'invalid') {
    // There is something there, and it cannot be read: an answer this app
    // does not understand is not an answer.
    return { kind: 'unreadable', reason: REASON_CACHE_UNREADABLE };
  }
  return { kind: 'missing' };
}
