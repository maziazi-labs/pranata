/**
 * The `@forge/kvs` boundary of Pranata.
 *
 * Eight rules shape this module.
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
 * - **A proposal is a record, not a proof.** The server keeps the record of
 *   a proposal under a key of its own, for a day, and the confirmation
 *   spends it: one proposal is one forgetting, and a second click that
 *   arrives without a proposal the server knows is refused.
 * - **The key format is written down once.** The pull request keys are
 *   written down here; the audit and guide keys are written down in the
 *   deterministic core, which is where the hashes they are built from live.
 *
 * This module is the only place in the Pranata app's `src/` that talks to
 * `@forge/kvs`.
 */

import { kvs, WhereConditions } from '@forge/kvs';

import { auditKey, cutOffKey, guideKey } from '../core/diffHash';
import {
  isLeadModalAction,
  LEAD_ACTION_FIELD,
  LEAD_MODAL_WRITE_ACTIONS,
} from '../core/decideModal';
import { isChangedFile, isPullRequestStatus } from '../core/guards';
import {
  FORGET_ACTION_FIELD,
  FORGET_ACTION_PROPOSE,
  FORGET_WRITE_ACTIONS,
} from '../core/forgetSurface';
import { isPanelPressAction, readPanelAction } from '../core/panelContext';
import { type ChangedFile, type PullRequestStatus, type RepositoryAddress } from '../core/types';
import { unwrapUuid } from '../core/uuid';

/** The prefix every key of one pull request shares. */
export const PR_KEY_PREFIX = 'pr:';

/** The prefix every key of the open-pull-request index shares. */
export const OPEN_PR_KEY_PREFIX = 'openpr:';

/** The prefix of the key that holds the address of a repository. */
export const REPOSITORY_ADDRESS_KEY_PREFIX = 'repo:';

/**
 * The key that holds the list of the keys of the open-pull-request index.
 *
 * The index is one key per open pull request, and the list of those keys is
 * the only way to read the whole index on an install where the query API is
 * missing: the platform cannot list the keys of a prefix there, and an index
 * that cannot be listed is an index nobody can read.
 *
 * The list is written by the same event that writes the entries, so the two
 * are about the same pull requests. The key is **not** under the prefix of
 * the index: a key that is not an entry must never be read as one.
 */
export const OPEN_PR_MANIFEST_KEY = 'watch:open-pr-manifest';

/**
 * The key that holds what the Watch module knows about the list of the open
 * pull requests.
 *
 * The state says whether the list could be read whole. It is what a person
 * reads: the panel shows it when the Watch module could not see the whole
 * list, so that the blindness is not a line in a log nobody reads.
 */
export const OPEN_PR_STATE_KEY = 'watch:open-pr-state';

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

/** The most bytes one field of a repository's address may hold. */
export const MAX_ADDRESS_BYTES = 256;

/** The most changed paths one pull request's file list may hold. */
export const MAX_PR_FILES = 200;

/** How many days an open-pull-request entry may live before it expires. */
export const OPEN_PR_TTL_DAYS = 30;

/** How many times a cleanup pass that finds keys left over is repeated. */
export const MAX_CLEANUP_ATTEMPTS = 3;

/** How many keys one listing pass reads at a time. */
const LIST_PAGE_SIZE = 200;

/**
 * How often the list of the keys of the index is written again when the write
 * cannot be seen.
 *
 * Two events that run in the same instant can each write the list they read,
 * and the one that writes last can lose the other's pull request. The list
 * is read back after the write, and a list that does not hold what was
 * written is written again: the number is how often that is tried before the
 * write is given up on and reported.
 */
const MANIFEST_ATTEMPTS = 3;

