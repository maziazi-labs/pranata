import { chat, list } from '@forge/llm';
import type { ChatResponse, ModelDetails } from '@forge/llm';
import { readAuditCache, readCutOffMarker, writeAuditCache, writeCutOffMarker } from '../data/kvsStore';
import type { CacheRead, WriteScope } from '../data/kvsStore';
import { DEFAULT_TOKEN_BUDGET, estimateTokens } from '../core/contextPacker';
import { AUDIT_TOOL, cachedAuditParser, groundAudit, parsePrAudit } from './schemas';
import type { CachedAudit, GroundingResult, ParseResult, PrAudit, ToolDefinition } from './schemas';
import type { BuiltPrompt } from './prompts';
import {
  REASON_AI_NOT_ENABLED,
  REASON_CACHE_UNREADABLE,
  REASON_CUT_OFF,
  REASON_MODEL_BUSY,
  REASON_MODEL_UNREACHABLE,
  REASON_NO_CHANGED_FILES,
  REASON_NO_MODEL,
  REASON_OUT_OF_BUDGET,
  REASON_OUT_OF_CREDITS,
  REASON_UNREADABLE_SHAPE,
} from './reasons';

/**
 * The reasoning layer's one door to the model.
 *
 * Everything that asks a question of the model goes through here, and this is
 * the only file in `src/` that spends credits. Three rules are written into
 * the code rather than left to the caller:
 *
 * - **The cache is asked first.** An answer is stored under the hash of the
 *   *filtered* diff and the digest of the context, so a push that only
 *   reformats a lockfile is answered for free (R4). The cache is asked
 *   before anything is spent, and a cache that cannot be read is not treated
 *   as a cache that holds nothing.
 * - **The answer is data, and it is checked.** Every call declares a tool and
 *   forces it, the answer is read out of the tool call, and a parser refuses
 *   what it cannot read. A refused answer is `unknown` with a reason — never
 *   a silent pass (R9).
 * - **Nothing ungrounded is used.** The paths the model named are checked
 *   against the files the diff changed, and the ones that are not in it are
 *   dropped before the answer is cached or returned.
 *
 * **This module is never called from the merge check.** The merge check reads
 * the key-value store and nothing else — no model, no REST, no SQL — because
 * it runs on the merge path, where latency is a correctness concern.
 */

/**
 * Which class of model may answer.
 *
 * The class is a property of the job, not of the call site: the cheap model
 * answers the questions the Check, Watch and Trace modules ask, and the
 * stronger one answers the reading guide the Decide module asks, because that
 * is the answer a person reads before they decide (R2, and the credit budget
 * of C2).
 */
export type ModelTier = 'haiku' | 'sonnet';

/** The class that answers the audit, the overlap summary and the bug ranking. */
export const DEFAULT_MODEL_TIER: ModelTier = 'haiku';

/**
 * The model id the platform's own documentation lists for the cheap class.
 *
 * It is used only when the catalogue of models cannot be read at all. When
 * the catalogue *can* be read, the cheapest active model of the class is
 * used, so the app follows the platform rather than a hard-coded id that may
 * one day be deprecated.
 */
export const FALLBACK_MODEL = 'claude-haiku-4-5-20251001';

/**
 * The most the model may write.
 *
 * The answer is a fixed shape, so it is small; the cap is here so that a
 * model that keeps talking cannot make the call expensive.
 *
 * The cap is a ceiling and not a reservation: a call costs what the model
 * writes, and a call that is cut off in the middle has cost the whole thing
 * for nothing. The cap is therefore high enough that a cut-off is the rare
 * case — a pull request with a long list of criteria and many changed files
 * can fill a thousand tokens of answer — and a cut-off that happens anyway
 * is marked, not paid for again.
 *
 * The cap is on the answer, not on the request: the budget of one call
 * (`DEFAULT_TOKEN_BUDGET`) is what goes *into* the call — the system
 * message, the context and the tool schema. A call is therefore bounded by
 * the budget plus this cap, and both numbers are written down rather than
 * assumed.
 */
export const MAX_OUTPUT_TOKENS = 4_096;

/**
 * What the platform said when it refused.
 *
 * The platform's error carries a status, a code and a trace id. The sentence
 * a person reads is written down in `reasons.ts`; these three are kept beside
 * it, for the run that has to explain itself to whoever reads the logs.
 */
