/**
 * The MCP tools of Pranata.
 *
 * Three tools, one job each: they tell a caller **what the app already
 * decided** about a pull request, in a shape that fits in a prompt. The
 * rules, in one place:
 *
 * - **The tools read. They never write, never run a model and never spend a
 *   credit.** Every answer comes out of the store the check wrote (the state
 *   of the pull request, the cached verdict of the last model run, the
 *   cached reading guide) or out of the app's own ownership table. A tool
 *   that had to ask the model would cost a credit, so a tool answers
 *   `cache_missing` instead of asking. The reading guide is the one answer
 *   that may be **built** rather than read: when the cache holds no guide
 *   for the diff, the tool builds one out of the risk order of the changed
 *   files, which costs nothing, and the answer says that it was built that
 *   way.
 * - **The panel is the truth about the verdict.** The outcome, the badge
 *   and the headline are the panel's own (`toPanelView`), never a second
 *   implementation of the rules.
 * - **The default answer is small.** A compact answer holds at most five
 *   findings, five gaps, five reading-guide entries and five candidates,
 *   one sentence of reason and one artifact reference. It never holds a raw
 *   diff: the diff is the thing the caller already has.
 * - **The caller can ask for more.** `detailLevel: 'full'` returns every
 *   item instead of five, and `filePath` narrows the answer to one file.
 *   The counts always carry the total of the list, so a caller can tell
 *   that a list was capped.
 * - **A failure is an object, not an exception.** Every handler returns a
 *   JSON string that holds either an answer or an error with a code, a
 *   sentence and — where one exists — the format a caller may pass to
 *   recover. A handler never throws.
 *
 * What could not be verified is written down in `src/rovo/README.md`: the
 * shape of the payload a Rovo action receives and the shape of the answer
 * it expects back are not in the SDK, so the request is read tolerantly.
 */

import type { PanelView } from '../../../../src/core/checkPanel';
import { dropReasonForPath } from '../../../../src/core/filterCleanDiff';
import { normalizePath } from '../../../../src/core/pathOrder';
import type { CheckOutcome, Degradation, PullRequestStatus } from '../../../../src/core/types';
import { unwrapUuid } from '../../../../src/core/uuid';
import {
  prStateKey,
  readAuditCache,
  readBriefAtOpen,
  readGuideCache,
  readLastDiffHash,
  readLastLlmRun,
  readPrDiffstat,
  readPrFiles,
  readPrState,
  readRepositoryAddress,
} from '../../../../src/data/kvsStore';
import type { CacheRead, LlmRunRead } from '../../../../src/data/kvsStore';
import {
  SqlDataError,
  MAX_ATTRIBUTION_ITEMS,
  modulePrefixOf,
  readBugHistory,
  readOwnershipFilesByPrKey,
  topBugAttribution,
} from '../../../../src/data/ownershipRepo';
import type { AttributionCandidate } from '../../../../src/data/ownershipRepo';
import { rankByRisk } from '../../../../src/core/riskRank';
import type { BugHistoryEntry } from '../../../../src/core/riskRank';
import { cachedAuditParser } from '../../../../src/llm/schemas';
import type { CachedAudit, PrAudit } from '../../../../src/llm/schemas';
import {
  findingSentence,
  REASON_MERGE_NOT_CHECKED,
  REASON_MERGE_STATE_UNREADABLE,
} from '../modules/check/reasons';
import { canReadPullRequest } from '../api/bitbucket';
import { repositoryRefOf } from '../api/repositoryRef';
import { toPanelView } from '../modules/check/panel';
import {
  cachedReadingGuideParser,
  deterministicReadingGuide,
  REASON_GUIDE_DETERMINISTIC,
  REASON_GUIDE_DROPPED_PATHS,
} from '../modules/decide/readingGuide';
import type { CachedReadingGuide, ReadingGuide, ReadingGuideEntry } from '../modules/decide/readingGuide';
import {
  firstMcpString,
  firstMcpValue,
  mcpJson,
  mcpMessage,
  readMcpRequest as readMcpRequestOf,
} from '../../../../src/core/mcpTool';
import type {
  McpDetailLevel as CoreMcpDetailLevel,
  McpRequestEnvelope,
  McpRequestRead as CoreMcpRequestRead,
  McpRequestVocabulary,
  McpToolError as CoreMcpToolError,
  McpToolFailure as CoreMcpToolFailure,
  McpToolResult as CoreMcpToolResult,
  McpToolSuccess as CoreMcpToolSuccess,
} from '../../../../src/core/mcpTool';

/**
 * What went wrong, in the words a caller branches on.
 *
 * - `invalid_input` — the request does not name a pull request, or
 *   `detailLevel` is not one of the two.
 * - `not_checked` — the app has not checked this pull request.
 * - `cache_missing` — the answer is not in the cache.
 * - `store_unreadable` — the store or the database could not be read.
 * - `run_failed` — something fell over that was not planned for.
 */