/** One millisecond in a day, for turning a lifetime into a TTL option. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The state of one pull request, as the merge check and the panel read it. */
export interface PrState extends RepositoryAddress {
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
export interface OpenPrEntry extends RepositoryAddress {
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
   * did. The second case is the one that stops an **event**: a press ignores
   * the record of the last run as it ignores the cooldown — the person asking
   * is waiting for a fresh answer — and the cache of the audit is asked
   * before the model, so a press of an unchanged diff is still free.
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
   * waiting for a fresh answer.
   *
   * It does not take the claim of a run that is in flight: a claim that is
   * still warm belongs to a run that is asking the model right now, and only
   * a claim that has gone cold is taken over.
   *
   * It ignores the record of the last run **as well**, even when that record
   * cannot be read: the press ignores the whole clock of the last run, and
   * the credit is not spent blindly — the cache of the audit is asked before
   * the model. An event is not like that: it cannot spend a credit as if it
   * knew when the model last ran, so a record that cannot be read stops it.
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
  /**
   * The keys that were still there when the cleanup looked again.
   *
   * The key of the pull request in the index is named here as well when the
   * list of the keys of the index could not be written: the list still names
   * the pull request, so the pull request has not gone out of the index.
   */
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

/**
 * Proof that a write comes from the hourly sweep of the Watch module.
 *
 * The sweep is neither an event nor a person asking: the platform calls it
 * on a schedule, and nobody is there when it runs. It is the **narrowest**
 * capability this module hands out — it may write two keys: the reminder of
 * a stale pull request, and what it knows about the list of the open pull
 * requests. Nothing else: no state of a pull request, no file list, no
 * cache.
 *
 * The scope is kept in its own registry, so a scope the sweep holds can
 * never be handed to a write that an event or a person may make.
 */
export interface ScheduledScope {
  readonly kind: 'scheduled';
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
 * The scopes the hourly sweep holds.
 *
 * The set is separate from {@link issuedScopes} on purpose: a scope of the
 * sweep must not open a write that an event or a person opens.
 */
const issuedScheduledScopes = new WeakSet<object>();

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
 * The name of the action that was pressed, when the request names one.
 *
 * The field is read with the **core's own reader**: the resolver reads the
 * same field with the same reader to decide whether the action is one of the
 * panel's own, and a store that read it by a rule of its own would accept
 * an action the resolver refuses — or the other way round — and the press
 * would die with "the app could not answer" instead of saying why.
 */
function pressMarkerOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) {
    return null;
  }
  const payload = (request as { payload?: unknown }).payload;
  return readPanelAction(payload);
}

/**
 * Take a press scope for a button of the **Decide modal**.
 *
 * The modal is a surface of its own, and its buttons press in its own
 * words: the request names the action of the modal that was pressed. Only
 * the action that **writes** gets a scope — a proposal, a saved draft and a
 * cancel write nothing, and a scope for them would be a permission the
 * store hands out for nothing.
 *
 * The set is the **core's own**: the resolver that refuses the request
 * reads the same set, so a name the app does not know is refused here too.
 *
 * @param request the request the platform delivered
 * @returns the scope, when the request names a pressed action of the modal
 */
export function leadPressScope(request: unknown): PressScope {
  const marker = leadPressMarkerOf(request);
  if (
    marker === null ||
    !isLeadModalAction(marker) ||
    !LEAD_MODAL_WRITE_ACTIONS.includes(marker)
  ) {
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
 * The name of the action of the Decide modal that was pressed.
 *
 * @param request the request the platform delivered
 * @returns the name of the action, or `null` when the request names none
 */
function leadPressMarkerOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) {
    return null;
  }
  const payload = (request as { payload?: unknown }).payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>)[LEAD_ACTION_FIELD];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Take a press scope for a button of the **forget surface**.
 *
 * The surface is a surface of its own, and its buttons press in its own
 * words: the request names the action of the surface that was pressed. Only
 * the action that **writes** gets a scope — a proposal writes nothing, and a
 * scope for it would be a permission the store hands out for nothing.
 *
 * @param request the request the platform delivered
 * @returns the scope, when the request names a pressed action of the surface
 */
export function forgetPressScope(request: unknown): PressScope {
  const marker = forgetPressMarkerOf(request);
  if (marker === null || !FORGET_WRITE_ACTIONS.includes(marker)) {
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
 * The name of the action of the forget surface that was pressed.
 *
 * @param request the request the platform delivered
 * @returns the name of the action, or `null` when the request names none
 */
function forgetPressMarkerOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) {
    return null;
  }
  const payload = (request as { payload?: unknown }).payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>)[FORGET_ACTION_FIELD];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The prefix every key of the audit of a forgetting shares. */
export const FORGET_AUDIT_KEY_PREFIX = 'forget:audit:';

/** How long the audit of a forgetting is kept, in days. */
export const FORGET_AUDIT_TTL_DAYS = 365;

/**
 * What one forgetting leaves behind in the key store.
 *
 * The rows a forgetting removes **are** the trail, so a record of the
 * forgetting cannot live among them: the installation scope removes every row
 * the app holds. The key store is a different store, and a line there outlives
 * the trail.
 */
export interface ForgetAuditRecord {
  /** The kind of scope that was forgotten. */
  readonly scope: 'repository' | 'installation';
  /** The repository, when the scope was one repository. */
  readonly repositoryUuid?: string;
  /** The account that asked. */
  readonly requestedBy: string;
  /** When it was asked, as an instant in text. */
  readonly askedAt: string;
}

/**
 * The key of one line of the audit.
 *
 * @param scope the kind of scope that was forgotten
 * @param askedAt when it was asked
 * @param token a token that keeps two lines of the same instant apart
 * @returns the key
 */
export function forgetAuditKey(scope: string, askedAt: string, token: string): string {
  return `${FORGET_AUDIT_KEY_PREFIX}${scope}:${askedAt.replace(/[:.]/g, '-')}:${token}`;
}

/**
 * Write one line of the audit of a forgetting.
 *
 * The line is written **before** the rows are removed, so a forgetting that
 * happened is a forgetting that was written down: a store that refuses the
 * line stops the removal rather than losing the record of it.
 *
 * The expiry is not optional. The line is kept for a year, and a platform
 * that refuses the expiry option would keep it for ever — which is not the
 * life the app promises and not a line this app is willing to leave behind.
 * The line is taken back out and the caller is told that the store refused
 * it, so nothing is removed.
 *
 * @param scope the scope of the person who confirmed
 * @param record what was forgotten, by whom and when
 * @returns nothing
 */
export async function writeForgetAudit(
  scope: PressScope,
  record: ForgetAuditRecord,
): Promise<void> {
  requireWriteScope(scope);
  const key = forgetAuditKey(record.scope, record.askedAt, newToken());
  await setWithRequiredTtl(key, record, FORGET_AUDIT_TTL_DAYS);
}

/**
 * Proof that a write comes from the **proposal** of a forgetting.
 *
 * The proposal is the first of the two clicks, and it writes the record of
 * the proposal — nothing else. The scope is kept in a registry of its own, so
 * a proposal can never open the write of the line of the audit, and the
 * confirmation can never open the write of a proposal.
 */
export interface ProposalScope {
  readonly kind: 'proposal';
}

/**
 * The scopes the proposals hold.
 *
 * The set is separate from {@link issuedScopes} on purpose: a scope of a
 * proposal must not open a write that a confirmation opens, and a scope of a
 * confirmation must not open the write of a proposal.
 */
const issuedProposalScopes = new WeakSet<object>();

/**
 * Take a proposal scope for the first click of the forget surface.
 *
 * The request has to name the action that proposes, and only that action: a
 * confirmation writes the line of the audit and removes the rows, and it does
 * not write the record of a proposal.
 *
 * @param request the request the platform delivered
 * @returns the scope, when the request names the proposal of the surface
 */
export function forgetProposalScope(request: unknown): ProposalScope {
  const marker = forgetPressMarkerOf(request);
  if (marker !== FORGET_ACTION_PROPOSE) {
    throw new KvsStoreError(
      'This screen can only read — only a person asking may write.',
      'not-a-pressed-action',
    );
  }
  const scope: ProposalScope = { kind: 'proposal' };
  issuedProposalScopes.add(scope);
  return scope;
}

/** The prefix every key of the record of a proposal shares. */
export const FORGET_PROPOSAL_KEY_PREFIX = 'forget:proposal:';

/**
 * How long the record of a proposal is kept, in days.
 *
 * A day is the shortest expiry the platform offers, and it is the life a
 * proposal needs: long enough for a person to read what would be removed and
 * come back to it, short enough that a record nobody confirms does not stay.
 */
export const FORGET_PROPOSAL_TTL_DAYS = 1;

/**
 * What the server keeps of a proposal of a forgetting.
 *
 * The record is what proves that the first click happened: the id alone
 * proves nothing, because the caller could compute it. It is spent by the
 * confirmation, so one proposal is one forgetting.
 */
export interface ForgetProposalRecord {
  /** The kind of scope that was proposed. */
  readonly scope: 'pull-request' | 'repository' | 'installation';
  /** The repository, when the scope was one repository or one pull request. */
  readonly repositoryUuid?: string;
  /** The pull request, when the scope was one pull request. */
  readonly prId?: number;
  /** The account that asked. */
  readonly requestedBy: string;
  /** When the proposal was made, as an instant in text. */
  readonly proposedAt: string;
  /** The id of the proposal, which is also the key of this record. */
  readonly proposalId: string;
}

/**
 * The key of the record of one proposal.
 *
 * @param proposalId the id of the proposal
 * @returns the key
 */
export function forgetProposalKey(proposalId: string): string {
  return `${FORGET_PROPOSAL_KEY_PREFIX}${proposalId}`;
}

/**
 * Write the record of a proposal.
 *
 * The record is written with the platform's "fail if the key is there"
 * policy, so a proposal is never silently overwritten by another write to
 * the same key. A record that is already there is **kept** — it is the
 * proposal of this very forgetting, and the person who asked for it may still
 * confirm it.
 *
 * The expiry is not optional: a proposal that never expires is a proposal
 * that may be confirmed for ever, so a platform that refuses the expiry
 * option is refused here as well, and the value is taken back out.
 *
 * @param scope the scope of the person who proposed
 * @param proposalId the id of the proposal
 * @param record what was proposed, by whom and when
 * @returns nothing
 */
export async function writeForgetProposal(
  scope: ProposalScope,
  proposalId: string,
  record: ForgetProposalRecord,
): Promise<void> {
  requireProposalScope(scope);
  const key = forgetProposalKey(proposalId);
  const outcome = await setProposal(key, record);
  if (outcome === 'expiry-refused') {
    // The platform would not keep the record for the day the app promises, so
    // the value is taken back out: a proposal that may be confirmed for ever
    // is not a proposal.
    await deleteQuietly(key);
    throw new KvsStoreError(
      `the store would not keep the proposal for the ${FORGET_PROPOSAL_TTL_DAYS} day it promises`,
      'expiry-refused',
    );
  }
  // 'written' and 'kept' mean the same thing to the caller: the proposal
  // stands, and nothing that was there has been overwritten.
}

/**
 * Read the record of a proposal.
 *
 * A record that is not there, or that is not of the shape this module
 * writes, is `null`: the caller then knows that the first click never
 * happened. A store that cannot be read **throws** — a read that failed is
 * not a read that found nothing.
 *
 * @param proposalId the id of the proposal
 * @returns the record, or `null` when there is none
 */
export async function readForgetProposal(
  proposalId: string,
): Promise<ForgetProposalRecord | null> {
  return readProposalAt(forgetProposalKey(proposalId));
}

/**
 * Spend the record of a proposal.
 *
 * One proposal is one forgetting: the record is deleted, so the same
 * proposal cannot be confirmed twice. `false` means there was nothing to
 * spend — the proposal was already spent, or it was never made.
 *
 * @param proposalId the id of the proposal
 * @returns whether a proposal was there to spend
 */
export async function spendForgetProposal(proposalId: string): Promise<boolean> {
  const key = forgetProposalKey(proposalId);
  const record = await readProposalAt(key);
  if (record === null) {
    return false;
  }
  try {
    await kvs.delete(key);
  } catch (error) {
    throw new KvsStoreError(
      `the store could not spend the proposal (${messageOf(error)})`,
      'store-refused',
    );
  }
  return true;
}

/**
 * Write the record of a proposal, and say what the store did with it.
 *
 * The write is made with the expiry and with the "fail if the key is there"
 * policy. When it fails, the same write is made again without the expiry but
 * with the policy: that tells the two causes apart — the key is there, or the
 * platform refused the expiry option.
 */
async function setProposal(
  key: string,
  record: ForgetProposalRecord,
): Promise<'written' | 'kept' | 'expiry-refused'> {
  try {
    await kvs.set(key, record, {
      ttl: { value: FORGET_PROPOSAL_TTL_DAYS, unit: 'DAYS' },
      keyPolicy: 'FAIL_IF_EXISTS',
    });
    return 'written';
  } catch (error) {
    try {
      await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
    } catch (retryError) {
      const existing = await readProposalAt(key);
      if (existing !== null) {
        if (existing.requestedBy !== record.requestedBy || existing.scope !== record.scope) {
          throw new KvsStoreError(
            'the store holds another proposal under this id',
            'store-refused',
          );
        }
        // The proposal of this forgetting is already on the server: it is
        // kept as it is, never overwritten.
        return 'kept';
      }
      throw new KvsStoreError(
        `the store refused the proposal (${messageOf(error)}); the write without ` +
          `the expiry option failed as well (${messageOf(retryError)})`,
        'store-refused',
      );
    }
    // The write went through without the expiry: it was the expiry option
    // that the platform refused, not the key.
    return 'expiry-refused';
  }
}

/**
 * Read the record of a proposal that is under a key.
 *
 * @param key the key of the record
 * @returns the record, or `null` when there is none
 */
async function readProposalAt(key: string): Promise<ForgetProposalRecord | null> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(key);
  } catch (error) {
    throw new KvsStoreError(
      `the store could not be read (${messageOf(error)})`,
      'store-refused',
    );
  }
  if (stored === undefined) {
    return null;
  }
  return parseForgetProposal(stored);
}

/**
 * The record of a proposal, when the value that came back is one.
 *
 * @param stored the value the store handed over
 * @returns the record, or `null` when the value is not of the right shape
 */
function parseForgetProposal(stored: unknown): ForgetProposalRecord | null {
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as {
    scope?: unknown;
    repositoryUuid?: unknown;
    prId?: unknown;
    requestedBy?: unknown;
    proposedAt?: unknown;
    proposalId?: unknown;
  };
  if (
    candidate.scope !== 'pull-request' &&
    candidate.scope !== 'repository' &&
    candidate.scope !== 'installation'
  ) {
    return null;
  }
  if (typeof candidate.requestedBy !== 'string' || candidate.requestedBy.length === 0) {
    return null;
  }
  if (typeof candidate.proposedAt !== 'string' || candidate.proposedAt.length === 0) {
    return null;
  }
  if (typeof candidate.proposalId !== 'string' || candidate.proposalId.length === 0) {
    return null;
  }
  if (candidate.repositoryUuid !== undefined && typeof candidate.repositoryUuid !== 'string') {
    return null;
  }
  if (
    candidate.prId !== undefined &&
    (typeof candidate.prId !== 'number' || !Number.isSafeInteger(candidate.prId))
  ) {
    return null;
  }
  return {
    scope: candidate.scope,
    ...(candidate.repositoryUuid === undefined ? {} : { repositoryUuid: candidate.repositoryUuid }),
    ...(candidate.prId === undefined ? {} : { prId: candidate.prId }),
    requestedBy: candidate.requestedBy,
    proposedAt: candidate.proposedAt,
    proposalId: candidate.proposalId,
  };
}

/**
 * Take a scope for the hourly sweep of the Watch module.
 *
 * The sweep is called by the platform on a schedule, so there is nothing in
 * a request that could prove where the write comes from. What keeps the
 * scope narrow is not the payload but **what it may write**: the reminder of
 * a stale pull request, and what the sweep knows about the list of the open
 * pull requests.
 *
 * @returns the scope of the sweep
 */
export function scheduledScope(): ScheduledScope {
  const scope: ScheduledScope = { kind: 'scheduled' };
  issuedScheduledScopes.add(scope);
  return scope;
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
  /** The write belongs to the hourly sweep, not to an event or a person. */
  | 'not-a-scheduled-scope'
  /** The number is not a pull request number. */
  | 'bad-pull-request-number'
  /** The state that was handed over is not the shape this module stores. */
  | 'bad-state'
  /** The file list that was handed over is not the shape this module stores. */
  | 'bad-files'
  /** The platform would not keep the value for the life it promises. */
  | 'expiry-refused'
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

/**
 * Whether a failure is the refusal of the expiry of the platform.
 *
 * The caller needs to tell the two apart: a store that is down says that it
 * could not answer, and a platform that refuses the expiry says that it
 * would not keep the record for the life the app promises. Both stop the
 * forgetting, and they are told apart in the sentence the person reads.
 *
 * @param error the error
 * @returns whether the platform refused the expiry
 */
export function isExpiryRefused(error: unknown): boolean {
  return error instanceof KvsStoreError && error.code === 'expiry-refused';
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

/**
 * The key that holds the changed files of one pull request, with their churn.
 *
 * The list is what the check wrote: it is what the risk ranking reads when
 * it has to rank a diff without reading the diff.
 */
export function prDiffstatKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}diffstat`;
}

/**
 * The key that holds the brief a pull request carried when it was opened.
 *
 * The snapshot is the state the drift is measured against, so it is kept
 * under the prefix of the pull request and goes when the pull request goes.
 */
export function prBriefAtOpenKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}briefAtOpen`;
}

