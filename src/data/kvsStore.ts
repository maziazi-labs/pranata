/**
 * The `@forge/kvs` boundary of Pranata.
 *
 * Seven rules shape this module.
 *
 * - **Render reads, events write.** A KVS write costs 20× what a read costs,
 *   so a write happens only when something changed, and only from a surface
 *   that has a reason to write: an event handler, or the person who pressed
 *   a button. A panel that renders has neither, so it cannot get a scope and
 *   cannot write.
 * - **Keys are bounded and unwrapped.** Forge storage rejects the `{...}`
 *   form of a Bitbucket UUID, so every key is built from an unwrapped
 *   repository UUID, and every stored value is bounded in count *and* in
 *   bytes, because a count alone does not stop one long line from filling
 *   the store.
 * - **Nothing is appended.** A pull request's state is replaced whole, so a
 *   burst of pushes leaves one value, not a log.
 * - **A store that cannot answer says so.** A read that fails is not a read
 *   that found nothing: the state of a pull request comes back as a result
 *   that names what happened, because a merge gate that cannot read the
 *   state must not look like a merge gate that found nothing to block.
 * - **A value that comes back is checked.** A cached verdict is handed to the
 *   caller only after the caller's own parser has accepted it, because a
 *   stored value is data and data is checked before it is believed.
 * - **The model runs behind a claim, not behind a timestamp.** The claim is
 *   taken with the platform's "fail if the key is there" policy, so two
 *   handlers that claim in the same instant cannot both win, and the claim
 *   is released when the run ends — well or badly.
 * - **The key format is written down once.** The pull request keys are
 *   written down here; the audit and guide keys are written down in the
 *   deterministic core, which is where the hashes they are built from live.
 *
 * This module is the only place in the Pranata app's `src/` that talks to
 * `@forge/kvs`.
 */

import { kvs, WhereConditions } from '@forge/kvs';

import { auditKey, cutOffKey, guideKey } from '../core/diffHash';
import { isPanelPressAction } from '../core/panelContext';
import { PULL_REQUEST_STATUSES, type PullRequestStatus } from '../core/types';
import { unwrapUuid } from '../core/uuid';

/** The prefix every key of one pull request shares. */
export const PR_KEY_PREFIX = 'pr:';

/** The prefix every key of the open-pull-request index shares. */
export const OPEN_PR_KEY_PREFIX = 'openpr:';

/** How long a cached model verdict may be reused: seven days. */
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a cut-off marker is trusted: one hour.
 *
 * The marker says that the answer to one question was cut off. It is not an
 * answer, so it does not live under the key of the answer and it does not
 * live for the seven days a verdict lives: an hour is long enough to stop
 * the same push from paying for the same cut-off answer again, and short
 * enough that one unlucky answer does not lock a pull request out for a week.
 *
 * The platform's own expiry is a day at the shortest, so the hour is kept in
 * the envelope and the envelope decides — the key may outlive the marker,
 * but the marker is not read after the hour.
 */
export const CUT_OFF_MARKER_TTL_MS = 60 * 60 * 1000;

/** How long a burst of pushes waits before the model may run again. */
export const DEFAULT_LLM_COOLDOWN_MS = 60_000;

/**
 * How long a claim is held at the very least.
 *
 * The claim is about the run that is happening now, so it is held even when
 * the caller asked for no cooldown: two handlers that claim in the same
 * instant must not both run the model.
 */
export const MIN_CLAIM_HOLD_MS = 30_000;

/** The most findings one pull request's state may hold. */
export const MAX_STATE_FAILURES = 5;

/** The most lines one finding's message may hold. */
export const MAX_FAILURE_LINES = 2;

/** The most bytes one finding's message may hold. */
export const MAX_FAILURE_BYTES = 1024;

/** The most bytes one changed path may hold. */
export const MAX_PATH_BYTES = 512;

/** The most bytes the assignee hint may hold. */
export const MAX_ASSIGNEE_BYTES = 128;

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

/** What a read of a pull request's changed paths found. */
export type PrFilesRead =
  /** The list is there and could be read. */
  | { kind: 'found'; files: string[] }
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
  /** The values that were shortened to fit the store. */
  truncatedValues: number;
}

/** What a write of a pull request's file list did. */
export interface FilesWrite {
  /** Whether the list was written. */
  written: boolean;
  /** The changed paths that did not fit the cap and were dropped. */
  droppedPaths: number;
  /** The entries that were not paths at all and were refused. */
  rejectedPaths: number;
  /** The paths that were shortened to fit the store. */
  truncatedPaths: number;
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
   * shape this module does not write, or one of them could not be read at
   * all. A caller that treats an incomplete index as "no pull requests are
   * open" would stop watching every pull request, so the flag is there to be
   * read.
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

/** What the store remembers about the last model run of a pull request. */
export interface LlmRun {
  /** A token that tells this run apart from another one. */
  id: string;
  /** When the run was claimed, in epoch milliseconds. */
  at: number;
  /** The diff the run answered for, when the caller said which one. */
  diffHash: string | null;
  /** The context the run answered for, when the caller said which one. */
  contextDigest: string | null;
}

/** What a read of the last-run record found. */
export type LlmRunRead =
  /** The record is there and could be read. */
  | { kind: 'found'; run: LlmRun }
  /** Nothing is stored for this pull request. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/** The decision about a model run. */
export interface LlmClaim {
  /** Whether the model may run now. */
  allowed: boolean;
  /**
   * What made the decision.
   *
   * `unavailable` is said of a store that could not be reached **and** of a
   * record of the last run that could not be read: in both cases this app
   * does not know what it remembers, and it will not spend a credit as if it
   * did.
   */
  reason: 'claimed' | 'bypassed' | 'held' | 'already-audited' | 'unavailable';
  /**
   * The token of the claim this run took, or `null` when it took none.
   *
   * The token tells this run's claim apart from another one, and it is what
   * the run hands back when it releases the claim: a run that released a
   * claim it does not hold would let a second run start while the first one
   * is still asking the model.
   */
  claimId: string | null;
  /** When the model last ran, in epoch milliseconds, or `null` if never. */
  lastRunAt: number | null;
  /** The diff the last run answered for, or `null` when it is not known. */
  lastRunDiffHash: string | null;
  /** The context the last run answered for, or `null` when it is not known. */
  lastRunContextDigest: string | null;
  /** How long to wait before the model may run, in milliseconds. */
  retryAfterMs: number;
  /**
   * What the store could tell about the last run.
   *
   * `unreadable` means there is a record under the key that this module
   * cannot read: the cooldown it holds could not be honoured, so the caller
   * is told rather than left to assume the model never ran.
   */
  lastRunState: 'none' | 'readable' | 'unreadable';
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
   * cooldown and the "already audited" answer, because the person asking is
   * waiting for a fresh answer, and it takes the claim even when somebody
   * else holds it.
   */
  bypass?: boolean;
  /**
   * The hash of the filtered diff the run would answer for.
   *
   * With it, the claim can tell "the same diff and the same context were
   * already answered" from "a new diff needs an answer", which a timestamp
   * alone cannot. It is the hash of the *filtered* diff and never the commit
   * SHA: a push that only touches a lockfile has the same filtered diff, and
   * the cache answers it for free.
   */
  diffHash?: string;
  /**
   * The digest of the context the run would answer for.
   *
   * The audit cache is keyed by the diff *and* the context, so the claim
   * needs both to know whether the question was already answered.
   */
  contextDigest?: string;
  /**
   * The check the cached answer is read with.
   *
   * The store does not know what an answer looks like, so the caller brings
   * the check — the same one the real read of the cache uses. Without it the
   * claim can only see the envelope of a cached answer, and an envelope
   * around a value nobody can read is not an answer: a claim that said
   * "already audited" because of it would let the run ask the model for an
   * answer it cannot read, **without a claim to hold**, and two runs could
   * pay for the same answer at once.
   */
  parseCachedAnswer?: CacheParser<unknown>;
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

/**
 * Proof that a write comes from a person who pressed a button in the panel.
 *
 * A panel that renders is not a person asking: it is the app showing
 * something. A button in the panel **is** a person asking, and it is asked
 * for in the app's own words — the request names the action that was
 * pressed. The platform's own action markers keep their meaning, because
 * they say that the platform ran an action and not that the app's own page
 * asked for something.
 *
 * The platform cannot tell a render from a press: both are the same kind of
 * request to a resolver. What tells them apart is the **path** — the panel
 * reads through one definition and writes through another, and only the
 * write path ever asks for a scope.
 */
export interface PressScope {
  readonly kind: 'press';
}

/** A scope that lets a write happen. */
export type WriteScope = EventScope | ActionScope | PressScope;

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
      'This screen can only read — the check runs from the pull request event.',
      'not-a-pull-request-event',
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
 * is refused. The refusal says what a panel may do, not which field was
 * looked for: the field names are for the log, not for the screen.
 *
 * The app writes the payload of its own panel, so it can keep these names
 * out of it: a panel that carried one of them would be taken for a person
 * asking. A button in the app's own panel asks in its own words instead —
 * see {@link pressScope}.
 */
export function actionScope(request: unknown): ActionScope {
  const marker = actionMarkerOf(request);
  if (marker === null) {
    throw new KvsStoreError(
      'This screen can only read — only a person asking may write.',
      'not-an-action-request',
    );
  }
  const scope: ActionScope = { kind: 'action' };
  issuedScopes.add(scope);
  return scope;
}

/**
 * Take a press scope for the request of a button somebody pressed.
 *
 * The request has to name the action that was pressed, and the action has to
 * be **one of the panel's own**: a request that names none is refused, a
 * request that names an action the app does not know is refused as well, and
 * a panel that renders never asks for a scope at all.
 *
 * @param request the request the platform delivered
 * @returns the scope, when the request names a pressed action
 */
export function pressScope(request: unknown): PressScope {
  const marker = pressMarkerOf(request);
  if (marker === null || !isPanelPressAction(marker)) {
    throw new KvsStoreError(
      'This screen can only read — only a person asking may write.',
      'not-a-pressed-action',
    );
  }
  const scope: PressScope = { kind: 'press' };
  issuedScopes.add(scope);
  return scope;
}

/**
 * The field of a request that names the action a person pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 */
const PRESS_MARKER_FIELD = 'panelAction';

/** The name of the action that was pressed, when the request names one. */
function pressMarkerOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) {
    return null;
  }
  const payload = (request as { payload?: unknown }).payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>)[PRESS_MARKER_FIELD];
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }
  return value;
}