export type McpToolErrorCode =
  | 'invalid_input'
  | 'not_checked'
  | 'cache_missing'
  | 'store_unreadable'
  // The caller may not read this pull request — or it is not there. The two
  // are one code, because telling them apart would tell a caller whether a
  // pull request they cannot see exists.
  | 'forbidden'
  // The permission check itself could not be carried out. Not a refusal: the
  // app learned nothing about what the caller may read.
  | 'permission_unverified'
  | 'run_failed';

/** What went wrong, in the words a caller reads. */
export type McpToolError = CoreMcpToolError<McpToolErrorCode>;

/** An answer a tool gave. */
export type McpToolSuccess<T> = CoreMcpToolSuccess<T>;

/** A failure a tool gave. */
export type McpToolFailure = CoreMcpToolFailure<McpToolErrorCode>;

/** What a tool returns: an answer or a failure, never an exception. */
export type McpToolResult<T> = CoreMcpToolResult<T, McpToolErrorCode>;

/** How much of the answer the caller wants. */
export type McpDetailLevel = CoreMcpDetailLevel;

/** The request of a tool, as it was read. */
export interface McpRequest {
  /** The UUID of the repository the pull request belongs to, unwrapped. */
  readonly repoUuid: string;
  /** The number of the pull request. */
  readonly prId: number;
  /** How much of the answer the caller wants. */
  readonly detailLevel: McpDetailLevel;
  /** The one file the caller is about, when the caller names one. */
  readonly filePath: string | null;
}

/** What a read of the request found. */
export type McpRequestRead = CoreMcpRequestRead<McpRequest>;

/** One gap between the ticket and the diff. */
export interface ClearanceGap {
  /** What the gap is, in one line. */
  readonly message: string;
  /**
   * The files the gap names.
   *
   * A gap that is about an acceptance criterion names no file: the model did
   * not point at one. A gap that is about a contradiction names the files
   * that contradict it.
   */
  readonly files: string[];
}

/** Where a verdict was read from. */
export interface ClearanceArtifact {
  /** The key of the state in the store. */
  readonly ref: string;
  /** The commit the verdict was reached at. */
  readonly commitSha: string | null;
  /** When the verdict was reached. */
  readonly decidedAt: string | null;
}

/** What the app decided about a pull request. */
export interface ClearanceData {
  /** What the check concluded, in the vocabulary of the core. */
  readonly outcome: CheckOutcome;
  /** The short word that says where the pull request stands. */
  readonly badge: string;
  /** The status the state held, when it held one. */
  readonly status: PullRequestStatus | null;
  /** One sentence: where the pull request stands. */
  readonly reason: string;
  /** The things to fix, at most five in the compact answer. */
  readonly findings: string[];
  /** How many findings there are, whatever the answer holds. */
  readonly findingCount: number;
  /** The gaps between the ticket and the diff, at most five in the compact answer. */
  readonly gaps: ClearanceGap[];
  /** How many gaps there are, whatever the answer holds. */
  readonly gapCount: number;
  /** Where the verdict was read from. */
  readonly artifact: ClearanceArtifact | null;
  /** What the tool could not tell. */
  readonly degraded: Degradation[];
}

/**
 * Where the reading guide of an answer came from.
 *
 * - `cache` — the guide the model wrote, read out of the cache.
 * - `deterministic-fallback` — the guide the app built out of the risk
 *   order of the changed files, because there was no cached guide. It costs
 *   no credit, and the answer says that the model was not asked.
 */
export type ReadingGuideSource = 'cache' | 'deterministic-fallback';

/** The reading order of a pull request. */
export interface ReadingGuideData {
  /** One sentence on what to read first, and why. */
  readonly summary: string;
  /** The files to read, at most five in the compact answer. */
  readonly entries: ReadingGuideEntry[];
  /** How many entries there are, whatever the answer holds. */
  readonly entryCount: number;
  /** The paths the guide left out because the diff did not change them. */
  readonly droppedPaths: string[];
  /** Where the guide came from. */
  readonly source: ReadingGuideSource;
  /** What the tool could not tell. */
  readonly degraded: Degradation[];
}

/** One pull request that touched the same file. */
export interface ProbableCauseCandidate {
  /** The pull request, as `{repoUuid}:{prId}`. */
  readonly prKey: string;
  /** The account that wrote it. */
  readonly authorId: string;
  /** The account that reviewed it, when there was one. */
  readonly reviewerId: string | null;
  /** The tickets it carried. */
  readonly jiraKeys: string[];
  /** When it landed. */
  readonly mergedAt: string;
  /** One line about what it was for. */
  readonly summary: string;
}

/** The pull requests that touched the same files. */
export interface ProbableCauseData {
  /** The files the lookup was about. */
  readonly paths: string[];
  /** The pull requests that touched them, at most five in the compact answer. */
  readonly candidates: ProbableCauseCandidate[];
  /** How many candidates there are, whatever the answer holds. */
  readonly candidateCount: number;
  /** What the tool could not tell. */
  readonly degraded: Degradation[];
}