/**
 * The key that holds the hash of the diff a pull request was last read at.
 *
 * The hash is the key the reading guide is cached under: a caller that
 * asks for the guide of a pull request needs to know which diff it is the
 * guide of, and the last read is what says so.
 */
export function prLastDiffHashKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}lastDiffHash`;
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

/**
 * The key that holds the reminder of one stale pull request.
 *
 * The key lives under the pull request's own prefix, so the reminder dies
 * with the pull request: a pull request that was merged or closed leaves
 * nothing behind, and the watchdog never reminds about it again.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the key of the reminder
 */
export function prStaleReminderKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}staleReminder`;
}

/**
 * The key that holds the comment the overlap radar posted, and its text.
 *
 * The key lives under the pull request's own prefix, so it dies with the
 * pull request: a pull request that was merged or closed leaves nothing
 * behind. The comment id is what lets the radar **update** the sentence it
 * posted instead of posting a second one, and the text is what lets it tell
 * an unchanged run from a changed one without reading the comment back.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the key of the overlap comment
 */
export function prOverlapCommentKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}overlapComment`;
}

/**
 * The key that holds the claim on the overlap comment of a pull request.
 *
 * The claim is what makes the comment of one pull request a **single**
 * comment: two runs that overlap — the platform delivers a merge event twice,
 * say — both read the comment as missing, and only one of them may post. The
 * key lives under the pull request's own prefix, so it dies with the pull
 * request.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the key of the claim
 */
export function prOverlapClaimKey(repoUuid: string, prId: number | string): string {
  return `${prKeyPrefix(repoUuid, prId)}overlapClaim`;
}

/**
 * The key that arbitrates the takeover of a claim that has gone cold.
 *
 * Two runs that read the same cold claim must not both take it over, so the
 * takeover is arbitrated under a key of its own: the run that writes that key
 * first is the one that takes the claim over. The key is **not** deleted
 * afterwards — deleting it would let a second run that read the same cold
 * claim take it over as well.
 *
 * The value it holds carries the moment the arbitration was made, so the
 * staleness of the arbitration is decided from the envelope and not from the
 * platform's expiry: the platform deletes an expired key **asynchronously**,
 * which may take hours, and a key that is still there must not keep the pull
 * request from ever being told again. The platform is asked to expire the key
 * as a backstop only.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param coldClaimId the id of the claim that has gone cold
 * @returns the key of the takeover
 */
export function prOverlapClaimTakeoverKey(
  repoUuid: string,
  prId: number | string,
  coldClaimId: string,
): string {
  return `${prKeyPrefix(repoUuid, prId)}overlapClaimTakeover:${coldClaimId}`;
}

/** What the overlap radar remembers about the comment it posted. */
export interface OverlapCommentRecord {
  /** The id Bitbucket gave the comment when it was posted. */
  commentId: number;
  /** The text that was posted, so an unchanged run can be told from a changed one. */
  body: string;
}

/** What a read of the overlap comment of a pull request found. */
export type OverlapCommentRead =
  /** The radar posted a comment, and it is remembered. */
  | { kind: 'found'; record: OverlapCommentRecord }
  /** The radar never posted one, or the pull request never had a collision. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * Read the comment the overlap radar posted on a pull request.
 *
 * The read never throws: a store that cannot be reached is a value, because
 * the caller has to decide whether to post without it — and a run that
 * cannot read what it posted before must not be silent about it.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the record, or the reason there is none
 */
export async function readOverlapComment(
  repoUuid: string,
  prId: number | string,
): Promise<OverlapCommentRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prOverlapCommentKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  if (typeof stored !== 'object') {
    return { kind: 'unreadable', reason: 'the stored comment is not the shape this module writes' };
  }
  const record = stored as Record<string, unknown>;
  const commentId = record['commentId'];
  const body = record['body'];
  // The id becomes a path segment when the comment is updated, so it is
  // checked here exactly as strictly as it is when it is read off the
  // platform: a zero, a negative number, a fraction or a number past the safe
  // range is not an id.
  if (
    typeof commentId !== 'number' ||
    !Number.isSafeInteger(commentId) ||
    commentId <= 0 ||
    typeof body !== 'string'
  ) {
    return { kind: 'unreadable', reason: 'the stored comment is not the shape this module writes' };
  }
  return { kind: 'found', record: { commentId, body } };
}

/**
 * Remember the comment the overlap radar posted on a pull request.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param record the id Bitbucket gave the comment together with its text
 */
export async function writeOverlapComment(
  repoUuid: string,
  prId: number | string,
  record: OverlapCommentRecord,
): Promise<void> {
  await kvs.set(prOverlapCommentKey(repoUuid, prId), record);
}

/**
 * How long a claim on the overlap comment is held before it goes cold.
 *
 * The claim is held for the time it takes to post a comment and to remember
 * it. A run that falls over half way through must not keep the pull request
 * from ever being told again, so the claim goes cold and a later run takes it
 * over.
 */
export const OVERLAP_CLAIM_HOLD_MS = 30_000;

/**
 * The id a claim that is not the shape this module writes is arbitrated
 * under.
 *
 * A claim nobody can read is a claim nobody holds, but two runs that read it
 * in the same instant must still not both take it over, so the takeover is
 * arbitrated under this id of its own.
 */
const UNREADABLE_OVERLAP_CLAIM_ID = 'not-a-claim';

/** What the overlap radar remembers about the claim on a comment. */
export interface OverlapClaimRecord {
  /** The id of the run that holds the claim. */
  id: string;
  /** The moment the claim was taken. */
  at: string;
}

/** What a read of the claim on the overlap comment of a pull request found. */
export type OverlapClaimRead =
  /** A run holds the claim. */
  | { kind: 'found'; record: OverlapClaimRecord }
  /** Nothing is stored: no run holds the claim. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * What taking the claim on the overlap comment came to.
 *
 * The three answers are kept apart, because the caller does something
 * different with each: it writes the comment, it leaves the comment to the
 * run that holds the claim, or it writes the comment without a claim and says
 * so.
 */
export type OverlapClaimOutcome =
  /** The claim is this run's, and it may write the comment. */
  | { kind: 'taken'; id: string }
  /**
   * Another run has the claim, so this run does not write the comment.
   *
   * `by` says which of the two there is: a run that **holds** the claim is
   * writing the comment right now, and a run that is **taking it over** is
   * about to. The two are kept apart because the log has to name the run the
   * comment was left to, and a run that died between arbitrating the
   * takeover and writing the claim holds nothing at all.
   */
  | { kind: 'held'; by: 'holder' | 'takeover' }
  /**
   * The claim could not be taken, because the store could not be reached or
   * refused the write.
   *
   * This is **not** the same answer as `held`: the run cannot tell whether
   * another run is writing the comment, so it writes the comment itself and
   * says that another run may write to the pull request as well.
   */
  | { kind: 'unavailable' };

/**
 * What the overlap radar remembers about the arbitration of a takeover.
 *
 * The value carries the moment the arbitration was made: the platform's own
 * expiry is asynchronous and may take hours, so the age of the arbitration is
 * decided from the envelope and not from the platform.
 */
export interface OverlapArbitrationRecord {
  /** The id of the run that arbitrated the takeover. */
  id: string;
  /** The moment the arbitration was made. */
  at: string;
}

/** What a read of the arbitration of the takeover of a cold claim found. */
export type OverlapArbitrationRead =
  /** An arbitration is there. */
  | { kind: 'found'; record: OverlapArbitrationRecord }
  /** Nothing is stored: no run arbitrated this cold claim yet. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * What arbitrating the takeover of a cold claim came to.
 *
 * The three answers are kept apart, because the caller does something
 * different with each: it takes the takeover over, it leaves the cold claim
 * to the run that is taking it over, or it cannot tell and says so.
 */
export type OverlapArbitrationOutcome =
  /** This run arbitrated the takeover and may take the cold claim over. */
  | { kind: 'ours' }
  /**
   * Another run is taking the cold claim over right now.
   *
   * The run that arbitrated it may fall over before it writes the claim, and
   * then it holds nothing: that is why the arbitration carries the moment it
   * was made, and why an arbitration that has gone cold is taken over again.
   */
  | { kind: 'other' }
  /**
   * The arbitration could not be made: the store could not be reached or it
   * refused the write.
   *
   * This run cannot tell whether another run is taking the cold claim over,
   * so it must not take it over itself.
   */
  | { kind: 'unavailable' };

/**
 * Read the claim on the overlap comment of a pull request.
 *
 * The read never throws, for the same reason the comment read does not: a
 * store that cannot be reached is a value, because the caller has to decide
 * whether to write the comment without it.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the claim, or the reason there is none
 */
export async function readOverlapClaim(
  repoUuid: string,
  prId: number | string,
): Promise<OverlapClaimRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prOverlapClaimKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  if (typeof stored !== 'object') {
    return { kind: 'unreadable', reason: 'the stored claim is not the shape this module writes' };
  }
  const record = stored as Record<string, unknown>;
  const id = record['id'];
  const at = record['at'];
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof at !== 'string' ||
    Number.isNaN(new Date(at).getTime())
  ) {
    return { kind: 'unreadable', reason: 'the stored claim is not the shape this module writes' };
  }
  return { kind: 'found', record: { id, at } };
}

/**
 * Take the claim on the overlap comment of a pull request.
 *
 * The claim is taken with the platform's "fail if the key is there" policy,
 * so two runs that read at the same instant cannot both take it: one of them
 * gets the claim and the other is told that the claim is held.
 *
 * A claim that is older than the hold has gone cold — the run that held it is
 * not coming back — and a later run takes it over. The takeover is arbitrated
 * under a key of its own, so two runs that read the same cold claim do not
 * both take it over and both write the comment.
 *
 * The value that was stored is read back afterwards, because an install may
 * ignore the policy, and a comment that is written twice is the one thing the
 * radar must never do.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param wallClock the moment the claim is taken at — the clock of the
 *   machine the run is made on, never the moment of the event the run is
 *   about: a claim is held against the wall clock, and an event that is
 *   redelivered hours later must find the claim of the run that died with it
 * @param holdMs how long the claim is held before it goes cold
 * @returns what taking the claim came to
 */
export async function takeOverlapClaim(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  wallClock: number = Date.now(),
  holdMs: number = OVERLAP_CLAIM_HOLD_MS,
): Promise<OverlapClaimOutcome> {
  requireWriteScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(wallClock);
  const key = prOverlapClaimKey(repoUuid, id);
  const record: OverlapClaimRecord = { id: newToken(), at: new Date(at).toISOString() };

  const before = await readOverlapClaim(repoUuid, id);
  if (before.kind === 'unavailable') {
    // The store could not be reached: this run cannot tell whether another
    // run is writing the comment now, and it cannot claim what it cannot see.
    return { kind: 'unavailable' };
  }
  if (before.kind === 'found' || before.kind === 'unreadable') {
    // A claim that is there and still warm belongs to a run that is writing
    // the comment right now. A claim that has gone cold belongs to a run that
    // is not coming back.
    const coldId = before.kind === 'found' ? before.record.id : UNREADABLE_OVERLAP_CLAIM_ID;
    const age =
      before.kind === 'found'
        ? Math.max(0, at - new Date(before.record.at).getTime())
        : holdMs;
    if (age < holdMs) {
      return { kind: 'held', by: 'holder' };
    }
    const arbitrated = await arbitrateOverlapTakeover(repoUuid, id, coldId, holdMs, at);
    if (arbitrated.kind === 'other') {
      // Another run arbitrated the same cold claim first: it is taking it
      // over, and this run does not write the comment.
      return { kind: 'held', by: 'takeover' };
    }
    if (arbitrated.kind === 'unavailable') {
      // The arbitration could not be made: the store refused it or it could
      // not be reached. This run cannot tell whether another run is taking
      // the cold claim over, so it does not take it over itself — it writes
      // the comment without a claim and says so.
      return { kind: 'unavailable' };
    }
    // This run arbitrated the takeover. The claim is read again **under** the
    // arbitration: a run that holds it now is writing the comment, and this
    // run does not write it.
    const held = await readOverlapClaim(repoUuid, id);
    if (held.kind === 'unavailable') {
      return { kind: 'unavailable' };
    }
    if (held.kind === 'found' && Math.max(0, at - new Date(held.record.at).getTime()) < holdMs) {
      // Another run holds the claim now: it took the cold claim over between
      // the arbitration and this read, and it is writing the comment.
      return { kind: 'held', by: 'holder' };
    }
    try {
      await kvs.set(key, record);
    } catch {
      return { kind: 'unavailable' };
    }
    const current = await readOverlapClaim(repoUuid, id);
    if (current.kind === 'found' && current.record.id === record.id) {
      return { kind: 'taken', id: record.id };
    }
    // Somebody else holds the claim now, so this run does not write the
    // comment.
    return { kind: 'held', by: 'holder' };
  }

  // Nothing holds the claim: the write is made with the platform's "fail if
  // the key is there" policy.
  try {
    await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch {
    // The store refused the write. The key may be there already — the
    // platform refuses a write to a key that is there — or the store may be
    // unreachable. Both are answered by reading it back.
    const current = await readOverlapClaim(repoUuid, id);
    if (current.kind === 'found' && current.record.id === record.id) {
      // The write went through and the answer was lost on the way.
      return { kind: 'taken', id: record.id };
    }
    if (current.kind === 'found' || current.kind === 'unreadable') {
      return { kind: 'held', by: 'holder' };
    }
    return { kind: 'unavailable' };
  }
  const current = await readOverlapClaim(repoUuid, id);
  if (current.kind === 'found' && current.record.id === record.id) {
    return { kind: 'taken', id: record.id };
  }
  // Somebody else holds the claim, or the install ignored the policy: either
  // way this run does not write the comment.
  return { kind: 'held', by: 'holder' };
}

/**
 * Give the claim on the overlap comment of a pull request back.
 *
 * The claim is only given back when it is still this run's, and only while it
 * is still warm: a claim that has gone cold may have been taken over by
 * another run, and this run must not delete what that run holds. A claim that
 * cannot be given back goes cold on its own, and the next run takes it over.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param claimId the id of the claim this run holds
 * @param wallClock the moment the claim is given back at — the clock of the
 *   machine the run is made on, for the same reason the claim is taken
 *   against it
 * @param holdMs how long the claim is held before it goes cold
 */
export async function releaseOverlapClaim(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  claimId: string,
  wallClock: number = Date.now(),
  holdMs: number = OVERLAP_CLAIM_HOLD_MS,
): Promise<void> {
  requireWriteScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(wallClock);
  const stored = await readOverlapClaim(repoUuid, id);
  if (stored.kind !== 'found' || stored.record.id !== claimId) {
    // The claim is not this run's any more: another run has taken it over,
    // and this run must not delete what that run holds.
    return;
  }
  if (Math.max(0, at - new Date(stored.record.at).getTime()) >= holdMs) {
    // The claim went cold while this run held it: another run may have taken
    // it over already, and the claim goes by itself.
    return;
  }
  try {
    await kvs.delete(prOverlapClaimKey(repoUuid, id));
  } catch {
    // The claim could not be given back. It goes cold on its own, so the next
    // run takes it over.
  }
}

/**
 * The id an arbitration that cannot be read is arbitrated under.
 *
 * An arbitration nobody can read is an arbitration nobody made, but two runs
 * that read it in the same instant must still not both take the claim over,
 * so the takeover is arbitrated under this id of its own.
 */
const UNREADABLE_OVERLAP_ARBITRATION_ID = 'not-an-arbitration';

/**
 * How many arbitrations deep the chain of a takeover may go.
 *
 * The chain grows by one for every arbitration whose run fell over, and a
 * store that cannot be trusted must not lead the chain in a circle: the chain
 * starts again under a key of its own, and the arbitrations that went cold
 * are never a lock-out for good.
 */
const MAX_OVERLAP_ARBITRATION_DEPTH = 4;

/**
 * Arbitrate the takeover of a claim that has gone cold.
 *
 * The arbitration is a write of its own with the platform's "fail if the key
 * is there" policy: the run that writes the key first is the one that takes
 * the claim over, and the other one leaves the comment to it.
 *
 * The value that is written carries the **moment** the arbitration was made,
 * and the staleness of the arbitration is decided from that moment and not
 * from the platform's expiry: the platform deletes an expired key
 * asynchronously, which may take hours, and a key that is still there must
 * not keep the pull request from ever being told again. The platform is asked
 * to expire the key as a backstop only, and an install that refuses the
 * expiry option still gets the value — the key then does not expire on its
 * own, and the envelope says how old the arbitration is.
 *
 * A run that arbitrated the takeover and fell over before it wrote the claim
 * holds nothing, so its arbitration goes cold with the hold, and a later run
 * takes the takeover over under a key of its own.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param coldClaimId the id of the claim that has gone cold
 * @param holdMs how long the arbitration is held
 * @param now the moment the arbitration is judged from — the clock of the
 *   machine the run is made on, for the same reason the claim is taken
 *   against it
 * @param depth how many arbitrations deep this chain already is
 * @returns what arbitrating the takeover came to
 */
async function arbitrateOverlapTakeover(
  repoUuid: string,
  prId: number,
  coldClaimId: string,
  holdMs: number = OVERLAP_CLAIM_HOLD_MS,
  now: number = Date.now(),
  depth: number = 0,
): Promise<OverlapArbitrationOutcome> {
  const key = prOverlapClaimTakeoverKey(repoUuid, prId, coldClaimId);
  const record: OverlapArbitrationRecord = { id: newToken(), at: new Date(now).toISOString() };

  const before = await readOverlapArbitration(key);
  if (before.kind === 'unavailable') {
    // The store could not be reached: this run cannot tell whether another
    // run is taking the cold claim over right now.
    return { kind: 'unavailable' };
  }
  if (before.kind === 'found') {
    const age = Math.max(0, now - new Date(before.record.at).getTime());
    if (age < holdMs) {
      // Another run is taking this cold claim over right now.
      return { kind: 'other' };
    }
    // The arbitration that is there has gone cold: the run that made it is
    // gone, and this run takes the takeover over under a key of its own, so
    // that two runs that read the same cold arbitration do not both take it
    // over.
    return takeOverColdArbitration(repoUuid, prId, before.record.id, holdMs, now, depth);
  }
  if (before.kind === 'unreadable') {
    return takeOverColdArbitration(
      repoUuid,
      prId,
      UNREADABLE_OVERLAP_ARBITRATION_ID,
      holdMs,
      now,
      depth,
    );
  }

  // Nothing arbitrates this cold claim yet.
  try {
    await kvs.set(key, record, {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { value: Math.max(1, Math.ceil(holdMs / 1000)), unit: 'SECONDS' },
    });
    return { kind: 'ours' };
  } catch {
    // The write was refused. The key may be there — another run arbitrated
    // first — or the store may have refused the write. The read back says
    // which, and it says whose arbitration it is.
    const after = await readOverlapArbitration(key);
    if (after.kind === 'unavailable') {
      return { kind: 'unavailable' };
    }
    if (after.kind === 'found') {
      if (after.record.id === record.id) {
        // The write went through and the answer was lost on the way.
        return { kind: 'ours' };
      }
      const age = Math.max(0, now - new Date(after.record.at).getTime());
      if (age < holdMs) {
        return { kind: 'other' };
      }
      return takeOverColdArbitration(repoUuid, prId, after.record.id, holdMs, now, depth);
    }
    if (after.kind === 'unreadable') {
      return takeOverColdArbitration(
        repoUuid,
        prId,
        UNREADABLE_OVERLAP_ARBITRATION_ID,
        holdMs,
        now,
        depth,
      );
    }
    // Nothing is there: the write did not go through. The install may have
    // refused the expiry option, so the write is asked for again without it.
    // The value carries the moment it was written, so the arbitration does
    // not depend on the platform expiring the key.
    try {
      await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
      return { kind: 'ours' };
    } catch {
      // The store refused the write: this run cannot tell whether another
      // run arbitrated the takeover, and it must not take it over itself.
      return { kind: 'unavailable' };
    }
  }
}

/**
 * Take over an arbitration that has gone cold.
 *
 * The takeover is arbitrated under a key of its own, so that two runs that
 * read the same cold arbitration do not both take it over. The chain is
 * bounded, because a store that cannot be trusted must not lead the
 * arbitration in a circle: the chain starts again under a key of its own.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param staleId the id of the arbitration that has gone cold
 * @param holdMs how long the arbitration is held
 * @param now the moment the arbitration is judged from
 * @param depth how many arbitrations deep this chain already is
 * @returns what arbitrating the takeover came to
 */
async function takeOverColdArbitration(
  repoUuid: string,
  prId: number,
  staleId: string,
  holdMs: number,
  now: number,
  depth: number,
): Promise<OverlapArbitrationOutcome> {
  if (depth >= MAX_OVERLAP_ARBITRATION_DEPTH) {
    // The chain is longer than a store that cannot be trusted may have: it
    // starts again under a key of its own, so the chain cannot circle.
    return arbitrateOverlapTakeover(repoUuid, prId, `${staleId}#reset`, holdMs, now, 0);
  }
  return arbitrateOverlapTakeover(repoUuid, prId, staleId, holdMs, now, depth + 1);
}