export interface LlmErrorDetail {
  /** The HTTP status the platform answered with, when it gave one. */
  status?: number;
  /** The code the platform answered with, when it gave one. */
  platformCode?: string;
  /**
   * The code this layer refused the answer with, when it refused it.
   *
   * It is not a code of the platform: it is the parser's own reason for
   * refusing, and it is kept apart from `platformCode` so that the two are
   * never read as one thing.
   */
  refusalCode?: string;
  /** The trace id of the call, when the platform gave one. */
  traceId?: string | null;
}

/**
 * An answer the model gave.
 */
export interface LlmAnswer<T> {
  /** The answer was reached. */
  kind: 'answered';
  /** What the answer is. */
  value: T;
  /**
   * The model that answered, or `null` when the answer came from the cache
   * and no model was asked.
   */
  model: string | null;
  /** Whether the answer was already in the cache. */
  fromCache: boolean;
  /** Whether the answer is in the cache now. */
  cached: boolean;
  /**
   * What the grounding gate took out of the answer.
   *
   * `null` for an answer that was not grounded — an answer that came out of
   * the cache carries the counts of what was taken out, because they were
   * stored with it.
   */
  grounding: GroundingResult | null;
  /**
   * What the platform said, when something of the platform went wrong on the
   * way to the answer.
   *
   * It is here for the logs: an answer that was reached with the documented
   * model because the catalogue could not be read carries what the
   * catalogue said. It never reaches the panel.
   */
  detail?: LlmErrorDetail;
}

/**
 * An answer that could not be reached, and why.
 *
 * The reason is a sentence a person reads, because it ends up in a panel. It
 * never says "an error occurred".
 */
export interface LlmUnknown {
  /** The answer could not be reached. */
  kind: 'unknown';
  /** The sentence a person reads. */
  reason: string;
  /**
   * The machine code of the failure.
   *
   * The sentence is what a person reads; this is what a caller branches on
   * and what the logs carry. It is written down next to the sentence, so the
   * two cannot drift apart.
   */
  code: LlmFailureCode;
  /**
   * What the platform said, when it said anything.
   *
   * This never reaches the panel: it is for the logs, and for the developer
   * who has to tell a quota apart from a timeout.
   */
  detail?: LlmErrorDetail;
}

/**
 * The failures the reasoning layer can end in.
 *
 * The code is the machine name of the failure; the sentence is in
 * `reasons.ts`. Every failure that reaches a caller has one of these.
 */
export const LLM_FAILURE_CODES = [
  'out_of_budget',
  'no_model',
  'not_enabled',
  'out_of_credits',
  'busy',
  'unreachable',
  'unreadable_shape',
  'cut_off',
  'cache_unreadable',
  'no_changed_files',
] as const;

/** The machine name of a failure. */
export type LlmFailureCode = (typeof LLM_FAILURE_CODES)[number];

/** What a call to the model ended in. */
export type LlmOutcome<T> = LlmAnswer<T> | LlmUnknown;

/**
 * One call to the model: the tool to fill, the prompt to send, and the parser
 * that reads the answer.
 */
export interface ToolCallRequest<T> {
  /** The tool the model has to fill. */
  tool: ToolDefinition;
  /** The prompt to send. */
  prompt: BuiltPrompt;
  /** Which class of model may answer. */
  tier: ModelTier;
  /** The parser that reads the answer, and refuses what it cannot read. */
  parse: (value: unknown) => ParseResult<T>;
}

/**
 * The tokens one request costs.
 *
 * The cost is everything that goes **into** the call: the system message, the
 * context and the tool schema. The model's own answer is capped separately,
 * by `MAX_OUTPUT_TOKENS`, and is not counted here.
 *
 * @param prompt the prompt to send
 * @param tool the tool the model has to fill
 * @returns the tokens the request costs
 */
export function requestCost(prompt: BuiltPrompt, tool: ToolDefinition): number {
  return (
    estimateTokens(prompt.system) +
    estimateTokens(prompt.user) +
    estimateTokens(JSON.stringify(tool))
  );
}

/**
 * Asks the model to fill a tool and reads the answer.
 *
 * The call is made with the tool **forced**: the model is not asked whether it
 * would like to answer, because a model that answers in prose cannot be
 * checked. `temperature` and `top_p` are never sent — the platform's models
 * do not take them, and a prompt that asks for a fixed shape does not want
 * them.
 *
 * @param request the tool, the prompt and the parser
 * @returns the answer, or the reason there is none
 */
