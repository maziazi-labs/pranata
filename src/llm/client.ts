import { chat, list } from '@forge/llm';
import type { ChatResponse, ModelDetails } from '@forge/llm';
import { readAuditCache, writeAuditCache } from '../data/kvsStore';
import type { CacheRead, WriteScope } from '../data/kvsStore';
import { DEFAULT_TOKEN_BUDGET, estimateTokens } from '../core/contextPacker';
import { AUDIT_TOOL, groundAudit, parseCachedAudit, parsePrAudit } from './schemas';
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
 * The cap is on the answer, not on the request: the budget of one call
 * (`DEFAULT_TOKEN_BUDGET`) is what goes *into* the call — the system
 * message, the context and the tool schema. A call is therefore bounded by
 * the budget plus this cap, and both numbers are written down rather than
 * assumed.
 */
export const MAX_OUTPUT_TOKENS = 1_024;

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
  code?: string;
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
   * What the platform said, when it said anything.
   *
   * This never reaches the panel: it is for the logs, and for the developer
   * who has to tell a quota apart from a timeout.
   */
  detail?: LlmErrorDetail;
}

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
  const tokens =
    estimateTokens(request.prompt.system) +
    estimateTokens(request.prompt.user) +
    estimateTokens(JSON.stringify(request.tool));
  if (tokens > DEFAULT_TOKEN_BUDGET) {
    return {
      kind: 'unknown',
      reason: REASON_OUT_OF_BUDGET,
    };
  }

  const catalogue = await readModelCatalogue();
  const model = selectModel(catalogue, request.tier);
  if (model === undefined) {
    return {
      kind: 'unknown',
      reason: REASON_NO_MODEL,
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
    };
  }

  if (finishReason === 'length') {
    // The answer was cut off in the middle of the JSON, so it is not a shape
    // this version can read. Saying so plainly keeps the next run from
    // paying for the same cut-off answer again.
    return {
      kind: 'unknown',
      reason: REASON_CUT_OFF,
    };
  }

  if (argumentsOfTool === null) {
    return {
      kind: 'unknown',
      reason: REASON_UNREADABLE_SHAPE,
    };
  }

  const parsed = request.parse(argumentsOfTool);
  if (!parsed.ok) {
    return {
      kind: 'unknown',
      reason: `Couldn't check this one — ${parsed.reason}`,
    };
  }

  return { kind: 'answered', value: parsed.value, model, fromCache: false, cached: false, grounding: null };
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
  /** Which class of model may answer. Defaults to the cheap one. */
  tier?: ModelTier;
}

/**
 * Answers the audit of a pull request, from the cache when it is there.
 *
 * The order is the one the rules ask for: the cache first, then the model,
 * then the grounding gate, and only then the write back into the cache. An
 * answer that could not be reached comes back as `unknown` with the reason a
 * person reads, and nothing is written — a failed run leaves no answer, so
 * the next run is allowed to try again.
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
    };
  }

  let cached: CacheRead<CachedAudit>;
  try {
    cached = await readAuditCache(
      request.diffHash,
      request.contextDigest,
      parseCachedAudit,
    );
  } catch {
    return {
      kind: 'unknown',
      reason: REASON_CACHE_UNREADABLE,
    };
  }

  if (cached.kind === 'hit') {
    return {
      kind: 'answered',
      value: cached.value.audit,
      model: null,
      fromCache: true,
      cached: true,
      grounding: {
        audit: cached.value.audit,
        droppedPaths: cached.value.droppedPaths,
        droppedFindings: cached.value.droppedFindings,
      },
    };
  }

  const outcome = await runTool<PrAudit>({
    tool: AUDIT_TOOL,
    prompt: request.prompt,
    tier: request.tier ?? DEFAULT_MODEL_TIER,
    parse: parsePrAudit,
  });

  if (outcome.kind !== 'answered') {
    return outcome;
  }

  const grounding = groundAudit(
    outcome.value,
    request.changedFiles,
    request.prompt.allowed,
  );

  let written = false;
  try {
    await writeAuditCache(request.scope, request.diffHash, request.contextDigest, {
      audit: grounding.audit,
      droppedPaths: grounding.droppedPaths,
      droppedFindings: grounding.droppedFindings,
    });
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
  };
}

/**
 * The catalogue of models this site offers.
 */
export interface ModelCatalogue {
  /** Whether the catalogue could be read. */
  ok: boolean;
  /** The models the platform reported. */
  models: ModelDetails[];
}

/**
 * Reads the models this site offers.
 *
 * A catalogue that cannot be read is not a catalogue without models: the
 * caller decides what to do about it, and for the cheap class there is a
 * documented id to fall back on.
 */
async function readModelCatalogue(): Promise<ModelCatalogue> {
  try {
    const response = await list();
    const models = Array.isArray(response.models) ? response.models : [];
    return { ok: true, models };
  } catch {
    return { ok: false, models: [] };
  }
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
  for (const model of catalogue.models) {
    if (model.status !== 'active' || model.class !== tier) {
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

  if (detail.status === 402) {
    return { reason: REASON_OUT_OF_CREDITS, detail };
  }
  if (detail.status === 429) {
    return { reason: REASON_MODEL_BUSY, detail };
  }
  if (mentionsThatTheModuleIsOff(message)) {
    return { reason: REASON_AI_NOT_ENABLED, detail };
  }
  return { reason: REASON_MODEL_UNREACHABLE, detail };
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
    detail.code = record['code'];
  }
  if (typeof record['traceId'] === 'string' || record['traceId'] === null) {
    detail.traceId = record['traceId'] as string | null;
  }
  return detail;
}