/**
 * Read the arbitration of the takeover of a cold claim.
 *
 * The read never throws, for the same reason the claim read does not: a store
 * that cannot be reached is a value, because the caller has to decide whether
 * to take the takeover over without it.
 *
 * @param key the key of the arbitration
 * @returns the arbitration, or the reason there is none
 */
async function readOverlapArbitration(key: string): Promise<OverlapArbitrationRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(key);
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  if (typeof stored !== 'object') {
    return { kind: 'unreadable', reason: 'the stored arbitration is not the shape this module writes' };
  }
  const record = stored as Record<string, unknown>;
  const id = record['id'];
  const at = record['at'];
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof at !== 'string' ||
    Number.isNaN(new Date(at).getTime())
  ) {
    return { kind: 'unreadable', reason: 'the stored arbitration is not the shape this module writes' };
  }
  return { kind: 'found', record: { id, at } };
}

/** The key that holds the entry of one pull request in the open index. */
export function openPrKey(repoUuid: string, prId: number | string): string {
  return `${OPEN_PR_KEY_PREFIX}${unwrapUuid(repoUuid)}:${normalizePrId(prId)}`;
}

/**
 * The key that holds the address of a repository.
 *
 * The address is held under the **repository** and not under a pull request:
 * a caller that holds the uuid of a repository — a tool of the model, a
 * panel — needs the address before it may read anything of the pull request,
 * and a read of the pull request's own record before the permission is
 * checked is a read of the thing the permission is about.
 *
 * @param repoUuid the repository
 * @returns the key that holds its address
 */
