/**
 * The `@forge/kvs` boundary of Pranata.
 *
 * Five rules shape this module.
 *
 * - **Render reads, events write.** A KVS write costs 20× what a read costs,
 *   so a write happens only when something changed, and only from a surface
 *   that has a reason to write: an event handler, or the person who pressed
 *   a button. A panel that renders has neither, so it cannot get a scope and
 *   cannot write.
 * - **Keys are bounded and unwrapped.** Forge storage rejects the `{...}`
 *   form of a Bitbucket UUID, so every key is built from an unwrapped
 *   repository UUID, and every stored value is bounded in size.
 * - **Nothing is appended.** A pull request's state is replaced whole, so a
 *   burst of pushes leaves one value, not a log.
 * - **A store that cannot answer says so.** A read that fails is not a read
 *   that found nothing: the state of a pull request comes back as a result
 *   that names what happened, because a merge gate that cannot read the
 *   state must not look like a merge gate that found nothing to block.
 * - **A value that comes back is checked.** A cached verdict is handed to the
 *   caller only after the caller's own parser has accepted it, because a
 *   stored value is data and data is checked before it is believed.
 *
 * The module is the only place in the Pranata app that talks to `@forge/kvs`,
 * so the key format is written down once and stays in one place.
 */

import { kvs, WhereConditions } from '@forge/kvs';

import { PULL_REQUEST_STATUSES, type PullRequestStatus } from '../core/types';
import { unwrapUuid } from '../core/uuid';

/** The prefix every key of one pull request shares. */
export const PR_KEY_PREFIX = 'pr:';

/** The prefix every key of the open-pull-request index shares. */
export const OPEN_PR_KEY_PREFIX = 'openpr:';

/** How long a cached model verdict may be reused: seven days. */
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a burst of pushes waits before the model may run again. */
export const DEFAULT_LLM_COOLDOWN_MS = 60_000;

/** The most findings one pull request's state may hold. */
export const MAX_STATE_FAILURES = 5;

/** The most lines one finding's message may hold. */
export const MAX_FAILURE_LINES = 2;

/** The most changed paths one pull request's file list may hold. */
export const MAX_PR_FILES = 200;

/** How many days an open-pull-request entry may live before it expires. */
export const OPEN_PR_TTL_DAYS = 30;

/** How many times a cleanup pass that finds keys left over is repeated. */
export const MAX_CLEANUP_ATTEMPTS = 3;

/** How many keys one listing pass reads at a time. */
const LIST_PAGE_SIZE = 200;

/** One millisecond in a day, for turning a lifetime into a TTL option. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The state of one pull request, as the merge check and the panel read it. */
export interface PrState {
  /** Where the pull request stands in the Check → Decide loop. */
  status: PullRequestStatus;
  /** The commit the state was reached at. */
  commitSha: string;
  /**
   * When the decision was reached: the moment of the check that changed
   * something. A check that found nothing new writes nothing, so this is not
   * the moment of the last check — a value that changed on every check would
   * cost a write on every check. The field says `decided` and not `checked`
   * because that is what it holds.
   */
  decidedAt: string;
  /** The short summary of what failed, at most a couple of lines each. */
  failures: string[];
  /** Who the pull request would be assigned to, when a hint is known. */
  assigneeHint?: string;
}

/** What a read of a pull request's state found. */
export type PrStateRead =
  /** The state is there and could be read. */
  | { kind: 'found'; state: PrState }
  /** Nothing is stored for this pull request. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/** What a write of a pull request's state did. */
export interface StateWrite {
  /** Whether the state was written. */
  written: boolean;
  /** The findings that did not fit and were dropped. */
  droppedFindings: number;
  /** The lines of the findings that did not fit and were dropped. */
  droppedLines: number;
}

/** What a write of a pull request's file list did. */
export interface FilesWrite {
  /** Whether the list was written. */
  written: boolean;
  /** The changed paths that did not fit and were dropped. */
  droppedPaths: number;
}

/** One pull request the index knows to be open. */
export interface OpenPrEntry {
  /** The repository the pull request lives in, unwrapped. */
  repoUuid: string;
  /** The pull request's number. */
  prId: number;
  /** When the index last saw this pull request, as an ISO timestamp. */
  updatedAt: string;
}

/** The index of the pull requests that are still open. */
export interface OpenPrIndex {
  /** The open pull requests, the newest first. */
  entries: OpenPrEntry[];
  /**
   * Whether every entry could be read.
   *
   * `false` means the index cannot be trusted to be the whole truth: either
   * the store could not be listed, or one of the entries was stored in a
   * shape this module does not write. A caller that treats an incomplete
   * index as "no pull requests are open" would stop watching every pull
   * request, so the flag is there to be read.
   */
  complete: boolean;
}