/** The names of the tools the MCP server exposes. */
export const MCP_TOOL_NAMES = [
  'get-pr-clearance',
  'get-reading-guide',
  'find-probable-cause',
] as const;

/** The name of one of the tools the MCP server exposes. */
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** The tool that answers what the check decided. */
export const TOOL_CLEARANCE = 'get-pr-clearance';

/** The tool that answers the reading order of a pull request. */
export const TOOL_GUIDE = 'get-reading-guide';

/** The tool that answers which pull requests touched the same files. */
export const TOOL_CAUSE = 'find-probable-cause';

/**
 * How many items the compact answer holds.
 *
 * Five of each kind of item, so that an answer fits in a prompt without
 * losing the shape of the verdict. The counts beside the lists always carry
 * the total of the list, so a caller can tell that the list was capped.
 */
export const COMPACT_LIMIT = 5;

/** The sentences the MCP tools say. */
export const REASON_MCP_NO_TARGET =
  "Couldn't check this one — the request did not name a pull request.";

export const REASON_MCP_BAD_DETAIL_LEVEL =
  "Couldn't check this one — detailLevel must be 'compact' or 'full'.";

export const REASON_MCP_GUIDE_NOT_CACHED =
  "Couldn't check this one — there is no reading guide in the cache for this pull request.";

/**
 * The sentence a tool says when the caller may not read the pull request.
 *
 * One sentence for both causes — a pull request that is not there and one the
 * caller may not see — because an answer that named the cause would tell the
 * caller whether a pull request they are not allowed to see exists.
 */
export const REASON_MCP_FORBIDDEN =
  "Couldn't check this one — this pull request is not one you can read.";

/**
 * The sentence a tool says when the permission check itself could not run.
 *
 * Not a refusal: nothing was learned about what the caller may read, and
 * saying "not one you can read" would be a claim the app cannot support.
 */
export const REASON_MCP_PERMISSION_UNVERIFIED =
  "Couldn't check this one — the app could not confirm what you may read, so it answered nothing.";

export const REASON_MCP_RUN_FAILED =
  "Couldn't check this one — the app could not answer.";

/** The reason a clearance answer carries when the gaps could not be read. */
export const REASON_MCP_GAPS_NOT_CACHED =
  "Couldn't check this one — the answer of an earlier check is no longer in the cache, so the gaps could not be read.";

/** The format a caller may pass to name a pull request. */
export const EXPECTED_MCP_TARGET =
  'repoUuid (string) and prId (integer) name the pull request.';

/** The format a caller may pass to choose how much of the answer it wants. */
export const EXPECTED_MCP_DETAIL_LEVEL = "detailLevel is 'compact' or 'full'.";

/** The format a caller may pass to recover from a cache that holds nothing. */
export const EXPECTED_MCP_GUIDE =
  'the reading guide is built by the Decide module; it is not cached for this diff yet';

/** The format a caller may pass to recover from a store that could not be read. */
export const EXPECTED_MCP_STORE = 'retry — the store could not be reached.';

/**
 * The format a caller may pass to recover from a permission nobody could check.
 *
 * It is not the store: the read that failed was the platform's, and the hint
 * says so, because a caller told to look at a store would look in the wrong
 * place.
 */
export const EXPECTED_MCP_PERMISSION =
  'retry — the app could not ask the platform what you may read.';

/** The format a caller may pass to recover from a pull request nobody checked. */
export const EXPECTED_MCP_NOT_CHECKED =
  'the pull request has to be checked by Pranata before this tool can answer.';

/**
 * Reads the request of a tool, tolerantly.
 *
 * The platform does not document the shape of the payload a Rovo action
 * receives, so the request is read the way `agent.ts` reads one: it may be
 * an object, an object under `payload`, or a JSON string of either, and
 * every field may be missing.
 *
 * A request that names no pull request is an `invalid_input` failure, and a
 * `detailLevel` that is neither of the two is an `invalid_input` failure
 * too — never a silent default, because a caller that asked for the wrong
 * thing has to be told so.
 *
 * @param input what the platform delivered
 * @returns the request, or the failure that stands in for it
 */
export function readMcpRequest(input: unknown): McpRequestRead {
  return readMcpRequestOf(input, VOCABULARY, readTarget);
}

/**
 * The sentences of this app, in its own voice.
 */
const VOCABULARY: McpRequestVocabulary = {
  noTarget: { message: REASON_MCP_NO_TARGET, expected: EXPECTED_MCP_TARGET },
  badDetailLevel: { message: REASON_MCP_BAD_DETAIL_LEVEL, expected: EXPECTED_MCP_DETAIL_LEVEL },
};

/**
 * The pull request the request names.
 *
 * @param envelope the request the platform delivered
 * @returns the pull request, or `null` when the request names none
 */
function readTarget(
  envelope: McpRequestEnvelope,
): { readonly repoUuid: string; readonly prId: number; readonly filePath: string | null } | null {
  const repoUuid = repoUuidOf(envelope.root, envelope.payload);
  const prId = prIdOf(envelope.root, envelope.payload);
  if (repoUuid === null || prId === null) return null;
  return { repoUuid, prId, filePath: filePathOf(envelope.root, envelope.payload) };
}