export async function runTool<T>(request: ToolCallRequest<T>): Promise<LlmOutcome<T>> {
  if (requestCost(request.prompt, request.tool) > DEFAULT_TOKEN_BUDGET) {
    return {
      kind: 'unknown',
      reason: REASON_OUT_OF_BUDGET,
      code: 'out_of_budget',
    };
  }

  const catalogue = await readModelCatalogue();
  let model: string | undefined;
  try {
    model = selectModel(catalogue, request.tier);
  } catch {
    // A catalogue that cannot be read is not a catalogue without models.
    return {
      kind: 'unknown',
      reason: REASON_NO_MODEL,
      code: 'no_model',
      ...(catalogue.detail ? { detail: catalogue.detail } : {}),
    };
  }
  if (model === undefined) {
    return {
      kind: 'unknown',
      reason: REASON_NO_MODEL,
      code: 'no_model',
      ...(catalogue.detail ? { detail: catalogue.detail } : {}),
    };
  }

  let response: ChatResponse;
  try {
    response = await chat({
      model,
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      messages: [
        { role: 'system', content: request.prompt.system },
        { role: 'user', content: request.prompt.user },
      ],
      tools: [request.tool],
      tool_choice: { type: 'function', function: { name: request.tool.function.name } },
    });
  } catch (error) {
    const failure = classifyLlmError(error);
    return {
      kind: 'unknown',
      reason: failure.reason,
      code: failure.code,
      detail: failure.detail,
    };
  }

  let argumentsOfTool: unknown | null;
  let finishReason: string | null;
  try {
    const read = readToolAnswer(response, request.tool.function.name);
    argumentsOfTool = read.arguments;
    finishReason = read.finishReason;
  } catch {
    // The answer cannot be read at all. A read-out that throws is not a
    // crash of the app: it is an answer that could not be read (R9).
    return {
      kind: 'unknown',
      reason: REASON_UNREADABLE_SHAPE,
      code: 'unreadable_shape',
    };
  }

  if (finishReason === 'length' || finishReason === 'max_tokens') {
    // The answer was cut off in the middle of the JSON, so it is not a shape
    // this version can read. The reason says what happened, and the caller
    // marks the cut-off so that the next run does not pay for the same
    // cut-off answer again.
    return {
      kind: 'unknown',
      reason: REASON_CUT_OFF,
      code: 'cut_off',
    };
  }

  if (argumentsOfTool === null) {
    return {
      kind: 'unknown',
      reason: REASON_UNREADABLE_SHAPE,
      code: 'unreadable_shape',
    };
  }

  let parsed: ParseResult<T>;
  try {
    parsed = request.parse(argumentsOfTool);
  } catch {
    // A parser that throws is a parser that could not read the answer.
    return {
      kind: 'unknown',
      reason: REASON_UNREADABLE_SHAPE,
      code: 'unreadable_shape',
    };
  }
  if (!parsed.ok) {
    // The cause is a code and not a sentence: every sentence the product
    // says is written down in `reasons.ts`, and a refusal is one of them.
    return {
      kind: 'unknown',
      reason: REASON_UNREADABLE_SHAPE,
      code: 'unreadable_shape',
      detail: { refusalCode: parsed.code },
    };
  }

  return {
    kind: 'answered',
    value: parsed.value,
    model,
    fromCache: false,
    cached: false,
    grounding: null,
    ...(catalogue.detail ? { detail: catalogue.detail } : {}),
  };
}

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

/**
 * The catalogue of models this site offers.
 */
export interface ModelCatalogue {
  /** Whether the catalogue could be read. */
  ok: boolean;
  /** The models the platform reported. */
  models: ModelDetails[];
  /** What the platform said when the catalogue could not be read. */
  detail?: LlmErrorDetail;
}

/**
 * Reads the models this site offers.
 *
 * A catalogue that cannot be read is not a catalogue without models: the
 * caller decides what to do about it, and for the cheap class there is a
 * documented id to fall back on. What the platform said about the failure
 * is kept, so that a quota apart from a timeout can be told apart.
 *
 * Every entry is checked before it is kept. A catalogue with an entry that
 * has no price, or that is not a model at all, is a catalogue the platform
 * did not write as the types describe — and an entry that cannot be read
 * must not throw out of the call that was going to answer `unknown` (R9).
 */
async function readModelCatalogue(): Promise<ModelCatalogue> {
  try {
    const response = await list();
    const raw = Array.isArray(response.models) ? response.models : [];
    const models: ModelDetails[] = [];
    for (const entry of raw) {
      const model = readModelDetails(entry);
      if (model !== null) {
        models.push(model);
      }
    }
    return { ok: true, models };
  } catch (error) {
    return { ok: false, models: [], detail: readErrorDetail(error) };
  }
}