export function repositoryAddressKey(repoUuid: string): string {
  return `${REPOSITORY_ADDRESS_KEY_PREFIX}${unwrapUuid(repoUuid)}`;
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
 * Read the address of a repository.
 *
 * The platform answers a repository under its workspace and its slug, and
 * never under the repository alone, so a caller that holds only the uuid of
 * a repository cannot read it. The check that ran on the repository learned
 * the address and wrote it down; a caller that comes later — a tool of the
 * model, a panel that asks — reads it here.
 *
 * The answer is `null` when the store holds no address: a repository the app
 * has never read, a store that could not be reached, and a repository that
 * was written before the app learned to keep the address are all one answer,
 * and the answer says that the app does not know where the repository is.
 *
 * @param repoUuid the repository
 * @returns the address, or `null` when the store holds none
 */
export async function readRepositoryAddress(
  repoUuid: string,
): Promise<RepositoryAddress | null> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(repositoryAddressKey(repoUuid));
  } catch {
    return null;
  }
  if (stored === undefined || stored === null) {
    return null;
  }
  if (typeof stored !== 'object' || Array.isArray(stored)) {
    return null;
  }
  const address = addressOfStored(stored as Record<string, unknown>);
  return Object.keys(address).length > 0 ? address : null;
}

/**
 * Remember the address of a repository.
 *
 * The write is skipped when the store already holds it: the address of a
 * repository does not change, and a write costs twenty times a read.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository
 * @param address where the repository lives, as far as the app knows it
 * @returns whether the address was written
 */
export async function saveRepositoryAddress(
  scope: WriteScope,
  repoUuid: string,
  address: RepositoryAddress,
): Promise<boolean> {
  requireWriteScope(scope);
  const bounded = boundedAddress(address);
  if (Object.keys(bounded).length === 0) return false;
  const current = await readRepositoryAddress(repoUuid);
  if (current !== null && sameAddress(current, bounded)) return false;
  await setValue(repositoryAddressKey(repoUuid), bounded);
  return true;
}

/** What a read of the stale reminder of a pull request found. */
export type StaleReminderRead =
  /** The pull request was reminded about, and the reminder is there. */
  | { kind: 'found'; remindedAt: string }
  /** Nothing is stored: the pull request was never reminded about. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string };

/**
 * Read the stale reminder of a pull request.
 *
 * The result says what happened, for the same reason the state does: a
 * reminder that could not be read is not a pull request that was never
 * reminded about, and the watchdog must not speak twice because it could
 * not look.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the reminder, when there is one
 */
export async function readStaleReminder(
  repoUuid: string,
  prId: number | string,
): Promise<StaleReminderRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prStaleReminderKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  if (typeof stored !== 'string' || Number.isNaN(new Date(stored).getTime())) {
    return {
      kind: 'unreadable',
      reason: 'the stored reminder is not the shape this module writes',
    };
  }
  return { kind: 'found', remindedAt: stored };
}

/**
 * Claim the stale reminder of a pull request.
 *
 * The claim is taken with the platform's "fail if the key is there" policy,
 * so two sweeps that run in the same instant cannot both claim the same
 * pull request. The value that was stored is read back afterwards, because
 * an install may ignore the policy — and a reminder that was given twice is
 * the one thing the watchdog must never do.
 *
 * @param scope the scope of the sweep
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param now the moment the reminder was given
 * @returns whether this call claimed the reminder
 */
export async function writeStaleReminder(
  scope: ScheduledScope,
  repoUuid: string,
  prId: number | string,
  now: number = Date.now(),
): Promise<boolean> {
  requireScheduledScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(now);
  const remindedAt = new Date(at).toISOString();
  const key = prStaleReminderKey(repoUuid, id);

  // The reminder is looked for before it is given: a pull request that was
  // reminded about is never reminded about again.
  const before = await readStaleReminder(repoUuid, id);
  if (before.kind === 'found') return false;
  if (before.kind === 'unreadable' || before.kind === 'unavailable') {
    throw new KvsStoreError(
      'the reminder could not be read, so it could not be given',
      'store-refused',
    );
  }

  try {
    await kvs.set(key, remindedAt, { keyPolicy: 'FAIL_IF_EXISTS' });
  } catch {
    // The store refused the write. The key may be there already — the
    // platform refuses a write to a key that is there — or the store may be
    // unreachable. Both are answered by reading it back.
    const current = await readStaleReminder(repoUuid, id);
    if (current.kind === 'found') return false;
    throw new KvsStoreError('the reminder was not written', 'store-refused');
  }
  const current = await readStaleReminder(repoUuid, id);
  if (current.kind === 'found') {
    // Somebody else claimed it first, or the install ignored the policy.
    return current.remindedAt === remindedAt;
  }
  // The claim could not be read back, so it cannot be said to be held: the
  // caller must not go on to speak for a reminder that may not be there.
  throw new KvsStoreError('the reminder was not written', 'store-refused');
}

/** What a write of the "behind main" state did. */
export type OutdatedWrite =
  /** The state was written: the pull request is behind `main` now. */
  | { kind: 'written' }
  /** The state already said so: nothing was written. */
  | { kind: 'unchanged' }
  /** Nothing is stored for this pull request, so there was nothing to move. */
  | { kind: 'missing' }
  /** Something is stored, but it is not the shape this module writes. */
  | { kind: 'unreadable'; reason: string };

/**
 * Move the state of a pull request to "behind `main`".
 *
 * The state that is there is kept — the commit it was reached at, what was
 * found, who it would be assigned to — and only the status and the moment
 * the decision was reached change. A pull request nobody checked has no
 * state to move, and that is said rather than written: a pull request that
 * was never checked must not look like one that was checked and found to be
 * behind `main`.
 *
 * @param scope the scope of the write
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param now the moment the pull request was found to be behind `main`
 * @returns what the write did
 */
export async function markOutdatedWithMain(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  now: number = Date.now(),
): Promise<OutdatedWrite> {
  requireWriteScope(scope);
  const current = await readPrState(repoUuid, prId);
  if (current.kind === 'missing') return { kind: 'missing' };
  if (current.kind === 'unreadable') {
    return { kind: 'unreadable', reason: current.reason };
  }
  if (current.kind === 'unavailable') {
    return { kind: 'unreadable', reason: current.reason };
  }
  if (current.state.status === 'OUTDATED_WITH_MAIN') return { kind: 'unchanged' };
  const at = requireMoment(now);
  await savePrState(scope, repoUuid, prId, {
    ...current.state,
    status: 'OUTDATED_WITH_MAIN',
    decidedAt: new Date(at).toISOString(),
  });
  return { kind: 'written' };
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
  const merged = mergeAddress(bounded.state, current.kind === 'found' ? current.state : null);
  if (current.kind === 'found' && sameDecision(current.state, merged) && sameAddress(current.state, merged)) {
    return { written: false, droppedFindings: 0, droppedLines: 0, truncatedValues: 0 };
  }
  await setValue(prStateKey(repoUuid, prId), merged);
  return {
    written: true,
    droppedFindings: bounded.droppedFindings,
    droppedLines: bounded.droppedLines,
    truncatedValues: bounded.truncatedValues,
  };
}

/**
 * The state that is written, with the address it keeps.
 *
 * A write that carries no address keeps the address that is stored: the
 * address says where the repository is, and a decision that is written
 * without it — by the lead, by the radar, by anything that decides rather
 * than checks — does not make the repository any less findable. A write that
 * carries an address replaces the stored one: the platform answered with it,
 * and the platform is the truth about where a repository is.
 *
 * @param state the state that is being written
 * @param current the state that is stored, when there is one
 * @returns the state that is written
 */