/**
 * Answers whether the person the tool runs for may read the pull request.
 *
 * Three tools need this and they need it identically, so it is one call: the
 * person's own read of the pull request, answered as the failure the tool
 * already has. `undefined` means the caller may read it.
 *
 * The read is addressed to the workspace of the repository when the store
 * knows it: the tool carries the uuid of the repository and nothing else,
 * and the platform answers a repository under its workspace and its slug and
 * never under the repository alone. The address is the one the check wrote
 * down for the repository — under the repository, and not under the pull
 * request: a read of the pull request's own record before the permission is
 * checked is a read of the thing the permission is about.
 *
 * @param repoUuid the repository the pull request is in
 * @param prId the pull request's number
 * @returns the failure to answer with, or `undefined` when the read may go on
 */
async function callerMayNotRead(
  repoUuid: string,
  prId: number,
): Promise<McpToolError | undefined> {
  const address = await readRepositoryAddress(repoUuid);
  const access = await canReadPullRequest(repositoryRefOf(repoUuid, address ?? {}), prId);
  if (access.ok) return undefined;

  if (access.failure.code === 'forbidden' || access.failure.code === 'not_found') {
    // One sentence for both causes: an answer that named the cause would tell
    // the caller whether a pull request they cannot see exists.
    return forbidden();
  }
  // The check itself could not be carried out. The answer says it was not
  // carried out rather than pretending the caller was refused — a platform
  // that did not answer has said nothing about this person's permission.
  return unverified();
}

/**
 * Answers what the check decided about a pull request.
 *
 * The answer is the panel's own answer — the same verdict the Bitbucket
 * pull request panel shows — with the gaps of the cached verdict of the
 * last model run beside it. A cached verdict that is not there any more is
 * not a failure: the gaps are a degradation, and the verdict still stands.
 *
 * @param input what the platform delivered
 * @returns the answer, or the failure that stands in for it
 */
export async function prClearanceResult(
  input: unknown,
): Promise<McpToolResult<ClearanceData>> {
  const tool = TOOL_CLEARANCE;
  try {
    const read = readMcpRequest(input);
    if (!read.ok) {
      return { ok: false, tool, error: read.error };
    }
    const request = read.request;

    // The caller's own permission is checked before anything is read, and the
    // check is the person's read of the pull request: the app's own read would
    // pass every time and guard nothing.
    const notAllowed = await callerMayNotRead(request.repoUuid, request.prId);
    if (notAllowed !== undefined) {
      return { ok: false, tool, error: notAllowed };
    }

    const state = await readPrState(request.repoUuid, request.prId);
    if (state.kind === 'missing') {
      return { ok: false, tool, error: notChecked() };
    }
    if (state.kind !== 'found') {
      return { ok: false, tool, error: storeUnreadable() };
    }

    const gaps = await readGapsOf(request);
    const artifact: ClearanceArtifact = {
      ref: prStateKey(request.repoUuid, request.prId),
      commitSha: state.state.commitSha,
      decidedAt: state.state.decidedAt,
    };

    return {
      ok: true,
      tool,
      data: clearanceDataOf({
        view: toPanelView(state),
        gaps: gaps.gaps,
        artifact,
        degraded: gaps.degraded,
        detailLevel: request.detailLevel,
        filePath: request.filePath,
      }),
    };
  } catch (error) {
    console.warn(`pranata: the mcp clearance tool fell over: ${mcpMessage(error)}`);
    return { ok: false, tool, error: runFailed() };
  }
}

/**
 * Answers the reading order of a pull request.
 *
 * The guide is read out of the cache the Decide module writes. This tool
 * does not run the model and does not write the cache.
 *
 * When the cache holds no guide for the diff, the answer is **built out of
 * the risk order** of the changed files: the same deterministic ranking the
 * model would have been given, without the model and without a credit. The
 * answer says that it was built that way, so that a caller never reads a
 * machine-written order as the words of the model.
 *
 * @param input what the platform delivered
 * @returns the answer, or the failure that stands in for it
 */