/** What went wrong, in a shape a caller can branch on. */
export type KvsStoreErrorCode =
  /** A write without a scope at all: a render path may only read. */
  | 'no-scope'
  /** The payload was not a pull request event. */
  | 'not-a-pull-request-event'
  /** The request did not name an action that was pressed. */
  | 'not-an-action-request'
  /** The request did not name a button that was pressed in the panel. */
  | 'not-a-pressed-action'
  /** The write belongs to an event handler, not to a person asking. */
  | 'not-an-event-scope'
  /** The number is not a pull request number. */
  | 'bad-pull-request-number'
  /** The state that was handed over is not the shape this module stores. */
  | 'bad-state'
  /** The file list that was handed over is not the shape this module stores. */
  | 'bad-files'
  /** The store refused the value, twice. */
  | 'store-refused';

/** A failure of this module that the caller has to handle or report. */
export class KvsStoreError extends Error {
  /** What went wrong, in a shape a caller can branch on. */
  readonly code: KvsStoreErrorCode;

  constructor(message: string, code: KvsStoreErrorCode) {
    super(message);
    this.name = 'KvsStoreError';
    this.code = code;
  }
}

/** The number of a pull request, from a number or from a numeric string. */
export function normalizePrId(prId: number | string): number {
  if (typeof prId === 'number') {
    if (!Number.isSafeInteger(prId) || prId <= 0) {
      throw new KvsStoreError(
        `the pull request number ${prId} is not a pull request number`,
        'bad-pull-request-number',
      );
    }
    return prId;
  }
  const text = prId.trim();
  if (!/^[0-9]+$/.test(text)) {
    throw new KvsStoreError(
      `the pull request number "${prId}" is not a pull request number`,
      'bad-pull-request-number',
    );
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new KvsStoreError(
      `the pull request number "${prId}" is not a pull request number`,
      'bad-pull-request-number',
    );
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

/**
 * The key that holds the claim on the next model run.
 *
 * The claim is its own key because it has to be taken atomically: the
 * platform's "fail if the key is there" policy only means something when
 * the key is not there yet. The last-run record cannot do that job, because
 * it is there from the run before.
 */
export function prClaimKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}claim`;
}

/**
 * The key that arbitrates the takeover of a cold claim.
 *
 * A cold claim is taken over by **overwriting** it, and an overwrite cannot
 * be atomic: two presses that read the same cold claim in the same instant
 * could both take it over, and both would spend a credit for one answer. The
 * takeover therefore has a key of its own, taken with the platform's "fail
 * if the key is there" policy, and only one press may hold it.
 *
 * The key carries the id of the claim that has gone cold, so the takeover of
 * the next cold claim is a key of its own and a claim that was taken over
 * once cannot be taken over twice.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param coldClaimId the id of the claim that has gone cold
 * @returns the key of the takeover
 */
export function prTakeoverKey(
  repoUuid: string,
  prId: number | string,
  coldClaimId: string,
): string {
  return `${prKeyPrefix(repoUuid, prId)}takeover:${coldClaimId}`;
}

/** The key that holds the entry of one pull request in the open index. */
export function openPrKey(repoUuid: string, prId: number | string): string {
  return `${OPEN_PR_KEY_PREFIX}${unwrapUuid(repoUuid)}:${normalizePrId(prId)}`;
}

/**
 * The key that holds a cached model verdict for a diff and a context.
 *
 * The format is written down once, in the deterministic core, next to the
 * hashes it is built from.
 */
export function auditCacheKey(diffHash: string, contextDigest: string): string {
  return auditKey(diffHash, contextDigest);
}

/**
 * The key that holds a cached reading guide for a diff.
 *
 * The format is written down once, in the deterministic core.
 */
export function guideCacheKey(diffHash: string): string {
  return guideKey(diffHash);
}

/**
 * The key that holds the cut-off marker of a diff and a context.
 *
 * The marker is not an answer, so it does not live under the key of the
 * answer: a key that holds a marker reads as a key that holds an answer, and
 * the pull request would then look audited for as long as the marker lives.
 *
 * The format is written down once, in the deterministic core.
 */
export function cutOffMarkerKey(diffHash: string, contextDigest: string): string {
  return cutOffKey(diffHash, contextDigest);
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
 * The result says what happened, for the same reason the state does: a list
 * that could not be read must not look like a pull request without changed
 * files, which is a different thing — one is a fact, the other is a gap.
 */
export async function readPrFiles(
  repoUuid: string,
  prId: number | string,
): Promise<PrFilesRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prFilesKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  const files = parseStringList(stored);
  if (files === null) {
    return {
      kind: 'unreadable',
      reason: 'the stored file list is not the shape this module writes',
    };
  }
  return { kind: 'found', files };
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
  requireState(state);
  const bounded = boundState(state);
  const current = await readPrState(repoUuid, prId);
  if (current.kind === 'found' && sameDecision(current.state, bounded.state)) {
    return { written: false, droppedFindings: 0, droppedLines: 0, truncatedValues: 0 };
  }
  await setValue(prStateKey(repoUuid, prId), bounded.state);
  return {
    written: true,
    droppedFindings: bounded.droppedFindings,
    droppedLines: bounded.droppedLines,
    truncatedValues: bounded.truncatedValues,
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
  const paths = files.filter((file): file is string => typeof file === 'string');
  const rejectedPaths = files.length - paths.length;
  const kept = paths.slice(0, MAX_PR_FILES);
  const droppedPaths = paths.length - kept.length;
  let truncatedPaths = 0;
  const bounded: string[] = [];
  for (const path of kept) {
    const cut = truncateBytes(path, MAX_PATH_BYTES);
    if (cut.truncated) {
      truncatedPaths += 1;
    }
    bounded.push(cut.text);
  }
  const current = await readPrFiles(repoUuid, prId);
  if (current.kind === 'found' && sameStrings(current.files, bounded)) {
    return { written: false, droppedPaths: 0, rejectedPaths: 0, truncatedPaths: 0 };
  }
  await setValue(prFilesKey(repoUuid, prId), bounded);
  return { written: true, droppedPaths, rejectedPaths, truncatedPaths };
}

/**
 * Read what the store remembers about the last model run of a pull request.
 *
 * The result says what happened: a record that cannot be read is not the
 * same as no record, because the first hides a cooldown and the second does
 * not.
 */
export async function readLastLlmRun(
  repoUuid: string,
  prId: number | string,
): Promise<LlmRunRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prLastLlmRunAtKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  const run = parseLlmRun(stored);
  if (run === null) {
    return {
      kind: 'unreadable',
      reason: 'the stored last-run record is not the shape this module writes',
    };
  }
  return { kind: 'found', run };
}

/**
 * Take the right to run the model for a pull request.
 *
 * A burst of pushes must not turn into a burst of model calls, so the run is
 * *claimed*: the claim is written before the model runs, and a second claim
 * while the first one is warm is refused.
 *
 * The claim is a key of its own, taken with the platform's "fail if the key
 * is there" policy, so two handlers that claim in the same instant cannot
 * both win: one of them is told that the model is already running. A run
 * that ends — well or badly — releases the claim with
 * {@link completeLlmRun}, so a failed run does not lock the pull request
 * out of the model.
 *
 * The claim also knows what the run would answer for. When the last run
 * answered for the same diff and the same context, *and* that answer is
 * still in the cache, the claim is refused with `already-audited`: running
 * again would pay for an answer that is already there. When the answer is
 * not in the cache — the run failed, or the app stopped before it wrote one
 * — the claim is not refused on that ground, so a failed run can be retried.
 *
 * The identity of a run is the hash of the *filtered* diff and the digest
 * of the context, because that is what the audit cache is keyed by. It is
 * never the commit SHA: a push that only touches a lockfile has the same
 * filtered diff, and the cache answers it for free.
 *
 * A claim that has gone cold — older than the cooldown — is taken over, and
 * the takeover of it is **arbitrated** by a key of its own: two handlers
 * that take over the same cold claim in the same instant do not both hold
 * it — one of them takes it over, and the other is told that the run is
 * held.
 *
 * A write that fails **after** the claim was taken releases the claim
 * again: the run that took it never learns that it holds one, so it can
 * never release it, and a claim that is never released holds the pull
 * request out of the model until it goes cold. The failure is passed on to
 * the caller, which reports it as what it is — a store that could not be
 * written to.
 */
export async function claimLlmRun(
  scope: WriteScope,
  options: LlmClaimOptions,
): Promise<LlmClaim> {
  requireWriteScope(scope);
  const now = options.now ?? Date.now();
  const cooldown = options.cooldownMs ?? DEFAULT_LLM_COOLDOWN_MS;
  const bypass = options.bypass === true;
  const identity = {
    diffHash: options.diffHash ?? null,
    contextDigest: options.contextDigest ?? null,
  };

  const last = await readLastLlmRun(options.repoUuid, options.prId);
  if (last.kind === 'unavailable') {
    return {
      allowed: false,
      reason: 'unavailable',
      claimId: null,
      lastRunAt: null,
      lastRunDiffHash: null,
      lastRunContextDigest: null,
      retryAfterMs: cooldown,
      lastRunState: 'none',
    };
  }
  const record = last.kind === 'found' ? last.run : null;
  const lastRunState: LlmClaim['lastRunState'] =
    last.kind === 'found' ? 'readable' : last.kind === 'unreadable' ? 'unreadable' : 'none';
  const about = {
    claimId: null,
    lastRunAt: record?.at ?? null,
    lastRunDiffHash: record?.diffHash ?? null,
    lastRunContextDigest: record?.contextDigest ?? null,
    lastRunState,
  };

  if (!bypass && last.kind === 'unreadable') {
    // The record of the last run is there and cannot be read: this app does
    // not know when the model last ran, and it will not spend a credit as if
    // it knew. The record is replaced by one that can be read, so that the
    // next run is judged by the clock and not by a record nobody can read.
    await setValue(prLastLlmRunAtKey(options.repoUuid, options.prId), {
      id: newToken(),
      at: now,
      diffHash: null,
      contextDigest: null,
    });
    return {
      allowed: false,
      reason: 'unavailable',
      retryAfterMs: cooldown,
      ...about,
    };
  }

  if (!bypass) {
    // The same question, and the answer is still in the cache.
    if (
      record !== null &&
      identity.diffHash !== null &&
      identity.contextDigest !== null &&
      record.diffHash === identity.diffHash &&
      record.contextDigest === identity.contextDigest &&
      (await hasCachedAnswer(
        identity.diffHash,
        identity.contextDigest,
        now,
        options.parseCachedAnswer,
      ))
    ) {
      return { allowed: false, reason: 'already-audited', retryAfterMs: 0, ...about };
    }
    // A clock that moved back: the cooldown has not run out yet.
    if (record !== null && now < record.at) {
      return {
        allowed: false,
        reason: 'held',
        retryAfterMs: cooldown + (record.at - now),
        ...about,
      };
    }
    // The cooldown of the run before.
    if (record !== null && cooldown > 0 && now - record.at < cooldown) {
      return {
        allowed: false,
        reason: 'held',
        retryAfterMs: cooldown - (now - record.at),
        ...about,
      };
    }
  }

  const claim: LlmRun = { id: newToken(), at: now, ...identity };
  const claimKey = prClaimKey(options.repoUuid, options.prId);
  const takeoverKeyFor = (coldClaimId: string): string =>
    prTakeoverKey(options.repoUuid, options.prId, coldClaimId);
  const taken = bypass
    ? await forceClaim(claimKey, claim, now, Math.max(cooldown, MIN_CLAIM_HOLD_MS), takeoverKeyFor)
    : await tryClaim(claimKey, claim, now, cooldown, takeoverKeyFor);
  if (taken.outcome === 'unavailable') {
    return { allowed: false, reason: 'unavailable', retryAfterMs: cooldown, ...about };
  }
  if (taken.outcome === 'other') {
    return {
      allowed: false,
      reason: 'held',
      retryAfterMs: taken.retryAfterMs,
      claimId: null,
      lastRunAt: taken.other.at,
      lastRunDiffHash: taken.other.diffHash,
      lastRunContextDigest: taken.other.contextDigest,
      lastRunState,
    };
  }

  try {
    await setValue(prLastLlmRunAtKey(options.repoUuid, options.prId), claim);
  } catch (error) {
    // The claim was taken and the record of it could not be written. The
    // claim is released here, because the run that took it will never learn
    // that it holds one: a claim that is not released keeps the pull request
    // locked out of the model until it goes cold.
    await completeLlmRun(scope, options.repoUuid, options.prId, claim.id);
    throw error;
  }
  return {
    allowed: true,
    reason: bypass ? 'bypassed' : 'claimed',
    claimId: claim.id,
    lastRunAt: now,
    lastRunDiffHash: identity.diffHash,
    lastRunContextDigest: identity.contextDigest,
    retryAfterMs: 0,
    lastRunState,
  };
}

/**
 * Release the claim on the next model run of a pull request.
 *
 * A run that has ended — with an answer, or without one — releases the
 * claim, so the next run is not held back by a claim nobody is using. A
 * claim that is never released is taken over once it has gone cold, so the
 * worst case is one wait, not a lock.
 *
 * The claim is released only when it is the one this run took. A claim that
 * belongs to another run — a run that took it over, or one that started
 * after this one — is left alone: releasing it would let a third run start
 * while the run that holds it is still asking the model.
 *
 * @param scope the scope the write happens under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param claimId the token of the claim this run took
 * @returns whether a claim was released
 */
export async function completeLlmRun(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  claimId: string,
): Promise<boolean> {
  requireWriteScope(scope);
  const key = prClaimKey(repoUuid, prId);
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(key);
  } catch {
    return false;
  }
  if (stored === undefined || stored === null) {
    return false;
  }
  // The claim that is stored is not this run's claim: it belongs to another
  // run, and this run does not release it.
  const held = parseLlmRun(stored);
  if (held === null || held.id !== claimId) {
    return false;
  }
  try {
    await kvs.delete(key);
  } catch {
    return false;
  }
  return true;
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
 * hit, so a stale shape can never pass for an answer. A value that lost its
 * envelope is `invalid` too: it is there, and it cannot be believed.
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

/**
 * What a read of the cut-off marker found.
 */
export type CutOffMarkerRead =
  /** The marker is there and still fresh. */
  | { kind: 'fresh' }
  /** There is a marker, but it is older than the hour it is trusted for. */
  | { kind: 'stale' }
  /** There is no marker. */
  | { kind: 'absent' }
  /** The store could not be reached, or what it holds is not a marker. */
  | { kind: 'unreadable' };

/**
 * Read the marker that says the answer to this diff was cut off.
 *
 * The marker is worth an hour and no more: it stops the same push from
 * paying for the same cut-off answer again, and it is forgotten after that
 * so that one unlucky answer does not lock a pull request out. A store that
 * cannot be reached is `unreadable` and not `absent` — a marker that cannot
 * be read is not a marker that is not there.
 *
 * @param diffHash the hash of the filtered diff
 * @param contextDigest the digest of the sliced context
 * @param now the moment the age of the marker is judged by
 * @returns what the marker says
 */
export async function readCutOffMarker(
  diffHash: string,
  contextDigest: string,
  now: number = Date.now(),
): Promise<CutOffMarkerRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(cutOffMarkerKey(diffHash, contextDigest));
  } catch {
    return { kind: 'unreadable' };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'absent' };
  }
  if (typeof stored !== 'object') {
    return { kind: 'unreadable' };
  }
  const envelope = stored as { writtenAt?: unknown };
  if (typeof envelope.writtenAt !== 'number') {
    return { kind: 'unreadable' };
  }
  if (now - envelope.writtenAt >= CUT_OFF_MARKER_TTL_MS) {
    return { kind: 'stale' };
  }
  return { kind: 'fresh' };
}

/**
 * Store the marker that says the answer to this diff was cut off.
 *
 * The marker is written under its own key and lives for an hour, so it never
 * makes a pull request look audited and never outlives the push it belongs
 * to.
 *
 * @param scope the scope the write is made under
 * @param diffHash the hash of the filtered diff
 * @param contextDigest the digest of the sliced context
 * @param now the moment the marker is written at
 * @returns what the write did
 */
export async function writeCutOffMarker(
  scope: WriteScope,
  diffHash: string,
  contextDigest: string,
  now: number = Date.now(),
): Promise<CacheWrite> {
  requireWriteScope(scope);
  return setWithExpiry(cutOffMarkerKey(diffHash, contextDigest), { value: { cutOff: true }, writtenAt: now });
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
 *
 * An entry that cannot be read — because the store could not answer, or
 * because the value is not the shape this module writes — makes the index
 * incomplete, because a caller that trusts an incomplete index would stop
 * watching pull requests. An entry that has gone away between the listing
 * and the read is not an error: the pull request was closed while the index
 * was being read.
 */
export async function readOpenPrIndex(): Promise<OpenPrIndex> {
  const listing = await listKeys(OPEN_PR_KEY_PREFIX, null);
  if (!listing.complete) {
    return { entries: [], complete: false };
  }
  const stored = await Promise.all(
    listing.keys.map(async (key) => {
      try {
        return { key, value: await kvs.get<unknown>(key), error: null as string | null };
      } catch (error) {
        return { key, value: undefined, error: messageOf(error) };
      }
    }),
  );
  const entries: OpenPrEntry[] = [];
  let complete = true;
  for (const item of stored) {
    if (item.error !== null) {
      complete = false;
      continue;
    }
    if (item.value === undefined || item.value === null) {
      continue;
    }
    const entry = parseOpenPrEntry(item.value, item.key);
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
 *
 * Returns whether the platform will expire the entry on its own.
 */
export async function upsertOpenPr(
  scope: EventScope,
  repoUuid: string,
  prId: number | string,
  now: number = Date.now(),
): Promise<boolean> {
  requireEventScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(now);
  const bare = unwrapUuid(repoUuid);
  return setWithTtl(
    openPrKey(repoUuid, id),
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
 * Every key under the pull request's prefix goes — including a key this
 * module did not write, because a pull request that was merged must leave
 * nothing behind that the merge check could still read. The pull request is
 * also dropped from the open index, so the stale-PR watchdog stops watching
 * it.
 *
 * When the install has no query API, only the keys this module writes are
 * looked at, and the result says so: a key another part of the app wrote
 * under the same prefix may have survived without being seen.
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
    prClaimKey(repoUuid, id),
  ];
  const deleted = new Set<string>();
  const failed = new Set<string>();
  let attempts = 0;
  let passes = 0;
  const listOnce = async (): Promise<{ keys: string[]; complete: boolean }> => {
    attempts += 1;
    return listKeys(prefix, known);
  };

  while (passes < MAX_CLEANUP_ATTEMPTS) {
    const listing = await listOnce();
    passes += 1;
    if (listing.keys.length === 0) {
      break;
    }
    await Promise.all(
      listing.keys.map(async (key) => {
        try {
          await kvs.delete(key);
          deleted.add(key);
        } catch {
          failed.add(key);
        }
      }),
    );
  }

  const lastListing = await listOnce();

  const membership = openPrKey(repoUuid, id);
  try {
    const stored = await kvs.get<unknown>(membership);
    if (stored !== undefined && stored !== null) {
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

  const survivors = new Set(lastListing.keys);
  for (const key of failed) {
    survivors.add(key);
  }

  return {
    deletedKeys: [...deleted],
    failedKeys: [...failed],
    survivors: [...survivors],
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
  if (typeof candidate.commitSha !== 'string' || candidate.commitSha.length === 0) {
    return null;
  }
  if (typeof candidate.decidedAt !== 'string' || candidate.decidedAt.length === 0) {
    return null;
  }
  if (!Array.isArray(candidate.failures)) {
    return null;
  }
  const failures: string[] = [];
  for (const failure of candidate.failures) {
    if (typeof failure !== 'string') {
      return null;
    }
    failures.push(failure);
  }
  if (candidate.assigneeHint !== undefined && typeof candidate.assigneeHint !== 'string') {
    return null;
  }
  return {
    status: candidate.status,
    commitSha: candidate.commitSha,
    decidedAt: candidate.decidedAt,
    failures,
    ...(typeof candidate.assigneeHint === 'string'
      ? { assigneeHint: candidate.assigneeHint }
      : {}),
  };
}

/** Whether a stored status is one this app knows. */
function isPullRequestStatus(value: unknown): value is PullRequestStatus {
  return (
    typeof value === 'string' &&
    (PULL_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * The strings of a stored list, when it is a list of strings.
 *
 * `null` means the value is not the shape this module writes: a value that
 * cannot be read is not the same as an empty list.
 */
function parseStringList(stored: unknown): string[] | null {
  if (!Array.isArray(stored)) {
    return null;
  }
  const values: string[] = [];
  for (const item of stored) {
    if (typeof item !== 'string') {
      return null;
    }
    values.push(item);
  }
  return values;
}

/** A state that is bounded, with a count of what did not fit. */
interface BoundedState {
  state: PrState;
  droppedFindings: number;
  droppedLines: number;
  truncatedValues: number;
}

/** Bound a state so that one pull request cannot fill the store. */
function boundState(state: PrState): BoundedState {
  const kept = state.failures.slice(0, MAX_STATE_FAILURES);
  let droppedLines = 0;
  let truncatedValues = 0;
  const failures: string[] = [];
  for (const message of kept) {
    const lines = message.split('\n');
    droppedLines += Math.max(0, lines.length - MAX_FAILURE_LINES);
    const shortened =
      lines.length <= MAX_FAILURE_LINES ? message : `${lines.slice(0, MAX_FAILURE_LINES).join('\n')} …`;
    const cut = truncateBytes(shortened, MAX_FAILURE_BYTES);
    if (cut.truncated) {
      truncatedValues += 1;
    }
    failures.push(cut.text);
  }
  let assigneeHint: string | undefined;
  if (state.assigneeHint !== undefined) {
    const cut = truncateBytes(state.assigneeHint, MAX_ASSIGNEE_BYTES);
    if (cut.truncated) {
      truncatedValues += 1;
    }
    assigneeHint = cut.text;
  }
  const bounded: PrState = {
    status: state.status,
    commitSha: state.commitSha,
    decidedAt: state.decidedAt,
    failures,
    ...(assigneeHint !== undefined ? { assigneeHint } : {}),
  };
  return {
    state: bounded,
    droppedFindings: Math.max(0, state.failures.length - kept.length),
    droppedLines,
    truncatedValues,
  };
}

/**
 * Cut a text down to a number of bytes.
 *
 * The cut is made on a character boundary, so the text stays readable
 * instead of ending in half a character.
 */
function truncateBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) {
    return { text, truncated: false };
  }
  let end = maxBytes;
  // A byte that is a continuation byte belongs to a character that started
  // earlier: the cut goes before that character, so the text stays whole.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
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

/**
 * The stored shape of the last-run record, when it is the right shape.
 *
 * A record written before the claim had an id is still a record: the moment
 * it was written at is what holds the cooldown, and a record that cannot be
 * read would let the model run again while the run before it is still inside
 * its cooldown. The id of such a record is made up, so that it can be read
 * like any other — it is never compared with the id of a claim this run
 * took, because a claim this run took always has an id of its own.
 */
function parseLlmRun(stored: unknown): LlmRun | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as { id?: unknown; at?: unknown; diffHash?: unknown; contextDigest?: unknown };
  if (typeof candidate.at !== 'number' || !Number.isFinite(candidate.at)) {
    return null;
  }
  const id =
    typeof candidate.id === 'string' && candidate.id.length > 0
      ? candidate.id
      : `legacy:${candidate.at}`;
  return {
    id,
    at: candidate.at,
    diffHash: typeof candidate.diffHash === 'string' ? candidate.diffHash : null,
    contextDigest: typeof candidate.contextDigest === 'string' ? candidate.contextDigest : null,
  };
}

/** The outcome of trying to take the claim. */
type ClaimOutcome =
  /** The claim is ours. */
  | { outcome: 'taken' }
  /** Somebody else holds a claim that is still warm. */
  | { outcome: 'other'; other: LlmRun; retryAfterMs: number }
  /** The store could not be reached. */
  | { outcome: 'unavailable' };

/**
 * The outcome of arbitrating the takeover of a cold claim.
 *
 * It is the outcome of a claim, with one thing more: the key the takeover
 * was arbitrated under, so that a caller that could not write the claim may
 * release the takeover it took.
 */
type TakeoverOutcome =
  /** This caller may take the claim over, under the key named here. */
  | { outcome: 'ours'; key: string }
  /** Another press is taking the cold claim over right now. */
  | { outcome: 'other'; other: LlmRun; retryAfterMs: number }
  /** The store could not be reached. */
  | { outcome: 'unavailable' };

/**
 * Try to take the claim on the model run.
 *
 * The write asks the platform to fail when the key is already there, which
 * is what makes two claims at once pick a winner. A claim that is already
 * there and still warm means the model is running: the claim is refused.
 * A claim that has gone cold is taken over.
 *
 * A platform that does not know the option overwrites the claim instead;
 * the read back then tells this caller whether the claim that is stored is
 * the one it made. A cold claim is taken over, and the takeover is
 * arbitrated by a key of its own, so that two callers that read the same
 * cold claim do not both take it over.
 *
 * @param key the key of the claim
 * @param record the claim to take
 * @param now the moment to judge from
 * @param cooldown how long a claim is held before it goes cold
 * @param takeoverKeyFor the key that arbitrates the takeover of a cold claim
 * @returns what happened to the claim
 */
async function tryClaim(
  key: string,
  record: LlmRun,
  now: number,
  cooldown: number,
  takeoverKeyFor: (coldClaimId: string) => string,
): Promise<ClaimOutcome> {
  const holdMs = Math.max(cooldown, MIN_CLAIM_HOLD_MS);
  try {
    await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch {
    const stored = await readClaim(key);
    if (stored.kind === 'unreadable') {
      return { outcome: 'unavailable' };
    }
    const other = stored.kind === 'found' ? parseLlmRun(stored.value) : null;
    if (other !== null && other.id === record.id) {
      // Our own claim is stored: the answer was lost on the way back.
      return { outcome: 'taken' };
    }
    if (other === null) {
      // Nobody holds the claim that is there: it is gone or unreadable.
      return await takeOver(key, record, now, holdMs, takeoverKeyFor);
    }
    const age = Math.max(0, now - other.at);
    if (age < holdMs) {
      return { outcome: 'other', other, retryAfterMs: holdMs - age };
    }
    return await takeOver(key, record, now, holdMs, takeoverKeyFor);
  }
  const stored = await readClaim(key);
  if (stored.kind === 'unreadable') {
    return { outcome: 'unavailable' };
  }
  const mine = stored.kind === 'found' ? parseLlmRun(stored.value) : null;
  if (mine !== null && mine.id === record.id) {
    return { outcome: 'taken' };
  }
  if (mine === null) {
    return { outcome: 'unavailable' };
  }
  return {
    outcome: 'other',
    other: mine,
    retryAfterMs: Math.max(0, holdMs - Math.max(0, now - mine.at)),
  };
}

/**
 * The id the takeover of a claim that is **not a claim** is arbitrated under.
 *
 * What is stored under the claim key is not always a claim: a value of
 * another shape is there, and nobody is holding it. The takeover of that
 * value is arbitrated under an id of its own, so that two presses that read
 * it in the same instant do not both take it over.
 */
const UNREADABLE_CLAIM_ID = 'not-a-claim';

/**
 * How many takeovers deep the arbitration may go.
 *
 * Every takeover is arbitrated under a key of its own, and every one of
 * them that has gone cold is arbitrated under another key: the chain grows
 * by one for every press that fell over. The chain is bounded, because a
 * store that cannot be trusted must not lead the arbitration in a circle.
 */
const MAX_TAKEOVER_DEPTH = 4;

/**
 * Take the claim for a run a person asked for by hand.
 *
 * A manual run takes a claim that has gone **cold**: the person asking is
 * waiting for the answer, and a claim nobody is using may be taken over.
 *
 * It does not take the claim of a run that is **in flight**. That run is
 * asking the model right now, and taking its claim would leave it asking
 * without holding one — the invariant the pipeline relies on — and would let
 * two runs ask at the same time, which spends two credits. A press that
 * arrives while a run is in flight is told that the run is held, and the
 * panel shows what the run that is in flight concludes.
 *
 * The takeover of a cold claim is **arbitrated** by a key of its own, taken
 * with the platform's "fail if the key is there" policy: two presses that
 * read the same cold claim in the same instant do not both take it over —
 * one of them takes it over, and the other is told that the run is held.
 *
 * @param key the key of the claim
 * @param record the claim to take
 * @param now the moment to judge from
 * @param holdMs how long a claim is held before it goes cold
 * @param takeoverKeyFor the key that arbitrates the takeover of a cold claim
 * @returns what happened to the claim
 */
async function forceClaim(
  key: string,
  record: LlmRun,
  now: number,
  holdMs: number,
  takeoverKeyFor: (coldClaimId: string) => string,
): Promise<ClaimOutcome> {
  let before = await readClaim(key);
  if (before.kind === 'unreadable') {
    // The claim could not be read: this caller does not know whether a run is
    // holding one, and it may not take a claim it could not see. Two runs
    // asking the model at once spend two credits for one answer.
    return { outcome: 'unavailable' };
  }
  /** The keys of the takeovers this press took, to release them if it cannot write the claim. */
  const takeovers: string[] = [];
  if (before.kind === 'found') {
    const other = parseLlmRun(before.value);
    if (other === null) {
      // What is there is not a claim: nobody is holding it, and the press
      // may take it over — but only one press may do so, so the takeover is
      // arbitrated like any other.
      const arbitrated = await arbitrateTakeover(
        takeoverKeyFor(UNREADABLE_CLAIM_ID),
        record,
        now,
        holdMs,
        takeoverKeyFor,
      );
      if (arbitrated.outcome !== 'ours') {
        return arbitrated;
      }
      takeovers.push(arbitrated.key);
    } else if (other.id !== record.id) {
      const age = Math.max(0, now - other.at);
      if (age < holdMs) {
        // The claim is in flight: it belongs to a run that is asking the
        // model right now.
        return { outcome: 'other', other, retryAfterMs: holdMs - age };
      }
      // The claim has gone cold. The takeover of it is arbitrated, so that
      // two presses that read the same cold claim do not both take it over.
      const arbitrated = await arbitrateTakeover(
        takeoverKeyFor(other.id),
        record,
        now,
        holdMs,
        takeoverKeyFor,
      );
      if (arbitrated.outcome !== 'ours') {
        return arbitrated;
      }
      takeovers.push(arbitrated.key);
      // The cold claim may still be the one that is there: a run that took
      // the claim over in the meantime holds a claim of its own, and this
      // press does not take that one away.
      before = await readClaim(key);
      if (before.kind === 'unreadable') {
        return { outcome: 'unavailable' };
      }
      if (before.kind === 'found') {
        const holder = parseLlmRun(before.value);
        if (holder !== null && holder.id !== other.id) {
          const holderAge = Math.max(0, now - holder.at);
          if (holderAge < holdMs) {
            return {
              outcome: 'other',
              other: holder,
              retryAfterMs: holdMs - holderAge,
            };
          }
          // The claim that is there has gone cold as well, and it is a claim
          // of its own: its takeover is arbitrated by a key of its own.
          const second = await arbitrateTakeover(
            takeoverKeyFor(holder.id),
            record,
            now,
            holdMs,
            takeoverKeyFor,
          );
          if (second.outcome !== 'ours') {
            return second;
          }
          takeovers.push(second.key);
        }
      }
    }
  }
  try {
    // A claim that is **not there** is taken with the policy that fails when
    // the key is there: two presses that arrive in the same instant may both
    // read an absent key, and only one of them may write. A claim that has
    // gone **cold** is overwritten instead — nobody is holding it, and the
    // press is the person waiting for the answer.
    if (before.kind === 'absent') {
      await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
    } else {
      await kvs.set(key, record);
    }
  } catch {
    if (before.kind !== 'absent') {
      // The claim that was there has gone cold and the write failed: the
      // store could not be reached, and the run may not claim what it could
      // not write. The takeover that was arbitrated is released: this press
      // is not taking the cold claim over any more, and the pull request
      // may not be told that a run just ran for a whole hold.
      await releaseTakeovers(takeovers, record);
      return { outcome: 'unavailable' };
    }
    // Somebody else took the claim in the same instant. The read back says
    // whose it is.
    const stored = await readClaim(key);
    if (stored.kind !== 'found') {
      return { outcome: 'unavailable' };
    }
    const other = parseLlmRun(stored.value);
    if (other === null) {
      return { outcome: 'unavailable' };
    }
    if (other.id === record.id) {
      // Our own claim is stored: the answer was lost on the way back.
      return { outcome: 'taken' };
    }
    const age = Math.max(0, now - other.at);
    return {
      outcome: 'other',
      other,
      retryAfterMs: Math.max(0, holdMs - age),
    };
  }
  const stored = await readClaim(key);
  if (stored.kind !== 'found') {
    return { outcome: 'unavailable' };
  }
  const mine = parseLlmRun(stored.value);
  if (mine !== null && mine.id === record.id) {
    return { outcome: 'taken' };
  }
  if (mine === null) {
    return { outcome: 'unavailable' };
  }
  // The claim that is stored is not ours: another press took it over, and
  // this one is told that the run is held.
  return {
    outcome: 'other',
    other: mine,
    retryAfterMs: Math.max(0, holdMs - Math.max(0, now - mine.at)),
  };
}

/**
 * Arbitrate the takeover of a cold claim.
 *
 * The takeover is taken with the platform's "fail if the key is there"
 * policy, so that only one press takes over a given cold claim: the loser
 * is told that the run is held, and the panel shows what the run that won
 * concludes.
 *
 * A takeover that has gone **cold** is taken over again: the press that took
 * it is gone, and a run that died must not lock the pull request out of the
 * model. That takeover is arbitrated under a key **of its own** — the key
 * carries the id of the takeover that went cold — and it is never a delete
 * and a write: a delete and a write are two steps, and two presses that read
 * the same cold takeover could both delete it and both write their own, and
 * both would believe they hold the claim. One atomic step is the whole
 * point of the arbitration, and the chain of keys keeps it one step: every
 * takeover is arbitrated under a key of its own, and the chain is bounded so
 * that a store that cannot be trusted ends the chain instead of looping.
 *
 * @param key the key of the takeover
 * @param record the claim of this press
 * @param now the moment to judge from
 * @param holdMs how long a takeover is held before it goes cold
 * @param takeoverKeyFor the key that arbitrates the takeover of a cold claim
 * @param depth how many takeovers deep this arbitration already is
 * @returns `ours` when this press may take the claim over, and what
 * happened otherwise
 */
async function arbitrateTakeover(
  key: string,
  record: LlmRun,
  now: number,
  holdMs: number,
  takeoverKeyFor: (coldClaimId: string) => string,
  depth: number = 0,
): Promise<TakeoverOutcome> {
  const before = await readClaim(key);
  if (before.kind === 'unreadable') {
    // The takeover could not be read: this press does not know whether
    // another press is taking the cold claim over right now, and it may not
    // take it over when it cannot see that.
    return { outcome: 'unavailable' };
  }
  if (before.kind === 'found') {
    const other = parseLlmRun(before.value);
    if (other !== null && other.id === record.id) {
      // Our own takeover is there: the answer of the write was lost.
      return { outcome: 'ours', key };
    }
    if (other !== null) {
      const age = Math.max(0, now - other.at);
      if (age < holdMs) {
        // Another press is taking this cold claim over right now.
        return { outcome: 'other', other, retryAfterMs: holdMs - age };
      }
      // The takeover that is there has gone cold: the press that took it is
      // gone, and this press may take it over — under a key of its own, so
      // that two presses that read the same cold takeover do not both take
      // it over.
      if (depth >= MAX_TAKEOVER_DEPTH) {
        // The chain of takeovers is longer than a store that cannot be
        // trusted may have: this press does not take the claim over, and it
        // says that the store could not be reached.
        return { outcome: 'unavailable' };
      }
      return arbitrateTakeover(
        takeoverKeyFor(other.id),
        record,
        now,
        holdMs,
        takeoverKeyFor,
        depth + 1,
      );
    }
  }
  try {
    await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch {
    // Somebody else took the takeover in the same instant. The read back
    // says whose it is.
    const stored = await readClaim(key);
    if (stored.kind !== 'found') {
      return { outcome: 'unavailable' };
    }
    const other = parseLlmRun(stored.value);
    if (other === null) {
      return { outcome: 'unavailable' };
    }
    if (other.id === record.id) {
      return { outcome: 'ours', key };
    }
    const age = Math.max(0, now - other.at);
    return {
      outcome: 'other',
      other,
      retryAfterMs: Math.max(0, holdMs - age),
    };
  }
  // The write is said to have failed when the key is there, and a platform
  // that does not know the option overwrites the takeover instead: the read
  // back then tells this press whether the takeover that is stored is its
  // own.
  const stored = await readClaim(key);
  if (stored.kind !== 'found') {
    return { outcome: 'unavailable' };
  }
  const other = parseLlmRun(stored.value);
  if (other !== null && other.id === record.id) {
    return { outcome: 'ours', key };
  }
  if (other === null) {
    return { outcome: 'unavailable' };
  }
  const age = Math.max(0, now - other.at);
  return {
    outcome: 'other',
    other,
    retryAfterMs: Math.max(0, holdMs - age),
  };
}

/**
 * Release the takeovers a press took.
 *
 * A takeover says that a press is taking a cold claim over **right now**. A
 * press that could not write the claim is not taking it over any more, and
 * the takeover it left behind would tell the next press that a run just ran
 * for a whole hold, although no run is in flight.
 *
 * Only a takeover that still holds **this** press's own record is released:
 * another press may have taken the takeover over in the meantime, and that
 * record is not this press's to remove. A takeover that cannot be released
 * goes cold by itself, and the pull request is locked out of the model for
 * one hold and no longer.
 *
 * @param keys the keys of the takeovers to release
 * @param record the claim of the press that took them
 */
async function releaseTakeovers(keys: string[], record: LlmRun): Promise<void> {
  for (const key of keys) {
    try {
      const stored = await readClaim(key);
      if (stored.kind !== 'found') continue;
      const other = parseLlmRun(stored.value);
      if (other === null || other.id !== record.id) continue;
      await kvs.delete(key);
    } catch {
      // The takeover could not be released: it goes cold by itself.
    }
  }
}

/**
 * Take a claim that has gone cold.
 *
 * The write overwrites the cold claim and the read back tells this caller
 * whether the claim that is stored is the one it made. The takeover is
 * arbitrated first, so that two callers that read the same cold claim do
 * not both take it over.
 */
async function takeOver(
  key: string,
  record: LlmRun,
  now: number,
  holdMs: number,
  takeoverKeyFor: (coldClaimId: string) => string,
): Promise<ClaimOutcome> {
  const before = await readClaim(key);
  if (before.kind === 'unreadable') {
    return { outcome: 'unavailable' };
  }
  /** The keys of the takeovers this run took, to release them if it cannot write the claim. */
  const takeovers: string[] = [];
  if (before.kind === 'found') {
    const other = parseLlmRun(before.value);
    if (other !== null && other.id === record.id) {
      return { outcome: 'taken' };
    }
    const arbitrated = await arbitrateTakeover(
      takeoverKeyFor(other === null ? UNREADABLE_CLAIM_ID : other.id),
      record,
      now,
      holdMs,
      takeoverKeyFor,
    );
    if (arbitrated.outcome !== 'ours') {
      return arbitrated;
    }
    // The takeover is released again if the claim cannot be written: this
    // run is not taking the cold claim over any more.
    takeovers.push(arbitrated.key);
  }
  try {
    await kvs.set(key, record);
  } catch {
    await releaseTakeovers(takeovers, record);
    return { outcome: 'unavailable' };
  }
  const stored = await readClaim(key);
  if (stored.kind !== 'found') {
    return { outcome: 'unavailable' };
  }
  const mine = parseLlmRun(stored.value);
  if (mine !== null && mine.id === record.id) {
    return { outcome: 'taken' };
  }
  if (mine === null) {
    return { outcome: 'unavailable' };
  }
  return {
    outcome: 'other',
    other: mine,
    retryAfterMs: Math.max(0, holdMs - Math.max(0, now - mine.at)),
  };
}

/**
 * What a read of the claim found.
 *
 * The three kinds are the three things such a read can be: the claim is
 * there, there is no claim, or the store could not be reached. The last one
 * is **not** the same as the second one: a caller that may not see a claim
 * may not take one either.
 */
type ClaimRead =
  /** The claim is there. */
  | { kind: 'found'; value: unknown }
  /** There is no claim: the key is not there. */
  | { kind: 'absent' }
  /** The store could not be reached. */
  | { kind: 'unreadable' };

/** Read the claim, when the store can answer. */
async function readClaim(key: string): Promise<ClaimRead> {
  try {
    const value = await kvs.get<unknown>(key);
    if (value === undefined || value === null) {
      return { kind: 'absent' };
    }
    return { kind: 'found', value };
  } catch {
    return { kind: 'unreadable' };
  }
}

/**
 * Whether an answer for this diff and this context is still in the cache.
 *
 * The answer has to be there: a claim that says "already audited" without
 * an answer in the cache would lock a pull request out of the model for a
 * week on the strength of a run that never finished.
 *
 * When the caller brings the check the answer is read with, the value is read
 * with it: an envelope around a value this app cannot read is not an answer,
 * and the claim must not say "already audited" because of one.
 */
async function hasCachedAnswer(
  diffHash: string,
  contextDigest: string,
  now: number,
  parse?: CacheParser<unknown>,
): Promise<boolean> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(auditCacheKey(diffHash, contextDigest));
  } catch {
    return false;
  }
  if (parse !== undefined) {
    return readEnvelope<unknown>(stored, parse, now).kind === 'hit';
  }
  if (typeof stored !== 'object' || stored === null) {
    return false;
  }
  const envelope = stored as { value?: unknown; writtenAt?: unknown };
  if (typeof envelope.writtenAt !== 'number' || !('value' in envelope)) {
    return false;
  }
  return now - envelope.writtenAt < CACHE_TTL_MS;
}

/**
 * Read the value of a cache entry, when it is still fresh and still right.
 *
 * The envelope decides, not the platform: an entry older than its lifetime is
 * a miss even when the platform has not expired the key yet. The caller's
 * check decides whether the value is the shape it expects. An entry that
 * lost its envelope is `invalid`, not a miss: it is there, and it cannot be
 * believed.
 */
function readEnvelope<T>(stored: unknown, parse: CacheParser<T>, now: number): CacheRead<T> {
  if (stored === undefined || stored === null) {
    return { kind: 'miss' };
  }
  if (typeof stored !== 'object') {
    return { kind: 'invalid', reason: 'the cached value is not an envelope' };
  }
  const envelope = stored as { value?: unknown; writtenAt?: unknown };
  if (typeof envelope.writtenAt !== 'number' || !('value' in envelope)) {
    return { kind: 'invalid', reason: 'the cached value has no envelope' };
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
        'store-refused',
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
        'store-refused',
      );
    }
    return false;
  }
}

/**
 * Write a value, and say what happened when the store refuses it.
 *
 * The refusal of the platform is a failure of this module's callers too, so
 * it is named rather than left as a raw platform error.
 */
async function setValue<T>(key: string, value: T): Promise<void> {
  try {
    await kvs.set(key, value);
  } catch (error) {
    throw new KvsStoreError(`the store refused the value (${messageOf(error)})`, 'store-refused');
  }
}

/** The stored shape of an open pull request's entry, when it is the right shape. */
function parseOpenPrEntry(stored: unknown, key: string): OpenPrEntry | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as { repoUuid?: unknown; prId?: unknown; updatedAt?: unknown };
  if (typeof candidate.repoUuid !== 'string' || candidate.repoUuid.length === 0) {
    return null;
  }
  if (
    typeof candidate.prId !== 'number' ||
    !Number.isSafeInteger(candidate.prId) ||
    candidate.prId <= 0
  ) {
    return null;
  }
  if (typeof candidate.updatedAt !== 'string') {
    return null;
  }
  const entry: OpenPrEntry = {
    repoUuid: candidate.repoUuid,
    prId: candidate.prId,
    updatedAt: candidate.updatedAt,
  };
  // The entry has to be the entry of the key it was found under: an entry
  // that names another pull request would send a watcher to the wrong one.
  if (key !== openPrKey(entry.repoUuid, entry.prId)) {
    return null;
  }
  return entry;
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

/**
 * Whether a payload is a pull request event.
 *
 * The event trigger carries an `eventType` of `avi:bitbucket:…:pullrequest`,
 * the repository it happened in and the pull request it happened to. The
 * merge check carries a different payload — `trigger.type` — and the merge
 * check reads, so it is not given a scope.
 */
function isPullRequestEvent(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) {
    return false;
  }
  const candidate = payload as {
    eventType?: unknown;
    repository?: unknown;
    pullrequest?: unknown;
  };
  if (typeof candidate.eventType !== 'string') {
    return false;
  }
  if (!candidate.eventType.startsWith('avi:bitbucket:')) {
    return false;
  }
  if (!candidate.eventType.endsWith(':pullrequest')) {
    return false;
  }
  const repository = candidate.repository;
  if (typeof repository !== 'object' || repository === null) {
    return false;
  }
  if (typeof (repository as { uuid?: unknown }).uuid !== 'string') {
    return false;
  }
  const pullrequest = candidate.pullrequest;
  if (typeof pullrequest !== 'object' || pullrequest === null) {
    return false;
  }
  return typeof (pullrequest as { id?: unknown }).id === 'number';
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
    throw new KvsStoreError(`the moment ${now} is not a moment`, 'bad-state');
  }
  return now;
}

/** The message of a failure, for a result that carries a reason. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Refuse a state that is not the shape this module stores. */
function requireState(state: PrState): void {
  if (typeof state !== 'object' || state === null) {
    throw new KvsStoreError('the state is not an object', 'bad-state');
  }
  if (!isPullRequestStatus(state.status)) {
    throw new KvsStoreError(
      `the status "${String(state.status)}" is not a status this app knows`,
      'bad-state',
    );
  }
  if (typeof state.commitSha !== 'string' || state.commitSha.length === 0) {
    throw new KvsStoreError('the state has no commit', 'bad-state');
  }
  if (typeof state.decidedAt !== 'string' || state.decidedAt.length === 0) {
    throw new KvsStoreError('the state has no moment', 'bad-state');
  }
  if (!Array.isArray(state.failures)) {
    throw new KvsStoreError('the state has no list of findings', 'bad-state');
  }
  for (const failure of state.failures) {
    if (typeof failure !== 'string') {
      throw new KvsStoreError('a finding is not a line of text', 'bad-state');
    }
  }
  if (state.assigneeHint !== undefined && typeof state.assigneeHint !== 'string') {
    throw new KvsStoreError('the assignee hint is not text', 'bad-state');
  }
}

/** Refuse a write that has no scope at all. */
function requireWriteScope(scope: unknown): void {
  if (typeof scope !== 'object' || scope === null || !issuedScopes.has(scope)) {
    throw new KvsStoreError(
      'This screen can only read — the check runs from the pull request event.',
      'no-scope',
    );
  }
}

/** Refuse a write that does not come from an event handler. */
function requireEventScope(scope: unknown): void {
  requireWriteScope(scope);
  if ((scope as WriteScope).kind !== 'event') {
    throw new KvsStoreError(
      'This write belongs to the pull request event, not to a person asking.',
      'not-an-event-scope',
    );
  }
}