/**
 * Reads one model of the catalogue, when it can be read.
 *
 * @param entry the entry the platform reported
 * @returns the model, or `null` when the entry is not one
 */
function readModelDetails(entry: unknown): ModelDetails | null {
  if (typeof entry !== 'object' || entry === null) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const model = record['model'];
  const status = record['status'];
  const modelClass = record['class'];
  const pricing = record['pricing'];
  if (typeof model !== 'string' || typeof status !== 'string' || typeof modelClass !== 'string') {
    return null;
  }
  if (status !== 'active' && status !== 'deprecated') {
    return null;
  }
  if (modelClass !== 'haiku' && modelClass !== 'sonnet' && modelClass !== 'opus') {
    return null;
  }
  if (typeof pricing !== 'object' || pricing === null) {
    return null;
  }
  const price = pricing as Record<string, unknown>;
  const input = price['inputCreditsPerMillionTokens'];
  const output = price['outputCreditsPerMillionTokens'];
  if (typeof input !== 'number' || typeof output !== 'number') {
    return null;
  }
  return {
    model,
    status,
    class: modelClass,
    pricing: { inputCreditsPerMillionTokens: input, outputCreditsPerMillionTokens: output },
  };
}

/**
 * Picks the model of a class that may answer.
 *
 * Only an active model is chosen: a deprecated one is not a model the app may
 * spend credits on. When more than one model of the class is active, the
 * cheapest one wins — the order the platform lists them in is not a rule, and
 * a rule that depends on an order is a rule that changes without notice.
 *
 * When the catalogue cannot be read at all, the documented id of the cheap
 * class is used, because the error of a call on a model that does not exist
 * is worth having on record; for the stronger class there is no such id to
 * fall back on, so there is no answer.
 *
 * @param catalogue the models this site offers
 * @param tier the class the job needs
 * @returns the model to call, or `undefined` when there is none
 */
export function selectModel(catalogue: ModelCatalogue, tier: ModelTier): string | undefined {
  if (!catalogue.ok) {
    return tier === 'haiku' ? FALLBACK_MODEL : undefined;
  }
  let cheapest: ModelDetails | undefined;
  for (const entry of catalogue.models) {
    const model = readModelDetails(entry);
    if (model === null || model.status !== 'active' || model.class !== tier) {
      continue;
    }
    if (cheapest === undefined || isCheaper(model, cheapest)) {
      cheapest = model;
    }
  }
  return cheapest?.model;
}

/**
 * Whether a model costs less to talk to than another one.
 *
 * The price that decides it is the price of the input: what the app sends is
 * the prompt, and the prompt is the same size for every model of the class.
 *
 * @param candidate the model to judge
 * @param current the model chosen so far
 * @returns whether the candidate is the cheaper one
 */
function isCheaper(candidate: ModelDetails, current: ModelDetails): boolean {
  return (
    candidate.pricing.inputCreditsPerMillionTokens < current.pricing.inputCreditsPerMillionTokens
  );
}

/**
 * Reads the answer out of the platform's response.
 *
 * The platform's types say the arguments are an object; the wire format of
 * every model API says they are a JSON string. Both are accepted, because a
 * boundary that is wrong about one of them refuses an answer that is
 * perfectly good. A model that did not call the tool has not answered, and
 * `null` says so.
 *
 * @param response the answer the platform sent
 * @param name the name of the tool that had to be called
 * @returns the arguments, and why the answer ended
 */
export function readToolAnswer(
  response: ChatResponse,
  name: string,
): { arguments: unknown | null; finishReason: string | null } {
  if (response === undefined || response === null) {
    return { arguments: null, finishReason: null };
  }
  const choice = Array.isArray(response.choices) ? response.choices[0] : undefined;
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
  const calls = choice?.message?.tool_calls;
  if (!Array.isArray(calls)) {
    return { arguments: null, finishReason };
  }
  for (const call of calls) {
    if (call?.function?.name !== name) {
      continue;
    }
    const argumentsValue = call.function.arguments;
    if (typeof argumentsValue === 'string') {
      try {
        return { arguments: JSON.parse(argumentsValue) as unknown, finishReason };
      } catch {
        return { arguments: null, finishReason };
      }
    }
    if (typeof argumentsValue === 'object' && argumentsValue !== null) {
      return { arguments: argumentsValue, finishReason };
    }
    return { arguments: null, finishReason };
  }
  return { arguments: null, finishReason };
}