export async function readingGuideResult(
  input: unknown,
): Promise<McpToolResult<ReadingGuideData>> {
  const tool = TOOL_GUIDE;
  try {
    const read = readMcpRequest(input);
    if (!read.ok) {
      return { ok: false, tool, error: read.error };
    }
    const request = read.request;

    // The guide is the module's reading of this pull request's diff, so the
    // caller has to be able to read the pull request before it is answered.
    const notAllowed = await callerMayNotRead(request.repoUuid, request.prId);
    if (notAllowed !== undefined) {
      return { ok: false, tool, error: notAllowed };
    }

    const diffHash = await diffHashOf(request);
    if (diffHash !== null) {
      let cached: CacheRead<CachedReadingGuide>;
      try {
        cached = await readGuideCache(diffHash, cachedReadingGuideParser);
      } catch (error) {
        console.warn(`pranata: the mcp reading guide could not read the cache: ${mcpMessage(error)}`);
        return { ok: false, tool, error: storeUnreadable() };
      }
      if (cached.kind === 'hit') {
        return {
          ok: true,
          tool,
          data: readingGuideDataOf({
            guide: cached.value.guide,
            droppedPaths: cached.value.droppedPaths,
            detailLevel: request.detailLevel,
            filePath: request.filePath,
            source: 'cache',
          }),
        };
      }
    }

    // There is no cached guide for this diff: the answer is the risk order
    // of the changed files, which costs nothing and is the same order the
    // model would have been given.
    const fallback = await deterministicGuideOf(request);
    if (fallback.kind === 'unavailable') {
      console.warn(`pranata: the mcp reading guide could not read the store: ${fallback.reason}`);
      return { ok: false, tool, error: storeUnreadable() };
    }
    if (fallback.kind === 'missing') {
      return { ok: false, tool, error: guideNotCached() };
    }

    return {
      ok: true,
      tool,
      data: readingGuideDataOf({
        guide: fallback.guide,
        droppedPaths: [],
        detailLevel: request.detailLevel,
        filePath: request.filePath,
        source: 'deterministic-fallback',
        degraded: [{ status: 'skipped', reason: REASON_GUIDE_DETERMINISTIC }],
      }),
    };
  } catch (error) {
    console.warn(`pranata: the mcp reading guide tool fell over: ${mcpMessage(error)}`);
    return { ok: false, tool, error: runFailed() };
  }
}

/**
 * The hash of the diff the guide is cached under.
 *
 * The pointer the Decide module writes is read first — it is the hash of
 * the diff the guide was written for — and the run of the last model is the
 * fallback.
 *
 * @param request the request the tool is answering
 * @returns the hash, or `null` when the app knows none
 */
async function diffHashOf(request: McpRequest): Promise<string | null> {
  try {
    const pointer = await readLastDiffHash(request.repoUuid, request.prId);
    if (pointer !== null) {
      return pointer;
    }
  } catch (error) {
    console.warn(`pranata: the mcp reading guide could not read the diff hash: ${mcpMessage(error)}`);
  }
  try {
    const last = await readLastLlmRun(request.repoUuid, request.prId);
    if (last.kind === 'found') {
      return last.run.diffHash;
    }
  } catch (error) {
    console.warn(`pranata: the mcp reading guide could not read the last run: ${mcpMessage(error)}`);
  }
  return null;
}

/**
 * The reading guide the app builds without the model.
 *
 * The order is the risk order of the changed files the check wrote down: the
 * churn, the bug history and the acceptance criteria the brief carried when
 * the pull request was opened.
 *
 * @param request the request the tool is answering
 * @returns the guide, or the reason there is none
 */
async function deterministicGuideOf(
  request: McpRequest,
): Promise<
  { kind: 'guide'; guide: ReadingGuide } | { kind: 'missing' } | { kind: 'unavailable'; reason: string }
> {
  const diffstat = await readPrDiffstat(request.repoUuid, request.prId);
  if (diffstat.kind === 'unavailable' || diffstat.kind === 'unreadable') {
    return { kind: 'unavailable', reason: diffstat.reason };
  }
  if (diffstat.kind === 'missing' || diffstat.files.length === 0) {
    return { kind: 'missing' };
  }

  // The files the guide may name are the files the **filter** would keep: a
  // lockfile, a generated file and a vendored file carry no signal, and the
  // guide the model writes never names them. The rule is the one the filter
  // applies, so that one pull request has one reading order.
  const files = diffstat.files.filter((file) => dropReasonForPath(file.path) === undefined);
  if (files.length === 0) {
    return { kind: 'missing' };
  }

  const paths = files.map((file) => file.path);
  let history: BugHistoryEntry[] = [];
  try {
    history = await readBugHistory(paths);
  } catch (error) {
    // The history is a weight on the score, not the score itself: a history
    // that could not be read leaves the files ranked by their churn alone.
    console.warn(`pranata: the mcp reading guide could not read the bug history: ${mcpMessage(error)}`);
  }

  const snapshot = await readBriefAtOpen(request.repoUuid, request.prId);
  const criteria = snapshot.kind === 'found' ? snapshot.brief.criteria : [];

  const ranked = rankByRisk(
    { diffstat: files, bugHistory: history, now: new Date().toISOString() },
    { criteria },
  );
  if (ranked.length === 0) {
    return { kind: 'missing' };
  }
  return { kind: 'guide', guide: deterministicReadingGuide(ranked) };
}

/**
 * Answers which pull requests touched the same files.
 *
 * The lookup is the app's own bug-attribution lookup: the files the pull
 * request changed, and the modules around them, are looked for in the
 * ownership table of the Trace module. No candidate is not a failure — it
 * is an answer with an empty list.
 *
 * @param input what the platform delivered
 * @returns the answer, or the failure that stands in for it
 */