function mergeAddress(state: PrState, current: PrState | null): PrState {
  if (current === null) return state;
  const address: RepositoryAddress = {};
  const fields: [keyof RepositoryAddress, string | undefined][] = [
    ['workspace', state.workspace ?? current.workspace],
    ['slug', state.slug ?? current.slug],
    ['root', state.root ?? current.root],
  ];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    address[field] = value;
  }
  return { ...state, ...address };
}

/** Whether two states carry the same address. */
function sameAddress(left: RepositoryAddress, right: RepositoryAddress): boolean {
  return (
    left.workspace === right.workspace &&
    left.slug === right.slug &&
    left.root === right.root
  );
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
    // A **press** does not come here: it ignores the whole clock of the last
    // run, and the cache of the audit is asked before the model — so a press
    // of a diff that was already answered is still answered for free.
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
  // The press and the event take the claim the same way: the press differs
  // in the cooldown it ignores, and in nothing else.
  const taken = await takeTheClaim(
    claimKey,
    claim,
    now,
    Math.max(cooldown, MIN_CLAIM_HOLD_MS),
    takeoverKeyFor,
  );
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
 * The brief of a pull request, as it read when the pull request was opened.
 *
 * The snapshot is what the drift is measured against: the criteria of the
 * ticket as they were when the pull request was opened, and the digest that
 * tells one brief from another.
 */
export interface BriefAtOpen {
  /** The digest of the criteria of the brief. */
  digest: string;
  /** The acceptance criteria, as they read when the pull request was opened. */
  criteria: string[];
  /** When the brief was compiled, as the envelope of the brief carried it. */
  compiledAt: string | null;
}

/**
 * What the store knows about the brief of a pull request at its open.
 *
 * A snapshot that cannot be read is not a snapshot that is not there: the
 * first hides a brief, the second says that there is none, and the two are
 * different things to a caller.
 */
export type BriefAtOpenRead =
  /** The snapshot was read. */
  | { kind: 'found'; brief: BriefAtOpen }
  /** There is no snapshot. */
  | { kind: 'missing' }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string }
  /** The snapshot is there and could not be read. */
  | { kind: 'unreadable'; reason: string };

/**
 * What the store knows about the changed files of a pull request.
 */
export type DiffstatRead =
  /** The list was read. */
  | { kind: 'found'; files: ChangedFile[] }
  /** There is no list. */
  | { kind: 'missing' }
  /** The store could not be reached. */
  | { kind: 'unavailable'; reason: string }
  /** The list is there and could not be read. */
  | { kind: 'unreadable'; reason: string };

/**
 * Read the brief a pull request carried when it was opened.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the snapshot, or what could not be told about it
 */
export async function readBriefAtOpen(
  repoUuid: string,
  prId: number | string,
): Promise<BriefAtOpenRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prBriefAtOpenKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  const brief = parseBriefAtOpen(stored);
  if (brief === null) {
    return {
      kind: 'unreadable',
      reason: 'the stored brief at open is not the shape this module writes',
    };
  }
  return { kind: 'found', brief };
}

/**
 * Store the brief a pull request carried when it was opened.
 *
 * The snapshot is written **once**: the first check that sees a brief keeps
 * it, and a later check never overwrites it — the snapshot is the brief as
 * it read when the pull request was opened, and a brief that is pasted
 * later is not that.
 *
 * @param scope the scope the write happens under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param brief the brief as it read when the pull request was opened
 * @returns what the write did
 */
export async function writeBriefAtOpen(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  brief: BriefAtOpen,
): Promise<CacheWrite> {
  requireWriteScope(scope);
  const current = await readBriefAtOpen(repoUuid, prId);
  if (current.kind === 'found') {
    // The first check that saw a brief kept it: a second one does not get
    // to say what the brief read when the pull request was opened.
    return { expiryScheduled: true };
  }
  await setValue(prBriefAtOpenKey(repoUuid, prId), brief);
  return { expiryScheduled: true };
}

/**
 * Read the hash of the diff a pull request was last read at.
 *
 * The hash is the key the reading guide is cached under, and it is written
 * by whoever read the diff last: the check that ran the model, or the Lead
 * who asked for a reading guide.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the hash, or `null` when there is none
 */
export async function readLastDiffHash(
  repoUuid: string,
  prId: number | string,
): Promise<string | null> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prLastDiffHashKey(repoUuid, prId));
  } catch {
    // The store could not answer: there is no hash to be had, and the
    // caller says that it does not know one.
    return null;
  }
  if (typeof stored !== 'string' || stored.length === 0) return null;
  return stored;
}

/**
 * Write the hash of the diff a pull request was last read at.
 *
 * @param scope the scope the write happens under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param diffHash the hash of the filtered diff
 * @returns what the write did
 */
export async function writeLastDiffHash(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  diffHash: string,
): Promise<CacheWrite> {
  requireWriteScope(scope);
  await setValue(prLastDiffHashKey(repoUuid, prId), diffHash);
  return { expiryScheduled: true };
}

/**
 * Read the changed files of a pull request, with the churn of each.
 *
 * The list is what the check wrote: the files the pull request changed and
 * how much of each the change touched. It is what the risk ranking reads
 * when it has to rank a diff without reading the diff.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @returns the files, or what could not be told about them
 */
export async function readPrDiffstat(
  repoUuid: string,
  prId: number | string,
): Promise<DiffstatRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(prDiffstatKey(repoUuid, prId));
  } catch (error) {
    return { kind: 'unavailable', reason: messageOf(error) };
  }
  if (stored === undefined || stored === null) {
    return { kind: 'missing' };
  }
  const files = parseDiffstat(stored);
  if (files === null) {
    return {
      kind: 'unreadable',
      reason: 'the stored file list is not the shape this module writes',
    };
  }
  return { kind: 'found', files };
}

/**
 * Store the changed files of a pull request, with the churn of each.
 *
 * The write is skipped when the stored list says the same thing: the files
 * of a pull request do not change from one push to the next when the push
 * touches nothing.
 *
 * @param scope the scope the write happens under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param files the files the pull request changed, with their churn
 * @returns what the write did
 */
export async function savePrDiffstat(
  scope: WriteScope,
  repoUuid: string,
  prId: number | string,
  files: readonly ChangedFile[],
): Promise<CacheWrite> {
  requireWriteScope(scope);
  const bounded = boundDiffstat(files);
  const current = await readPrDiffstat(repoUuid, prId);
  if (current.kind === 'found' && sameDiffstat(current.files, bounded)) {
    return { expiryScheduled: true };
  }
  await setValue(prDiffstatKey(repoUuid, prId), bounded);
  return { expiryScheduled: true };
}

/**
 * The stored shape of a brief at open, when it is the right shape.
 *
 * @param stored the value the store held
 * @returns the brief, or `null` when the value is not one
 */
function parseBriefAtOpen(stored: unknown): BriefAtOpen | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const candidate = stored as { digest?: unknown; criteria?: unknown; compiledAt?: unknown };
  if (typeof candidate.digest !== 'string' || candidate.digest.length === 0) return null;
  if (!Array.isArray(candidate.criteria)) return null;
  const criteria: string[] = [];
  for (const criterion of candidate.criteria) {
    if (typeof criterion !== 'string') return null;
    criteria.push(criterion);
  }
  const compiledAt = candidate.compiledAt;
  if (compiledAt !== null && typeof compiledAt !== 'string') return null;
  return { digest: candidate.digest, criteria, compiledAt };
}

/**
 * The stored shape of a list of changed files, when it is the right shape.
 *
 * @param stored the value the store held
 * @returns the files, or `null` when the value is not one
 */
function parseDiffstat(stored: unknown): ChangedFile[] | null {
  if (!Array.isArray(stored)) return null;
  const files: ChangedFile[] = [];
  for (const entry of stored) {
    if (!isChangedFile(entry)) return null;
    files.push({
      path: entry.path,
      status: entry.status,
      linesAdded: entry.linesAdded,
      linesRemoved: entry.linesRemoved,
    });
  }
  return files;
}

/**
 * Bounds a list of changed files, in count and in bytes.
 *
 * @param files the files the pull request changed
 * @returns the files that are kept
 */
function boundDiffstat(files: readonly ChangedFile[]): ChangedFile[] {
  const kept = files.slice(0, MAX_PR_FILES);
  const bounded: ChangedFile[] = [];
  for (const file of kept) {
    const cut = truncateBytes(file.path, MAX_PATH_BYTES);
    bounded.push({
      path: cut.text,
      status: file.status,
      linesAdded: file.linesAdded,
      linesRemoved: file.linesRemoved,
    });
  }
  return bounded;
}

/**
 * Whether two lists of changed files say the same thing.
 *
 * @param left the first list
 * @param right the second list
 * @returns whether the two lists are the same
 */