/**
 * The check a caller makes of a value that comes back from the store.
 *
 * The store does not know what a verdict looks like — that is the reasoning
 * layer's business — so the caller brings the check. The check answers with
 * the value it accepted, or with the reason it refused it. A value that is
 * itself `null` can still be accepted: the answer, not the value, says what
 * happened.
 */
export type CacheParser<T> = (
  value: unknown,
) => { ok: true; value: T } | { ok: false; reason: string };

/** What a read of a cache found. */
export type CacheRead<T> =
  /** A cached value that the caller's own check accepted. */
  | { kind: 'hit'; value: T }
  /** Nothing cached, or nothing cached that is still fresh. */
  | { kind: 'miss' }
  /** Something is cached, but the caller's check refused it. */
  | { kind: 'invalid'; reason: string };

/** What a write of a cache did. */
export interface CacheWrite {
  /**
   * Whether the platform will expire the key on its own.
   *
   * `false` means the platform refused the expiry option: the value is
   * stored and the envelope still decides when it is too old, but the key
   * stays in the store until something writes over it.
   */
  expiryScheduled: boolean;
}

/** The decision about a model run. */
export interface LlmClaim {
  /** Whether the model may run now. */
  allowed: boolean;
  /** What made the decision. */
  reason: 'claimed' | 'bypassed' | 'held' | 'already-audited';
  /** When the model last ran, in epoch milliseconds, or `null` if never. */
  lastRunAt: number | null;
  /** The commit the last run answered for, or `null` when it is not known. */
  lastRunCommitSha: string | null;
  /** The context the last run answered for, or `null` when it is not known. */
  lastRunContextDigest: string | null;
  /** How long to wait before the model may run, in milliseconds. */
  retryAfterMs: number;
}

/** The options that decide whether the model may run for a pull request. */
export interface LlmClaimOptions {
  /** The repository the pull request lives in. */
  repoUuid: string;
  /** The pull request's number. */
  prId: number | string;
  /** The moment to judge from, in epoch milliseconds. Defaults to now. */
  now?: number;
  /** How long the model has to wait between runs. Defaults to a minute. */
  cooldownMs?: number;
  /**
   * Whether a person asked for this run by hand. A manual run ignores the
   * cooldown, because the person asking is waiting for the answer.
   */
  bypass?: boolean;
  /**
   * The commit the run would answer for.
   *
   * With it, the claim can tell "the same commit was already audited" from
   * "a new commit needs an answer", which a timestamp alone cannot.
   */
  commitSha?: string;
  /**
   * The digest of the context the run would answer for.
   *
   * The audit cache is keyed by the diff *and* the context, so the claim
   * needs both to know whether the question was already answered.
   */
  contextDigest?: string;
}

/** What a cleanup did. */
export interface CleanupResult {
  /** The keys that were deleted. */
  deletedKeys: string[];
  /** The keys that could not be deleted. */
  failedKeys: string[];
  /** The keys that were still there when the cleanup looked again. */
  survivors: string[];
  /**
   * Whether every key of the pull request could be listed.
   *
   * `false` means the store could not be searched, so only the keys this
   * module writes are known: a key another part of the app wrote under the
   * same prefix may have survived without being seen.
   */
  listingComplete: boolean;
  /** How many listing passes the cleanup took. */
  attempts: number;
}

/**
 * Proof that a write comes from an event handler.
 *
 * The scope is a capability: only {@link eventScope} can make one, and it
 * only makes one for a payload that is a pull request event. The compiler
 * cannot tell an event handler from a resolver, so this is a check the
 * runtime makes, not a guarantee the type system gives.
 */
export interface EventScope {
  readonly kind: 'event';
}

/**
 * Proof that a write comes from a person who asked for it.
 *
 * A panel that renders is not a person asking: it is the app showing
 * something. A custom action is a person asking. The two are the same kind
 * of resolver to the platform, so the difference is made by the request the
 * action carries — {@link actionScope} only makes a scope for a request
 * that names the action that was pressed.
 */
export interface ActionScope {
  readonly kind: 'action';
}

/** A scope that lets a write happen. */
export type WriteScope = EventScope | ActionScope;

/**
 * The scopes this module has handed out.
 *
 * The set is weak, so it keeps no memory of a scope that is gone, and it
 * holds no data: it is a registry of capabilities, not a cache.
 */
const issuedScopes = new WeakSet<object>();

/**
 * Take an event scope for a pull request event.
 *
 * The payload is checked, because the whole point of the scope is that a
 * render path cannot have one: a panel resolver is handed a request, not a
 * pull request event.
 */
export function eventScope(payload: unknown): EventScope {
  if (!isPullRequestEvent(payload)) {
    throw new KvsStoreError(
      'an event scope needs a pull request event: an eventType of avi:bitbucket:…, ' +
        'a repository with a uuid and a pull request with an id',
    );
  }
  const scope: EventScope = { kind: 'event' };
  issuedScopes.add(scope);
  return scope;
}