export async function probableCauseResult(
  input: unknown,
): Promise<McpToolResult<ProbableCauseData>> {
  const tool = TOOL_CAUSE;
  try {
    const read = readMcpRequest(input);
    if (!read.ok) {
      return { ok: false, tool, error: read.error };
    }
    const request = read.request;

    // The lookup is about this pull request's files, so a caller who may not
    // read the pull request may not learn which files it changed either.
    const notAllowed = await callerMayNotRead(request.repoUuid, request.prId);
    if (notAllowed !== undefined) {
      return { ok: false, tool, error: notAllowed };
    }

    const paths = await pathsOf(request);
    if (!paths.ok) {
      return { ok: false, tool, error: paths.error };
    }

    const modulePrefixes = modulePrefixesOf(paths.paths);
    let candidates: AttributionCandidate[];
    try {
      candidates = await topBugAttribution({
        paths: paths.paths,
        modulePrefixes,
        repoUuid: request.repoUuid,
      });
    } catch (error) {
      if (error instanceof SqlDataError) {
        console.warn(`pranata: the mcp cause tool could not read the database: ${error.message}`);
        return { ok: false, tool, error: storeUnreadable() };
      }
      throw error;
    }

    // The pull request itself is not a probable cause of itself. The lookup
    // reads the pull requests that touched the same files, and a merged pull
    // request is one of them — it touched its own files — so it is left out
    // of the answer.
    const itself = `${request.repoUuid}:${request.prId}`;
    candidates = candidates.filter((candidate) => candidate.prKey !== itself);

    return {
      ok: true,
      tool,
      data: probableCauseDataOf({
        paths: paths.paths,
        candidates,
        detailLevel: request.detailLevel,
      }),
    };
  } catch (error) {
    console.warn(`pranata: the mcp cause tool fell over: ${mcpMessage(error)}`);
    return { ok: false, tool, error: runFailed() };
  }
}

/**
 * The handler of the clearance tool.
 *
 * @param input what the platform delivered
 * @returns the answer, as JSON
 */
export const getPrClearance = async (input: unknown): Promise<string> =>
  mcpJson(await prClearanceResult(input));

/**
 * The handler of the reading-guide tool.
 *
 * @param input what the platform delivered
 * @returns the answer, as JSON
 */
export const getReadingGuide = async (input: unknown): Promise<string> =>
  mcpJson(await readingGuideResult(input));

/**
 * The handler of the probable-cause tool.
 *
 * @param input what the platform delivered
 * @returns the answer, as JSON
 */
export const findProbableCause = async (input: unknown): Promise<string> =>
  mcpJson(await probableCauseResult(input));

/**
 * The clearance answer, built from what the app decided and what it read.
 *
 * The shaping is here and not in the handler, so that a caller — and a
 * test — can assert on the answer without a JSON round trip.
 *
 * @param input what the answer is built from
 * @returns the answer
 */
export function clearanceDataOf(input: {
  readonly view: PanelView;
  readonly gaps: readonly ClearanceGap[];
  readonly artifact: ClearanceArtifact | null;
  readonly degraded: readonly Degradation[];
  readonly detailLevel: McpDetailLevel;
  readonly filePath: string | null;
}): ClearanceData {
  const findings = input.view.failures;
  const gaps = gapsOf(input.gaps, input.filePath);
  return {
    outcome: input.view.outcome,
    badge: input.view.badge,
    status: input.view.status,
    reason: input.view.headline,
    findings: cap(findings, input.detailLevel),
    findingCount: findings.length,
    gaps: cap(gaps, input.detailLevel),
    gapCount: gaps.length,
    artifact: input.artifact,
    degraded: [...input.degraded],
  };
}

/**
 * The reading-guide answer, built from the cached guide.
 *
 * @param input what the answer is built from
 * @returns the answer
 */
export function readingGuideDataOf(input: {
  readonly guide: ReadingGuide;
  readonly droppedPaths: readonly string[];
  readonly detailLevel: McpDetailLevel;
  readonly filePath: string | null;
  readonly source: ReadingGuideSource;
  readonly degraded?: readonly Degradation[];
}): ReadingGuideData {
  const entries = input.guide.entries.filter((entry) => matchesFile(entry.path, input.filePath));
  const degraded: Degradation[] = [...(input.degraded ?? [])];
  if (input.droppedPaths.length > 0) {
    degraded.push({ status: 'skipped', reason: REASON_GUIDE_DROPPED_PATHS });
  }
  return {
    summary: input.guide.summary,
    entries: cap(entries, input.detailLevel),
    entryCount: entries.length,
    droppedPaths: [...input.droppedPaths],
    source: input.source,
    degraded,
  };
}

/**
 * The probable-cause answer, built from the attribution lookup.
 *
 * @param input what the answer is built from
 * @returns the answer
 */