function sameDiffstat(left: readonly ChangedFile[], right: readonly ChangedFile[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((file, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      file.path === other.path &&
      file.status === other.status &&
      file.linesAdded === other.linesAdded &&
      file.linesRemoved === other.linesRemoved
    );
  });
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
  const listing = await listOpenPrKeys();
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
 * The entry carries the **address** of the repository when the caller knows
 * it: a watcher that runs later — the sweep of the stale pull requests, the
 * radar of the overlap — holds the uuid of the repository and nothing else,
 * and the platform answers a repository under its workspace and its slug and
 * never under the repository alone.
 *
 * Returns whether the platform will expire the entry on its own.
 */
export async function upsertOpenPr(
  scope: EventScope,
  repoUuid: string,
  prId: number | string,
  now: number = Date.now(),
  address?: RepositoryAddress,
): Promise<boolean> {
  requireEventScope(scope);
  const id = normalizePrId(prId);
  const at = requireMoment(now);
  const bare = unwrapUuid(repoUuid);
  const key = openPrKey(repoUuid, id);
  // The list of the keys is written **first**: a list that names a key that
  // is not there yet loses nothing — the read skips a key that is gone —
  // while an entry that is not in the list is a pull request nobody can
  // see on an install where the platform cannot list the keys. The two go
  // together for the same reason: a list that cannot be read is a list that
  // cannot be written, and the entry is not written either, because an
  // entry that is not in the list is an entry nobody can see.
  await updateOpenPrManifest(key, null);
  return setWithTtl(
    key,
    {
      repoUuid: bare,
      prId: id,
      updatedAt: new Date(at).toISOString(),
      ...boundedAddress(address ?? {}),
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
  const key = openPrKey(repoUuid, normalizePrId(prId));
  await updateOpenPrManifest(null, key);
  await kvs.delete(key);
}

/**
 * The keys of the index of the open pull requests.
 *
 * The query API is asked first: where it works, it is the whole truth, and
 * the list this module keeps is only the fallback for the installs where it
 * does not.
 *
 * The fallback is the list of the keys the module wrote itself. It is the
 * whole truth of the index there, because the module is the only writer of
 * the keys under the prefix of the index — but only once the list has been
 * written: an install where the list is missing has no list to read, and an
 * index that cannot be read is reported as such rather than as empty.
 */
async function listOpenPrKeys(): Promise<{ keys: string[]; complete: boolean }> {
  try {
    return { keys: await queryKeys(OPEN_PR_KEY_PREFIX), complete: true };
  } catch {
    const manifest = await readOpenPrManifest();
    if (manifest.status !== 'read') {
      return { keys: [], complete: false };
    }
    return { keys: manifest.keys, complete: true };
  }
}

/**
 * The list of the keys of the index, as it was read.
 *
 * A list that is **not there** and a list that **cannot be read** are told
 * apart: the first is a list to create, the second is a list that cannot be
 * written — and a list that cannot be written is left as it is, because
 * building a new list on an unreadable one drops every key it holds.
 *
 * A list that is there but is not the shape this module writes is a list
 * that cannot be used, and a list that cannot be used is a list that cannot
 * be written.
 */
type OpenPrManifestRead =
  | { status: 'read'; keys: string[] }
  | { status: 'missing' }
  | { status: 'unreadable' };

/** The list of the keys of the index, as it was read. */
async function readOpenPrManifest(): Promise<OpenPrManifestRead> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(OPEN_PR_MANIFEST_KEY);
  } catch {
    return { status: 'unreadable' };
  }
  if (stored === undefined || stored === null) {
    return { status: 'missing' };
  }
  if (typeof stored !== 'object' || stored === null) {
    return { status: 'unreadable' };
  }
  const keys = (stored as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) {
    return { status: 'unreadable' };
  }
  if (!keys.every((key) => typeof key === 'string')) {
    return { status: 'unreadable' };
  }
  return { status: 'read', keys: keys as string[] };
}

/**
 * Change the list of the keys of the index.
 *
 * The list is read, changed and written back, and the write is **checked**:
 * the list is read once more, and a change that is not there is written
 * again. Two events that run in the same instant can each write the list
 * they read, and one of them can lose the other's pull request; the check is
 * what catches that and repairs it.
 *
 * A change that is already there is not written: the list is written when it
 * changes and never otherwise.
 *
 * A list that **cannot be read** is not changed: the write is refused and
 * reported, and the list is left as it is. Building a new list on a list
 * that could not be read would drop every key it holds — every other open
 * pull request would leave the index — and the check of the write would not
 * see it, because the list it reads back is the one it has just written.
 * A list that is **not there** is a list to create.
 *
 * The list is written with the **same expiry as the entry it names** (30
 * days), so the whole index expires together: a list that outlives the
 * entries it holds goes on naming pull requests that are no longer open, and
 * an entry that outlives the list is an entry nobody can see on an install
 * where the platform cannot list the keys.
 *
 * @param add the key to add, when one is added
 * @param remove the key to drop, when one is dropped
 */
async function updateOpenPrManifest(add: string | null, remove: string | null): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MANIFEST_ATTEMPTS; attempt += 1) {
    try {
      const current = await readOpenPrManifest();
      if (current.status === 'unreadable') {
        // A list that cannot be read is a list that cannot be written: the
        // write is refused, and the list is left as it is. The read is
        // tried again — a store that cannot be reached for a moment may be
        // reached for the next one — but it is never written blind.
        lastError = new Error('the list of the open pull requests could not be read');
        continue;
      }
      const keys = current.status === 'missing' ? [] : current.keys;
      const next = nextManifestKeys(keys, add, remove);
      if (sameManifestKeys(keys, next)) {
        return;
      }
      await setWithTtl(OPEN_PR_MANIFEST_KEY, { keys: next }, OPEN_PR_TTL_DAYS);
      const confirmed = await readOpenPrManifest();
      if (
        confirmed.status === 'read' &&
        holdsEveryKey(confirmed.keys, next) &&
        holdsNoKey(confirmed.keys, remove)
      ) {
        return;
      }
      lastError = new Error('the list that was written was not the list that was read back');
    } catch (error) {
      lastError = error;
    }
  }
  throw new KvsStoreError(
    `the list of the open pull requests could not be written (${messageOf(lastError)})`,
    'store-refused',
  );
}

/**
 * The list with one key added and one key dropped.
 *
 * @param current the list as it is now
 * @param add the key to add, when one is added
 * @param remove the key to drop, when one is dropped
 * @returns the list as it should be
 */
function nextManifestKeys(current: string[], add: string | null, remove: string | null): string[] {
  const keys = remove === null ? [...current] : current.filter((key) => key !== remove);
  if (add !== null && !keys.includes(add)) {
    keys.push(add);
  }
  return keys;
}

/**
 * Whether two lists hold the same keys.
 *
 * @param left one list
 * @param right the other list
 * @returns whether the two hold the same keys
 */
function sameManifestKeys(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((key) => right.includes(key));
}

/**
 * Whether a list holds every key of another list.
 *
 * @param held the list that was read back
 * @param wanted the keys the list should hold
 * @returns whether every wanted key is there
 */
function holdsEveryKey(held: string[], wanted: string[]): boolean {
  return wanted.every((key) => held.includes(key));
}

/**
 * Whether a list still holds a key that was to be dropped.
 *
 * A list that holds the key that was dropped has not changed, whatever the
 * write said: a key that was dropped and is still there is a key that goes
 * on naming a pull request that is no longer open.
 *
 * @param held the list that was read back
 * @param dropped the key that was to be dropped, when one was
 * @returns whether the key is still there
 */
function holdsNoKey(held: string[], dropped: string | null): boolean {
  return dropped === null || !held.includes(dropped);
}

/**
 * What the Watch module knows about the list of the open pull requests.
 *
 * The state is written by the hourly sweep — the one thing that reads the
 * whole list on a schedule — and it is read by the panel, which is where a
 * person looks. A list that could not be read whole is a fact about the
 * whole installation, not about one pull request, and it has to be said
 * somewhere a person reads.
 */
export interface OpenPrIndexState {
  /** When the state was written. */
  at: string;
  /** Whether the list could be read whole. */
  complete: boolean;
  /** Why the list could not be read whole, when it could not. */
  reason: string | null;
}

/**
 * Write what the Watch module knows about the list of the open pull requests.
 *
 * Only the hourly sweep writes it: it reads the whole list on its schedule,
 * and it says what it could not read. A person asking in the panel does not
 * write it — the panel reads it. The scope that is handed over is refused
 * unless it is the scope of the sweep.
 *
 * The state is written with the **same expiry as the index it describes**
 * (30 days), so a state cannot outlive the list it is a statement about.
 *
 * @param scope the scope the write happens under
 * @param complete whether the list could be read whole
 * @param reason why the list could not be read whole, when it could not
 * @param now the moment the state was written
 */
export async function writeOpenPrIndexState(
  scope: ScheduledScope,
  complete: boolean,
  reason: string | null,
  now: number = Date.now(),
): Promise<void> {
  requireScheduledScope(scope);
  const at = requireMoment(now);
  await setWithTtl(
    OPEN_PR_STATE_KEY,
    {
      at: new Date(at).toISOString(),
      complete,
      reason,
    },
    OPEN_PR_TTL_DAYS,
  );
}

/**
 * Read what the Watch module knows about the list of the open pull requests.
 *
 * `null` when the state is not there or could not be read: a state that
 * cannot be read is no state, and the panel then says nothing about the
 * Watch module rather than something it does not know.
 *
 * @returns the state, or `null` when there is none to read
 */
export async function readOpenPrIndexState(): Promise<OpenPrIndexState | null> {
  let stored: unknown;
  try {
    stored = await kvs.get<unknown>(OPEN_PR_STATE_KEY);
  } catch {
    return null;
  }
  if (typeof stored !== 'object' || stored === null) {
    return null;
  }
  const candidate = stored as { at?: unknown; complete?: unknown; reason?: unknown };
  if (typeof candidate.at !== 'string' || typeof candidate.complete !== 'boolean') {
    return null;
  }
  const reason = candidate.reason;
  return {
    at: candidate.at,
    complete: candidate.complete,
    reason: typeof reason === 'string' ? reason : null,
  };
}

/**
 * Remove everything the app stored for one pull request.
 *
 * Every key under the pull request's prefix goes — including a key this
 * module did not write, because a pull request that was merged must leave
 * nothing behind that the merge check could still read. The pull request is
 * also dropped from the open index, so the stale-PR watchdog stops watching
 * it, and it is dropped from the list of the keys of the index, so that the
 * list does not go on naming a pull request that is no longer open.
 *
 * When the install has no query API, only the keys this module writes are
 * looked at, and the result says so: a key another part of the app wrote
 * under the same prefix may have survived without being seen.
 *
 * The keys are deleted first and the index afterwards. A delete that fails
 * does not stop the cleanup: the failure is reported in the result, and the
 * index entry still goes, because a merged pull request must not go on
 * being watched. The list of the keys is changed last, and a list that could
 * not be changed is reported the same way: the pull request is named as a
 * survivor, because the list still names it. The keys are looked at once more
 * when the cleanup is done, so a key that survived is named in the result
 * rather than left quietly behind.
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
    prDiffstatKey(repoUuid, id),
    prBriefAtOpenKey(repoUuid, id),
    prLastDiffHashKey(repoUuid, id),
    prLastLlmRunAtKey(repoUuid, id),
    prClaimKey(repoUuid, id),
    prStaleReminderKey(repoUuid, id),
    prOverlapCommentKey(repoUuid, id),
    prOverlapClaimKey(repoUuid, id),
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

  // The index names the pull request in two places: the key of its entry and
  // the list of the keys of the index. The entry is deleted first, so that a
  // pull request that was closed stops being watched even when the list
  // cannot be written; the list is changed afterwards, so that it does not go
  // on naming a pull request that is no longer open — a list that only grows
  // is a list nobody can read. A list that could not be changed is reported by
  // naming the pull request as a survivor: the list still names it.
  try {
    await updateOpenPrManifest(null, membership);
  } catch {
    survivors.add(membership);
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
    workspace?: unknown;
    slug?: unknown;
    root?: unknown;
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
    ...addressOfStored(candidate),
  };
}

/**
 * The address of a stored value, when it carries one.
 *
 * A field of the address that is not a text is **ignored** rather than
 * refused: the address says where the repository is, and a decision that was
 * reached is still a decision that was reached when the address beside it is
 * not a text. The address is lost, and the decision is not.
 *
 * @param stored the value that was read
 * @returns the address it carries
 */