/**
 * Take an action scope for the request of a button somebody pressed.
 *
 * The request is checked for the fields an action carries and a render does
 * not. Which of them the platform delivers has not been measured against a
 * live install, so all three are accepted, and a request with none of them
 * is refused with a message that says what was looked for.
 */
export function actionScope(request: unknown): ActionScope {
  const marker = actionMarkerOf(request);
  if (marker === null) {
    throw new KvsStoreError(
      'an action scope needs the request of the action that was pressed: ' +
        'none of payload.actionId, payload.actionToken, payload.actionVerb was there',
    );
  }
  const scope: ActionScope = { kind: 'action' };
  issuedScopes.add(scope);
  return scope;
}

/** A failure of this module that the caller has to handle or report. */
export class KvsStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KvsStoreError';
  }
}

/** The number of a pull request, from a number or from a numeric string. */
export function normalizePrId(prId: number | string): number {
  if (typeof prId === 'number') {
    if (!Number.isSafeInteger(prId) || prId <= 0) {
      throw new KvsStoreError(`the pull request number ${prId} is not a pull request number`);
    }
    return prId;
  }
  const text = prId.trim();
  if (!/^[0-9]+$/.test(text)) {
    throw new KvsStoreError(`the pull request number "${prId}" is not a pull request number`);
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new KvsStoreError(`the pull request number "${prId}" is not a pull request number`);
  }
  return parsed;
}

/** The prefix every key of one pull request shares. */
export function prKeyPrefix(repoUuid: string, prId: number | string): string {
  return `${PR_KEY_PREFIX}${unwrapUuid(repoUuid)}:${normalizePrId(prId)}:`;
}

/** The key that holds the state of one pull request. */
export function prStateKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}state`;
}

/** The key that holds the changed paths of one pull request. */
export function prFilesKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}files`;
}