export function probableCauseDataOf(input: {
  readonly paths: readonly string[];
  readonly candidates: readonly AttributionCandidate[];
  readonly detailLevel: McpDetailLevel;
}): ProbableCauseData {
  return {
    paths: [...input.paths],
    candidates: cap(input.candidates, input.detailLevel).map((candidate) => ({
      prKey: candidate.prKey,
      authorId: candidate.authorId,
      reviewerId: candidate.reviewerId,
      jiraKeys: [...candidate.jiraKeys],
      mergedAt: candidate.mergedAt,
      summary: candidate.summary,
    })),
    candidateCount: input.candidates.length,
    degraded: [],
  };
}

/**
 * The gaps of the cached verdict of the last model run.
 *
 * A gap is an acceptance criterion the diff does not answer, or a written
 * decision the diff contradicts. A cached verdict that is not there any
 * more — because the cache expired, because the diff moved on, or because
 * the store could not be reached — is not a failure: the verdict of the
 * check still stands, and the gaps are a degradation.
 *
 * @param request the request the tool is answering
 * @returns the gaps, and what could not be told
 */
async function readGapsOf(
  request: McpRequest,
): Promise<{ gaps: ClearanceGap[]; degraded: Degradation[] }> {
  const degraded: Degradation[] = [];

  let last: LlmRunRead;
  try {
    last = await readLastLlmRun(request.repoUuid, request.prId);
  } catch (error) {
    console.warn(`pranata: the mcp clearance tool could not read the store: ${mcpMessage(error)}`);
    degraded.push({ status: 'unknown', reason: REASON_MCP_GAPS_NOT_CACHED });
    return { gaps: [], degraded };
  }
  if (
    last.kind !== 'found' ||
    last.run.diffHash === null ||
    last.run.contextDigest === null
  ) {
    degraded.push({ status: 'unknown', reason: REASON_MCP_GAPS_NOT_CACHED });
    return { gaps: [], degraded };
  }

  let cached: CacheRead<CachedAudit>;
  try {
    cached = await readAuditCache(last.run.diffHash, last.run.contextDigest, cachedAuditParser);
  } catch (error) {
    console.warn(`pranata: the mcp clearance tool could not read the cache: ${mcpMessage(error)}`);
    degraded.push({ status: 'unknown', reason: REASON_MCP_GAPS_NOT_CACHED });
    return { gaps: [], degraded };
  }
  if (cached.kind !== 'hit') {
    degraded.push({ status: 'unknown', reason: REASON_MCP_GAPS_NOT_CACHED });
    return { gaps: [], degraded };
  }

  return { gaps: clearanceGapsOf(cached.value.audit), degraded };
}

/**
 * The gaps of an audit.
 *
 * A criterion the diff does not answer names no file — the model did not
 * point at one — so the gap names none either. A contradiction names the
 * files that contradict the decision.
 *
 * @param audit the cached verdict of the last model run
 * @returns the gaps
 */
export function clearanceGapsOf(audit: PrAudit): ClearanceGap[] {
  const gaps: ClearanceGap[] = [];
  for (const entry of audit.uncoveredCriteria) {
    gaps.push({ message: findingSentence(entry.criterion, entry.reason), files: [] });
  }
  for (const entry of audit.contradictions) {
    gaps.push({
      message: findingSentence(`${entry.document}: ${entry.rule}`, entry.reason),
      files: [...entry.files],
    });
  }
  return gaps;
}

/**
 * The files the probable-cause lookup is about.
 *
 * A caller that names a file is about that file. A caller that names none
 * is about every file the pull request changed.
 *
 * The file list is read from the store of the app, and the store forgets it
 * when the check of a pull request is done with it. A **merged** pull
 * request is still known to the ownership table, and the files it touched
 * are read from there — so a lookup about a pull request that landed
 * answers instead of saying that the pull request was never checked.
 *
 * A pull request that is in neither of the two has not been checked, and
 * that is what the lookup says.
 *
 * @param request the request the tool is answering
 * @returns the files, or the failure that stands in for them
 */
async function pathsOf(
  request: McpRequest,
): Promise<{ ok: true; paths: string[] } | { ok: false; error: McpToolError }> {
  if (request.filePath !== null) {
    return { ok: true, paths: [request.filePath] };
  }
  const files = await readPrFiles(request.repoUuid, request.prId);
  if (files.kind === 'found') {
    return { ok: true, paths: [...files.files] };
  }
  if (files.kind !== 'missing') {
    return { ok: false, error: storeUnreadable() };
  }

  // The store does not hold the file list any more. The ownership table may
  // still hold the files of the pull request, and a database that cannot be
  // read is not a pull request that was never checked.
  try {
    const owned = await readOwnershipFilesByPrKey(
      `${request.repoUuid}:${request.prId}`,
      MAX_ATTRIBUTION_ITEMS,
    );
    if (owned.length > 0) {
      return { ok: true, paths: owned };
    }
  } catch (error) {
    if (error instanceof SqlDataError) {
      console.warn(`pranata: the mcp cause tool could not read the database: ${error.message}`);
    } else {
      throw error;
    }
  }
  return { ok: false, error: notChecked() };
}

/**
 * The modules around the files of a lookup.
 *
 * A file that belongs to no module names none, so the list holds only the
 * modules that exist.
 *
 * @param paths the files of the lookup
 * @returns the module prefixes, without the repeats
 */