function addressOfStored(stored: {
  workspace?: unknown;
  slug?: unknown;
  root?: unknown;
}): RepositoryAddress {
  const address: RepositoryAddress = {};
  const fields: [keyof RepositoryAddress, unknown][] = [
    ['workspace', stored.workspace],
    ['slug', stored.slug],
    ['root', stored.root],
  ];
  for (const [field, value] of fields) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    address[field] = trimmed;
  }
  return address;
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
    ...boundedAddress(state),
  };
  return {
    state: bounded,
    droppedFindings: Math.max(0, state.failures.length - kept.length),
    droppedLines,
    truncatedValues,
  };
}

/**
 * The address of a state, bounded.
 *
 * The address is short — a workspace, a slug and a path — and it is cut
 * down anyway: the store is a place for the app's own words, and a value
 * that does not fit is a value that is not written.
 *
 * @param state the state that is being bounded
 * @returns the address of the state, bounded
 */
function boundedAddress(state: RepositoryAddress): RepositoryAddress {
  const address: RepositoryAddress = {};
  const fields: [keyof RepositoryAddress, string | undefined][] = [
    ['workspace', state.workspace],
    ['slug', state.slug],
    ['root', state.root],
  ];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    const cut = truncateBytes(value, MAX_ADDRESS_BYTES);
    address[field] = cut.text;
  }
  return address;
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

/** The outcome of trying to take the claim. */
type ClaimOutcome =
  /** The claim is ours. */
  | { outcome: 'taken' }
  /** Somebody else holds a claim that is still warm. */
  | { outcome: 'other'; other: LlmRun; retryAfterMs: number }
  /** The store could not be reached. */
  | { outcome: 'unavailable' };

/**
 * Take the claim of the model.
 *
 * A press and an event take the claim the **same way**: the claim that is
 * there is read first, and a claim that is **warm** belongs to a run that is
 * asking the model right now — it is never taken away from it, and the
 * caller is told that the run is held. A claim that has gone **cold** is
 * taken over, and the takeover is **arbitrated** under a key of its own,
 * taken with the platform's "fail if the key is there" policy: two callers
 * that read the same cold claim in the same instant do not both take it
 * over — one of them takes it over, and the other is told that the run is
 * held.
 *
 * Every write of the claim is the **atomic** one when the claim was not
 * there when it was read: two callers that arrive in the same instant may
 * both read an absent key, and only one of them may write it. A claim that
 * was there and has gone cold is overwritten instead — nobody is holding it.
 *
 * The claim is read **again** after the arbitration: a caller that took over
 * a cold claim must not land on a claim that another caller took in the
 * meantime, and a warm claim that appeared in the meantime is held rather
 * than overwritten. That is the same rule for a press and for an event, and
 * a press that took the claim of an absent key is never run over by an event
 * that read the key before it was taken.
 *
 * @param key the key of the claim
 * @param record the claim to take
 * @param now the moment to judge from
 * @param holdMs how long a claim is held before it goes cold
 * @param takeoverKeyFor the key that arbitrates the takeover of a cold claim
 * @returns what happened to the claim
 */
async function takeTheClaim(
  key: string,
  record: LlmRun,
  now: number,
  holdMs: number,
  takeoverKeyFor: (coldClaimId: string) => string,
): Promise<ClaimOutcome> {
  /** The keys of the takeovers this caller took, to release them if it cannot write the claim. */
  const takeovers: string[] = [];
  let before = await readClaim(key);
  if (before.kind === 'unreadable') {
    // The claim could not be read: this caller does not know whether a run is
    // holding one, and it may not take a claim it could not see. Two runs
    // asking the model at once spend two credits for one answer.
    return { outcome: 'unavailable' };
  }
  if (before.kind === 'found') {
    const other = parseLlmRun(before.value);
    if (other !== null && other.id === record.id) {
      // Our own claim is there: the answer of the write was lost.
      return { outcome: 'taken' };
    }
    if (other !== null) {
      const age = Math.max(0, now - other.at);
      if (age < holdMs) {
        // The claim is in flight: it belongs to a run that is asking the
        // model right now.
        return { outcome: 'other', other, retryAfterMs: holdMs - age };
      }
    }
    // The claim has gone cold, or what is there is not a claim at all:
    // nobody is holding it, and the takeover is arbitrated so that two
    // callers that read the same cold claim do not both take it over.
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
    takeovers.push(arbitrated.key);
    // The claim may have changed while the takeover was arbitrated: a run
    // that took the claim over in the meantime holds a claim of its own, and
    // this caller does not take that one away.
    before = await readClaim(key);
    if (before.kind === 'unreadable') {
      await releaseTakeovers(takeovers, record);
      return { outcome: 'unavailable' };
    }
    if (before.kind === 'found') {
      const holder = parseLlmRun(before.value);
      if (holder !== null && holder.id !== (other?.id ?? null)) {
        const holderAge = Math.max(0, now - holder.at);
        if (holderAge < holdMs) {
          // The claim that is there is warm: it belongs to a run that is
          // asking the model right now.
          await releaseTakeovers(takeovers, record);
          return { outcome: 'other', other: holder, retryAfterMs: holdMs - holderAge };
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
          await releaseTakeovers(takeovers, record);
          return second;
        }
        takeovers.push(second.key);
      }
    }
  }
  try {
    // A claim that is **not there** is taken with the policy that fails when
    // the key is there: two callers that arrive in the same instant may both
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
      // not write. The takeover that was arbitrated is released: this run is
      // not taking the cold claim over any more, and the pull request may
      // not be told that a run just ran for a whole hold.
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
    await releaseTakeovers(takeovers, record);
    return { outcome: 'unavailable' };
  }
  const mine = parseLlmRun(stored.value);
  if (mine !== null && mine.id === record.id) {
    return { outcome: 'taken' };
  }
  if (mine === null) {
    await releaseTakeovers(takeovers, record);
    return { outcome: 'unavailable' };
  }
  // The claim that is stored is not ours: another caller took it over, and
  // this one is told that the run is held.
  await releaseTakeovers(takeovers, record);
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
 * that a store that cannot be trusted starts the chain again instead of
 * looping — and the takeovers that went cold are never a lock-out for good.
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
        // trusted may have. The chain starts **again** under a key of its
        // own: the takeovers that went cold belong to presses that are
        // gone, and they may not lock the pull request out of the model for
        // good. The key is fresh — nobody has written it — so the step is
        // still one atomic step, and the chain cannot circle.
        return arbitrateTakeover(
          takeoverKeyFor(`${other.id}#reset`),
          record,
          now,
          holdMs,
          takeoverKeyFor,
          0,
        );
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
 * Write a value that must expire on its own, or not at all.
 *
 * A platform that refuses the expiry option would keep the value for ever,
 * which is not the life the app promises. The value is written without the
 * expiry only to find out that it was the expiry that was refused — and is
 * then taken back out, and the caller is told that the platform refused it.
 *
 * @param key the key of the value
 * @param value the value
 * @param days how long the value is to be kept
 * @returns nothing
 */
async function setWithRequiredTtl<T>(key: string, value: T, days: number): Promise<void> {
  try {
    await kvs.set(key, value, { ttl: { value: Math.max(1, days), unit: 'DAYS' } });
    return;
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
    // The value is there, but it would not expire on its own: it is taken
    // back out, because a record that outlives the life the app promises is
    // worse than a refusal to carry the request out.
    await deleteQuietly(key);
    throw new KvsStoreError(
      `the store would not keep the value for the ${days} days it promises`,
      'expiry-refused',
    );
  }
}

/**
 * Delete a key, and say nothing when the store refuses it.
 *
 * The caller of this helper has already failed, and the failure it has to
 * report is the one it is reporting anyway.
 *
 * @param key the key of the value
 * @returns nothing
 */
async function deleteQuietly(key: string): Promise<void> {
  try {
    await kvs.delete(key);
  } catch (error) {
    // The value stays where it is: the caller is told about the refusal of
    // the expiry, and the log names the value that outlives its promise.
    console.warn(`pranata: the key ${key} could not be taken back out: ${messageOf(error)}`);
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
  const candidate = stored as {
    repoUuid?: unknown;
    prId?: unknown;
    updatedAt?: unknown;
    workspace?: unknown;
    slug?: unknown;
    root?: unknown;
  };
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
    ...addressOfStored(candidate),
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
    return { keys: await queryKeys(prefix), complete: true };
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
 * The keys that begin with a prefix, as the platform lists them.
 *
 * The query API is not available on every install, so this throws there: the
 * caller decides what to do when the platform cannot list the keys.
 *
 * @param prefix the prefix the keys begin with
 * @returns the keys
 */
async function queryKeys(prefix: string): Promise<string[]> {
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
  return keys;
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
  for (const field of ['workspace', 'slug', 'root'] as const) {
    const value = state[field];
    if (value !== undefined && typeof value !== 'string') {
      throw new KvsStoreError(`the ${field} of the repository is not text`, 'bad-state');
    }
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

/**
 * Refuse a write that does not come from the hourly sweep.
 *
 * The scope of the sweep is held apart from the scopes of an event and of a
 * person, so a scope that was written by hand — or one that was handed out
 * for an event — cannot open this write.
 */
function requireScheduledScope(scope: unknown): void {
  if (
    typeof scope !== 'object' ||
    scope === null ||
    !issuedScheduledScopes.has(scope) ||
    (scope as ScheduledScope).kind !== 'scheduled'
  ) {
    throw new KvsStoreError(
      'This write belongs to the hourly sweep, not to an event or a person asking.',
      'not-a-scheduled-scope',
    );
  }
}

/**
 * Refuse a write that does not come from the proposal of a forgetting.
 *
 * The scope of a proposal is held apart from the scopes of an event, of an
 * action and of a press, so a scope that was written by hand — or one that
 * was handed out for a confirmation — cannot open this write.
 */
function requireProposalScope(scope: unknown): void {
  if (
    typeof scope !== 'object' ||
    scope === null ||
    !issuedProposalScopes.has(scope) ||
    (scope as ProposalScope).kind !== 'proposal'
  ) {
    throw new KvsStoreError(
      'This write belongs to the proposal of a forgetting, not to a confirmation.',
      'no-scope',
    );
  }
}