/** The key that holds when the model last ran for one pull request. */
export function prLastLlmRunAtKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}lastLlmRunAt`;
}

/** The key that holds the entry of one pull request in the open index. */
export function openPrKey(repoUuid: string, prId: number | string): string {
  return `${OPEN_PR_KEY_PREFIX}${unwrapUuid(repoUuid)}:${normalizePrId(prId)}`;
}

/** The key that holds a cached model verdict for a diff and a context. */
export function auditCacheKey(diffHash: string, contextDigest: string): string {
  return `audit:${diffHash}:${contextDigest}`;
}

/** The key that holds a cached reading guide for a diff. */
export function guideCacheKey(diffHash: string): string {
  return `guide:${diffHash}`;
}

/**
 * Read the state of a pull request.
 *
 * The result says what happened, because the merge gate reads this: a state
 * that cannot be read must not look like a state that holds nothing to
 * block.
 */
export async function readPrState(
  repoUuid: string,
  prId: number | string,
): Promise<PrStateRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prStateKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  const state = parsePrState(stored);
  if (state === null) {
    return {
      kind: 'unreadable',
      reason: 'the stored state is not the shape this module writes',
    };
  }
  return { kind: 'found', state };
}

/**
 * Read the changed paths of a pull request.
 *
 * A store that cannot answer throws, because an empty list would look like a
 * pull request without changed files, which is a different thing.
 */
export async function readPrFiles(
  repoUuid: string,
  prId: number | string,
): Promise<string[]> {
  const stored = await kvs.get<unknown>(prFilesKey(repoUuid, prId));
  return parseStrings(stored);
}

/**
 * Store the state of a pull request, replacing whatever was there.
 *
 * The write is skipped when the stored state already says the same thing —
 * the same status, commit, findings and hint — because a write costs 20× a
 * read and a repeated check that changed nothing is worth nothing. The
 * timestamp that travels with the state is therefore the moment the decision
 * was reached.
 *
 * Returns what was written and what did not fit.
 */
export async function savePrState(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  state: PrState,
): Promise<StateWrite> {
  requireWriteScope(scope);
  const bounded = boundState(state);
  const current = await readPrState(repoUuid, prId);
  if (current.kind === 'found' && sameDecision(current.state, bounded.state)) {
    return { written: false, droppedFindings: 0, droppedLines: 0 };
  }
  await kvs.set(prStateKey(repoUuid, prId), bounded.state);
  return {
    written: true,
    droppedFindings: bounded.droppedFindings,
    droppedLines: bounded.droppedLines,
  };
}

/**
 * Store the changed paths of a pull request, replacing whatever was there.
 *
 * Returns what was written and what did not fit.
 */
export async function savePrFiles(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  files: readonly string[],
): Promise<FilesWrite> {
  requireWriteScope(scope);
  const bounded = parseStrings(files).slice(0, MAX_PR_FILES);
  const current = await readPrFiles(repoUuid, prId);
  if (sameStrings(current, bounded)) {
    return { written: false, droppedPaths: 0 };
  }
  await kvs.set(prFilesKey(repoUuid, prId), bounded);
  return { written: true, droppedPaths: Math.max(0, files.length - bounded.length) };
}

/** Read when the model last ran for a pull request, in epoch milliseconds. */
export async function readLastLlmRunAt(
  repoUuid: string,
  prId: number | string,
): Promise<number | null> {
  const record = await readLlmRecord(repoUuid, prId);
  return record === null ? null : record.at;
}

/**
 * Take the right to run the model for a pull request.
 *
 * A burst of pushes must not turn into a burst of model calls, so the run is
 * *claimed*: the claim is written before the model runs, and a second claim
 * while the first one is still warm is refused. A manual run ignores the
 * cooldown, because the person asking is waiting for the answer.
 *
 * The claim knows what the run would answer for. When the last run already
 * answered for the same commit and the same context, and its answer is
 * still in the cache, the claim is refused with `already-audited`: running
 * again would pay for an answer that is already there.
 *
 * The claim is a read followed by a write, and the write is made with the
 * platform's "fail if the key is there" policy where the platform honours
 * it; the claim is then read back to see whether it is the one that is
 * stored. Two handlers that claim in the same instant can both be told they
 * hold the claim — the window between the write and the read back is short,
 * and it is far shorter than the model run the claim replaces — so the
 * residual race is stated here rather than hidden.
 */
export async function claimLlmRun(
  scope: WriteScope,
  options: LlmClaimOptions,
): Promise<LlmClaim> {
  requireWriteScope(scope);
  const now = options.now ?? Date.now();
  const cooldown = options.cooldownMs ?? DEFAULT_LLM_COOLDOWN_MS;
  const key = prLastLlmRunAtKey(options.repoUuid, options.prId);
  const current = await readLlmRecord(options.repoUuid, options.prId);
  const identity: LlmIdentity = {
    commitSha: options.commitSha ?? null,
    contextDigest: options.contextDigest ?? null,
  };

  if (options.bypass === true) {
    await writeLlmRecord(key, { id: newToken(), at: now, ...identity });
    return {
      allowed: true,
      reason: 'bypassed',
      lastRunAt: now,
      lastRunCommitSha: identity.commitSha,
      lastRunContextDigest: identity.contextDigest,
      retryAfterMs: 0,
    };
  }

  if (current !== null) {
    if (answersTheSameQuestion(current, identity, now)) {
      return {
        allowed: false,
        reason: 'already-audited',
        lastRunAt: current.at,
        lastRunCommitSha: current.commitSha,
        lastRunContextDigest: current.contextDigest,
        retryAfterMs: 0,
      };
    }
    if (cooldown > 0) {
      const elapsed = Math.max(0, now - current.at);
      if (elapsed < cooldown) {
        return {
          allowed: false,
          reason: 'held',
          lastRunAt: current.at,
          lastRunCommitSha: current.commitSha,
          lastRunContextDigest: current.contextDigest,
          retryAfterMs: cooldown - elapsed,
        };
      }
    }
  }

  const record: LlmRecord = { id: newToken(), at: now, ...identity };
  if (current === null) {
    const held = await tryClaim(key, record);
    if (!held) {
      const other = await readLlmRecord(options.repoUuid, options.prId);
      return heldClaim(other, now, cooldown);
    }
    return {
      allowed: true,
      reason: 'claimed',
      lastRunAt: now,
      lastRunCommitSha: identity.commitSha,
      lastRunContextDigest: identity.contextDigest,
      retryAfterMs: 0,
    };
  }

  // The record that is there has gone cold, so this claim takes it over.
  // The write overwrites the cold record, and the read back tells this
  // caller whether the claim that is stored is the one it made.
  await kvs.set(key, record);
  const stored = parseLlmRecord(await kvs.get<unknown>(key));
  if (stored === null || stored.id !== record.id) {
    const other = await readLlmRecord(options.repoUuid, options.prId);
    return heldClaim(other, now, cooldown);
  }
  return {
    allowed: true,
    reason: 'claimed',
    lastRunAt: now,
    lastRunCommitSha: identity.commitSha,
    lastRunContextDigest: identity.contextDigest,
    retryAfterMs: 0,
  };
}

/**
 * Read a cached model verdict.
 *
 * A cached verdict is only reused while it is younger than seven days, and
 * only for the same diff *and* the same context: a changed acceptance
 * criterion must not be answered by a verdict that was reached against the
 * older criterion.
 *
 * The value is handed over only after the caller's own check has accepted
 * it, and a value the check refuses comes back as `invalid` rather than as a
 * hit, so a stale shape can never pass for an answer.
 *
 * A store that cannot be reached throws: a cache that cannot be read must
 * not look like a cache that holds nothing, because a miss is a bill.
 */
export async function readAuditCache<T>(
  diffHash: string,
  contextDigest: string,
  parse: CacheParser<T>,
  now: number = Date.now(),
): Promise<CacheRead<T>> {
  const stored = await kvs.get<unknown>(auditCacheKey(diffHash, contextDigest));
  return readEnvelope<T>(stored, parse, now);
}

/** Store a model verdict for a diff and a context. */
export async function writeAuditCache<T>(
  scope: WriteScope,
  diffHash: string,
  contextDigest: string,
  value: T,
  now: number = Date.now(),
): Promise<CacheWrite> {
  requireWriteScope(scope);
  return setWithExpiry(auditCacheKey(diffHash, contextDigest), { value, writtenAt: now });
}

/** Read a cached reading guide, which depends on the diff alone. */
export async function readGuideCache<T>(
  diffHash: string,
  parse: CacheParser<T>,
  now: number = Date.now(),
): Promise<CacheRead<T>> {
  const stored = await kvs.get<unknown>(guideCacheKey(diffHash));
  return readEnvelope<T>(stored, parse, now);
}

/** Store a reading guide for a diff. */
export async function writeGuideCache<T>(
  scope: WriteScope,
  diffHash: string,
  value: T,
  now: number = Date.now(),
): Promise<CacheWrite> {
  requireWriteScope(scope);
  return setWithExpiry(guideCacheKey(diffHash), { value, writtenAt: now });
}

/**
 * Read the index of the pull requests that are still open.
 *
 * The index is one key per open pull request, not one document: two
 * handlers that write the index at the same time write different keys, so
 * neither can lose the other's entry.
 */
export async function readOpenPrIndex(): Promise<OpenPrIndex> {
  const listing = await listKeys(OPEN_PR_KEY_PREFIX, null);
  if (!listing.complete) {
    return { entries: [], complete: false };
  }
  const stored = await Promise.all(
    listing.keys.map(async (key) => ({ key, value: await kvs.get<unknown>(key) })),
  );
  const entries: OpenPrEntry[] = [];
  let complete = true;
  for (const item of stored) {
    const entry = parseOpenPrEntry(item.value);
    if (entry === null) {
      complete = false;
      continue;
    }
    entries.push(entry);
  }
  entries.sort((left, right) =>
    left.updatedAt < right.updatedAt ? 1 : left.updatedAt > right.updatedAt ? -1 : 0,
  );
  return { entries, complete };
}

/**
 * Note that a pull request is open, adding it to the index or refreshing the
 * entry it already has.
 *
 * The entry expires on its own after a month, so an entry whose pull request
 * was closed without an event does not stay in the store forever.
 */
export async function upsertOpenPr(
  scope: EventScope,
  repoUuid: string,
  prId: number | string,
  now: number = Date.now(),
): Promise<void> {
  requireEventScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(now);
  const bare = unwrapUuid(repoUuid);
  await setWithTtl(
    openPrKey(bare, id),
    {
      repoUuid: bare,
      prId: id,
      updatedAt: new Date(at).toISOString(),
    },
    OPEN_PR_TTL_DAYS,
  );
}

/** Note that a pull request is no longer open, dropping it from the index. */
export async function removeOpenPr(
  scope: EventScope,
  repoUuid: string,
  prId: number | string,
): Promise<void> {
  requireEventScope(scope);
  await kvs.delete(openPrKey(repoUuid, normalizePrId(prId)));
}

/**
 * Remove everything the app stored for one pull request.
 *
 * Every key under the pull request's prefix goes, including a key this module
 * did not write — a pull request that was merged must leave nothing behind
 * that the merge check could still read. The pull request is also dropped
 * from the open index, so the stale-PR watchdog stops watching it.
 *
 * The keys are deleted first and the index afterwards. A delete that fails
 * does not stop the cleanup: the failure is reported in the result, and the
 * index entry still goes, because a merged pull request must not go on
 * being watched. The keys are looked at once more when the cleanup is done,
 * so a key that survived is named in the result rather than left quietly
 * behind.
 */
export async function cleanupPullRequest(
  scope: EventScope,
  repoUuid: string,
  prId: number | string,
): Promise<CleanupResult> {
  requireEventScope(scope);
  const id = normalizePrId(prId);
  const prefix = prKeyPrefix(repoUuid, id);
  const known = [
    prStateKey(repoUuid, id),
    prFilesKey(repoUuid, id),
    prLastLlmRunAtKey(repoUuid, id),
  ];
  const deleted = new Set<string>();
  const failed = new Set<string>();
  let attempts = 0;

  while (attempts < MAX_CLEANUP_ATTEMPTS) {
    attempts += 1;
    const listing = await listKeys(prefix, known);
    if (listing.keys.length === 0) {
      break;
    }
    for (const key of listing.keys) {
      try {
        await kvs.delete(key);
        deleted.add(key);
      } catch {
        failed.add(key);
      }
    }
  }

  const lastListing = await listKeys(prefix, known);

  const membership = openPrKey(repoUuid, id);
  try {
    const stored = await kvs.get<unknown>(membership);
    if (stored !== undefined) {
      try {
        await kvs.delete(membership);
        deleted.add(membership);
      } catch {
        failed.add(membership);
      }
    }
  } catch {
    failed.add(membership);
  }

  return {
    deletedKeys: [...deleted],
    failedKeys: [...failed],
    survivors: lastListing.keys,
    listingComplete: lastListing.complete,
    attempts,
  };
}

/** The stored shape of a pull request's state, when it is the right shape. */
function parsePrState(stored: unknown): PrState | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as {
    status?: unknown;
    commitSha?: unknown;
    decidedAt?: unknown;
    failures?: unknown;
    assigneeHint?: unknown;
  };
  if (!isPullRequestStatus(candidate.status)) {
    return null;
  }
  if (typeof candidate.commitSha !== 'string' || typeof candidate.decidedAt !== 'string') {
    return null;
  }
  const state: PrState = {
    status: candidate.status,
    commitSha: candidate.commitSha,
    decidedAt: candidate.decidedAt,
    failures: parseStrings(candidate.failures),
  };
  if (typeof candidate.assigneeHint === 'string') {
    state.assigneeHint = candidate.assigneeHint;
  }
  return state;
}

/** Whether a stored status is one this app knows. */
function isPullRequestStatus(value: unknown): value is PullRequestStatus {
  return (
    typeof value === 'string' &&
    (PULL_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}

/** The strings of a stored list, dropping anything that is not a string. */
function parseStrings(stored: unknown): string[] {
  if (!Array.isArray(stored)) {
    return [];
  }
  const values: string[] = [];
  for (const item of stored as unknown[]) {
    if (typeof item === 'string') {
      values.push(item);
    }
  }
  return values;
}

/** A state that is bounded, with a count of what did not fit. */
interface BoundedState {
  state: PrState;
  droppedFindings: number;
  droppedLines: number;
}

/** Bound a state so that one pull request cannot fill the store. */
function boundState(state: PrState): BoundedState {
  const kept = state.failures.slice(0, MAX_STATE_FAILURES);
  const bounded: PrState = {
    status: state.status,
    commitSha: state.commitSha,
    decidedAt: state.decidedAt,
    failures: kept.map(boundMessage),
  };
  if (state.assigneeHint !== undefined) {
    bounded.assigneeHint = state.assigneeHint;
  }
  let droppedLines = 0;
  for (const message of kept) {
    droppedLines += Math.max(0, message.split('\n').length - MAX_FAILURE_LINES);
  }
  return {
    state: bounded,
    droppedFindings: Math.max(0, state.failures.length - kept.length),
    droppedLines,
  };
}

/** Keep the first lines of a finding's message. */
function boundMessage(message: string): string {
  const lines = message.split('\n');
  if (lines.length <= MAX_FAILURE_LINES) {
    return message;
  }
  return `${lines.slice(0, MAX_FAILURE_LINES).join('\n')} …`;
}

/** Whether two states say the same thing, ignoring when the decision was reached. */
function sameDecision(left: PrState, right: PrState): boolean {
  return (
    left.status === right.status &&
    left.commitSha === right.commitSha &&
    left.assigneeHint === right.assigneeHint &&
    sameStrings(left.failures, right.failures)
  );
}

/** Whether two lists hold the same strings in the same order. */
function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** What is stored under the key that remembers the last model run. */
interface LlmRecord {
  /** A token that tells this claim apart from another one. */
  id: string;
  /** When the run was claimed, in epoch milliseconds. */
  at: number;
  /** The commit the run answered for, when the caller said which one. */
  commitSha: string | null;
  /** The context the run answered for, when the caller said which one. */
  contextDigest: string | null;
}

/** The question a run would answer. */
interface LlmIdentity {
  commitSha: string | null;
  contextDigest: string | null;
}

/**
 * Whether the last run already answered the question this run would answer.
 *
 * Both halves have to be known: a run against the same commit but a changed
 * context is a different question, and the audit cache is keyed by both.
 */
function answersTheSameQuestion(record: LlmRecord, identity: LlmIdentity, now: number): boolean {
  if (record.commitSha === null || record.contextDigest === null) {
    return false;
  }
  if (identity.commitSha === null || identity.contextDigest === null) {
    return false;
  }
  if (record.commitSha !== identity.commitSha || record.contextDigest !== identity.contextDigest) {
    return false;
  }
  // The answer is only still there while the cache keeps it.
  return now - record.at < CACHE_TTL_MS;
}

/** The answer to a claim that another handler holds. */
function heldClaim(other: LlmRecord | null, now: number, cooldown: number): LlmClaim {
  const retryAfterMs =
    other === null ? cooldown : Math.max(0, cooldown - Math.max(0, now - other.at));
  return {
    allowed: false,
    reason: 'held',
    lastRunAt: other?.at ?? null,
    lastRunCommitSha: other?.commitSha ?? null,
    lastRunContextDigest: other?.contextDigest ?? null,
    retryAfterMs,
  };
}

/** Read the record of the last model run, when there is one. */
async function readLlmRecord(repoUuid: string, prId: number | string): Promise<LlmRecord | null> {
  const stored = await kvs.get<unknown>(prLastLlmRunAtKey(repoUuid, prId));
  return parseLlmRecord(stored);
}

/** The stored shape of the last-run record, when it is the right shape. */
function parseLlmRecord(stored: unknown): LlmRecord | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as { id?: unknown; at?: unknown; commitSha?: unknown; contextDigest?: unknown };
  if (typeof candidate.id !== 'string' || typeof candidate.at !== 'number') {
    return null;
  }
  if (!Number.isFinite(candidate.at)) {
    return null;
  }
  return {
    id: candidate.id,
    at: candidate.at,
    commitSha: typeof candidate.commitSha === 'string' ? candidate.commitSha : null,
    contextDigest:
      typeof candidate.contextDigest === 'string' ? candidate.contextDigest : null,
  };
}

/** Write the record of a model run, replacing whatever was there. */
async function writeLlmRecord(key: string, record: LlmRecord): Promise<void> {
  await kvs.set(key, record);
}

/**
 * Try to take the claim on the last-run record.
 *
 * The write asks the platform to fail when the key is already there, which
 * is what makes two claims at once pick a winner. A platform that does not
 * know the option overwrites the record instead; the read back then tells
 * this caller that the claim is not the one that is stored.
 */
async function tryClaim(key: string, record: LlmRecord): Promise<boolean> {
  try {
    await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch {
    const stored = await kvs.get<unknown>(key);
    const other = parseLlmRecord(stored);
    if (other === null) {
      // The record is gone or unreadable: nobody holds the claim.
      await kvs.set(key, record);
      const reread = parseLlmRecord(await kvs.get<unknown>(key));
      return reread !== null && reread.id === record.id;
    }
    return false;
  }
  const stored = await kvs.get<unknown>(key);
  const mine = parseLlmRecord(stored);
  return mine !== null && mine.id === record.id;
}

/**
 * Read the value of a cache entry, when it is still fresh and still right.
 *
 * The envelope decides, not the platform: an entry older than its lifetime is
 * a miss even when the platform has not expired the key yet. The caller's
 * check decides whether the value is the shape it expects.
 */
function readEnvelope<T>(stored: unknown, parse: CacheParser<T>, now: number): CacheRead<T> {
  if (typeof stored !== 'object' || stored === null) {
    return { kind: 'miss' };
  }
  const envelope = stored as { value?: unknown; writtenAt?: unknown };
  if (typeof envelope.writtenAt !== 'number' || !('value' in envelope)) {
    return { kind: 'miss' };
  }
  if (now - envelope.writtenAt >= CACHE_TTL_MS) {
    return { kind: 'miss' };
  }
  let parsed: ReturnType<CacheParser<T>>;
  try {
    parsed = parse(envelope.value);
  } catch (error) {
    return { kind: 'invalid', reason: messageOf(error) };
  }
  if (!parsed.ok) {
    return { kind: 'invalid', reason: parsed.reason };
  }
  return { kind: 'hit', value: parsed.value };
}

/**
 * Write a value that may expire.
 *
 * The lifetime is asked for twice: the platform is asked to expire the key,
 * and the envelope carries the moment the value was written, so the value is
 * treated as a miss once it is too old whatever the platform does. A platform
 * that refuses the expiry option still gets the value, and the caller is
 * told that the key will not expire on its own.
 */
async function setWithExpiry<T>(key: string, value: T): Promise<CacheWrite> {
  const days = Math.max(1, Math.ceil(CACHE_TTL_MS / MS_PER_DAY));
  try {
    await kvs.set(key, value, { ttl: { value: days, unit: 'DAYS' } });
    return { expiryScheduled: true };
  } catch (error) {
    try {
      await kvs.set(key, value);
    } catch (retryError) {
      throw new KvsStoreError(
        `the store refused the value (${messageOf(error)}); the write without the ` +
          `expiry option failed as well (${messageOf(retryError)})`,
      );
    }
    return { expiryScheduled: false };
  }
}

/**
 * Write a value that expires on its own, when the platform honours that.
 *
 * A platform that refuses the option still gets the value; the caller is
 * told that the key will not expire on its own.
 */
async function setWithTtl<T>(key: string, value: T, days: number): Promise<boolean> {
  try {
    await kvs.set(key, value, { ttl: { value: Math.max(1, days), unit: 'DAYS' } });
    return true;
  } catch (error) {
    try {
      await kvs.set(key, value);
    } catch (retryError) {
      throw new KvsStoreError(
        `the store refused the value (${messageOf(error)}); the write without the ` +
          `expiry option failed as well (${messageOf(retryError)})`,
      );
    }
    return false;
  }
}

/** The stored shape of an open pull request's entry, when it is the right shape. */
function parseOpenPrEntry(stored: unknown): OpenPrEntry | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as { repoUuid?: unknown; prId?: unknown; updatedAt?: unknown };
  if (typeof candidate.repoUuid !== 'string' || candidate.repoUuid.length === 0) {
    return null;
  }
  if (typeof candidate.prId !== 'number' || !Number.isSafeInteger(candidate.prId)) {
    return null;
  }
  if (typeof candidate.updatedAt !== 'string') {
    return null;
  }
  return {
    repoUuid: candidate.repoUuid,
    prId: candidate.prId,
    updatedAt: candidate.updatedAt,
  };
}

/**
 * List the keys that start with a prefix.
 *
 * The query API is not available on every install, so when it fails the keys
 * this module writes are listed instead — and the result says that it did,
 * so a caller knows that the listing is not the whole truth.
 */
async function listKeys(
  prefix: string,
  fallback: readonly string[] | null,
): Promise<{ keys: string[]; complete: boolean }> {
  try {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const builder = kvs
        .query()
        .where('key', WhereConditions.beginsWith(prefix))
        .limit(LIST_PAGE_SIZE);
      if (cursor !== undefined) {
        builder.cursor(cursor);
      }
      const page = await builder.getMany<unknown>();
      for (const item of page.results) {
        keys.push(item.key);
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return { keys, complete: true };
  } catch {
    if (fallback === null) {
      return { keys: [], complete: false };
    }
    const candidates = fallback.filter((key) => key.startsWith(prefix));
    const stored = await Promise.all(
      candidates.map(async (key) => ({ key, value: await kvs.get<unknown>(key) })),
    );
    return {
      keys: stored.filter((item) => item.value !== undefined).map((item) => item.key),
      complete: false,
    };
  }
}

/** Whether a payload is a pull request event. */
function isPullRequestEvent(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) {
    return false;
  }
  const candidate = payload as { eventType?: unknown; pullrequest?: unknown; repository?: unknown };
  if (typeof candidate.eventType !== 'string') {
    return false;
  }
  if (!candidate.eventType.startsWith('avi:bitbucket:')) {
    return false;
  }
  const pullRequest = candidate.pullrequest;
  if (typeof pullRequest !== 'object' || pullRequest === null) {
    return false;
  }
  const id = (pullRequest as { id?: unknown }).id;
  if (typeof id !== 'number' && typeof id !== 'string') {
    return false;
  }
  const repository = candidate.repository;
  if (typeof repository !== 'object' || repository === null) {
    return false;
  }
  return typeof (repository as { uuid?: unknown }).uuid === 'string';
}

/** The field of an action request that names the action, when there is one. */
function actionMarkerOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) {
    return null;
  }
  const payload = (request as { payload?: unknown }).payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const fields = payload as Record<string, unknown>;
  for (const field of ['actionId', 'actionToken', 'actionVerb']) {
    const value = fields[field];
    if (typeof value === 'string' && value.length > 0) {
      return field;
    }
  }
  return null;
}

/** A token that tells this writer apart from another one. */
function newToken(): string {
  return globalThis.crypto.randomUUID();
}

/** A moment that can be turned into a timestamp. */
function requireMoment(now: number): number {
  if (!Number.isFinite(now)) {
    throw new KvsStoreError(`the moment ${now} is not a moment`);
  }
  return now;
}

/** The message of a failure, for a result that carries a reason. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Refuse a write that has no scope at all. */
function requireWriteScope(scope: unknown): void {
  if (typeof scope !== 'object' || scope === null || !issuedScopes.has(scope)) {
    throw new KvsStoreError('a KVS write needs a scope; a render path may only read');
  }
}

/** Refuse a write that does not come from an event handler. */
function requireEventScope(scope: unknown): void {
  requireWriteScope(scope);
  if ((scope as WriteScope).kind !== 'event') {
    throw new KvsStoreError('this write belongs to an event handler, not to a person asking');
  }
}