function modulePrefixesOf(paths: readonly string[]): string[] {
  const prefixes: string[] = [];
  for (const path of paths) {
    const prefix = modulePrefixOf(path);
    if (prefix.length > 0 && !prefixes.includes(prefix)) {
      prefixes.push(prefix);
    }
  }
  return prefixes;
}

/**
 * The gaps that are about one file.
 *
 * A caller that names a file gets the gaps that name it. A gap that names
 * no file names no other file either, so a file filter leaves it out.
 *
 * @param gaps every gap
 * @param filePath the file the caller is about, when the caller names one
 * @returns the gaps of that file
 */
function gapsOf(gaps: readonly ClearanceGap[], filePath: string | null): ClearanceGap[] {
  if (filePath === null) {
    return [...gaps];
  }
  const wanted = normalizePath(filePath);
  return gaps.filter((gap) => gap.files.some((file) => normalizePath(file) === wanted));
}

/**
 * Whether a reading-guide entry is about one file.
 *
 * @param path the path of the entry
 * @param filePath the file the caller is about, when the caller names one
 * @returns whether the entry is about that file
 */
function matchesFile(path: string, filePath: string | null): boolean {
  if (filePath === null) {
    return true;
  }
  return normalizePath(path) === normalizePath(filePath);
}

/**
 * The list the answer holds.
 *
 * The compact answer holds five items; the full answer holds every one.
 *
 * @param items every item
 * @param detailLevel how much of the answer the caller wants
 * @returns the items of the answer
 */
function cap<T>(items: readonly T[], detailLevel: McpDetailLevel): T[] {
  const list = [...items];
  return detailLevel === 'compact' ? list.slice(0, COMPACT_LIMIT) : list;
}

/**
 * The UUID of the repository the request names.
 *
 * @param root the request
 * @param payload the request under `payload`, when it is there
 * @returns the unwrapped UUID, or `null` when none is named
 */
function repoUuidOf(
  root: Record<string, unknown>,
  payload: Record<string, unknown> | null,
): string | null {
  const value = firstMcpString(
    payload?.['repoUuid'],
    payload?.['repositoryUuid'],
    root['repoUuid'],
    root['repositoryUuid'],
  );
  if (value === null) {
    return null;
  }
  const uuid = unwrapUuid(value).trim();
  return uuid.length > 0 ? uuid : null;
}

/**
 * The number of the pull request the request names.
 *
 * @param root the request
 * @param payload the request under `payload`, when it is there
 * @returns the number, or `null` when none is named
 */
function prIdOf(root: Record<string, unknown>, payload: Record<string, unknown> | null): number | null {
  const value = firstMcpValue(
    payload?.['prId'],
    payload?.['pullRequestId'],
    root['prId'],
    root['pullRequestId'],
  );
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * The file the request is about.
 *
 * @param root the request
 * @param payload the request under `payload`, when it is there
 * @returns the file, or `null` when the request names none
 */
function filePathOf(
  root: Record<string, unknown>,
  payload: Record<string, unknown> | null,
): string | null {
  const value = firstMcpString(payload?.['filePath'], root['filePath']);
  if (value === null) {
    return null;
  }
  const path = value.trim();
  return path.length > 0 ? path : null;
}

/** The failure of a pull request nobody checked. */
function notChecked(): McpToolError {
  return {
    code: 'not_checked',
    message: REASON_MERGE_NOT_CHECKED,
    expected: EXPECTED_MCP_NOT_CHECKED,
  };
}

/**
 * The failure of a pull request the caller may not read.
 *
 * The code is `forbidden` and the sentence does not say which of the two
 * causes it was — that is the whole point of answering them the same way.
 */
function forbidden(): McpToolError {
  return {
    code: 'forbidden',
    message: REASON_MCP_FORBIDDEN,
    expected: EXPECTED_MCP_TARGET,
  };
}

/**
 * The failure of a permission that could not be checked at all.
 *
 * It is not `forbidden`: the platform did not answer, so nothing is known
 * about what this person may read, and a refusal would be a claim the app
 * cannot support.
 */
function unverified(): McpToolError {
  return {
    code: 'permission_unverified',
    message: REASON_MCP_PERMISSION_UNVERIFIED,
    expected: EXPECTED_MCP_PERMISSION,
  };
}

/** The failure of a store that could not be read. */
function storeUnreadable(): McpToolError {
  return {
    code: 'store_unreadable',
    message: REASON_MERGE_STATE_UNREADABLE,
    expected: EXPECTED_MCP_STORE,
  };
}

/** The failure of a reading guide that is not in the cache. */
function guideNotCached(): McpToolError {
  return {
    code: 'cache_missing',
    message: REASON_MCP_GUIDE_NOT_CACHED,
    expected: EXPECTED_MCP_GUIDE,
  };
}

/** The failure of a tool that fell over. */
function runFailed(): McpToolError {
  return { code: 'run_failed', message: REASON_MCP_RUN_FAILED };
}