/**
 * What the platform said, and what a person reads about it.
 */
export interface LlmFailure {
  /** The sentence a person reads. */
  reason: string;
  /** The machine name of the failure. */
  code: LlmFailureCode;
  /** What the platform said. */
  detail: LlmErrorDetail;
}

/**
 * Turns the platform's failure into a sentence and into the details of it.
 *
 * The platform's own error carries a status, a code and a trace id. The
 * status and the message decide which sentence a person reads — an AI that
 * is not enabled on this site is not a model that could not be reached — and
 * the details are kept beside the sentence for the logs.
 *
 * @param error what the platform threw
 * @returns the sentence and the details
 */
export function classifyLlmError(error: unknown): LlmFailure {
  const detail = readErrorDetail(error);
  const message = readErrorMessage(error);

  // The status codes below are the ones the model APIs use for a quota and
  // for a rate limit. Nothing on record says that the platform answers with
  // them, so the message is read as well: a quota that arrives as 403 still
  // has to read as a quota, not as a model that could not be reached.
  //
  // The module being off is read first, because it is the most specific of
  // the three: a site whose AI is not enabled has not run out of credits,
  // whatever else the message says.
  if (mentionsThatTheModuleIsOff(message)) {
    return { reason: REASON_AI_NOT_ENABLED, code: 'not_enabled', detail };
  }
  if (detail.status === 402 || mentionsQuota(message)) {
    return { reason: REASON_OUT_OF_CREDITS, code: 'out_of_credits', detail };
  }
  if (detail.status === 429 || mentionsRateLimit(message)) {
    return { reason: REASON_MODEL_BUSY, code: 'busy', detail };
  }
  return { reason: REASON_MODEL_UNREACHABLE, code: 'unreachable', detail };
}

/**
 * Whether the failure says that the credits ran out.
 *
 * The words are matched whole: an authorisation failure that talks about
 * credentials is not a quota, and a word boundary is what tells the two
 * apart.
 *
 * @param message the message the platform gave
 * @returns whether the message says the credits ran out
 */
function mentionsQuota(message: string): boolean {
  const text = message.toLowerCase();
  return (
    /\bquota\b/.test(text) ||
    /\bcredits?\b/.test(text) ||
    /\binsufficient funds\b/.test(text)
  );
}

/**
 * Whether the failure says that the model is answering other work.
 *
 * @param message the message the platform gave
 * @returns whether the message says the model is busy
 */
function mentionsRateLimit(message: string): boolean {
  const text = message.toLowerCase();
  return text.includes('rate limit') || text.includes('too many requests');
}

/**
 * Reads the message out of what was thrown.
 *
 * The platform throws its own error class, whose message is on the error
 * itself; a failure that is a plain object carries its message the same way.
 *
 * @param error what the platform threw
 * @returns the message, or an empty string when there is none
 */
function readErrorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null) {
    const message = (error as Record<string, unknown>)['message'];
    if (typeof message === 'string') {
      return message;
    }
  }
  return '';
}

/**
 * Whether the failure says that the AI is not available on this site.
 *
 * The platform does not have one error code for "this app has no such
 * module", so the message is what is read — and it is read for the word
 * that says the module is off, not for any word about a model.
 *
 * @param message the message the platform gave
 * @returns whether the message says the module is off
 */
function mentionsThatTheModuleIsOff(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes('not enabled') ||
    text.includes('is disabled') ||
    text.includes('disabled for this app') ||
    text.includes('no such module')
  );
}

/**
 * Reads the status, the code and the trace id out of what was thrown.
 *
 * The platform's error class is not part of the public entry point, so the
 * three fields are read by their own names rather than by their type.
 *
 * @param error what the platform threw
 * @returns the details that are there
 */
function readErrorDetail(error: unknown): LlmErrorDetail {
  if (typeof error !== 'object' || error === null) {
    return {};
  }
  const record = error as Record<string, unknown>;
  const detail: LlmErrorDetail = {};
  if (typeof record['status'] === 'number') {
    detail.status = record['status'];
  }
  if (typeof record['code'] === 'string') {
    detail.platformCode = record['code'];
  }
  if (typeof record['traceId'] === 'string' || record['traceId'] === null) {
    detail.traceId = record['traceId'] as string | null;
  }
  return detail;
}
