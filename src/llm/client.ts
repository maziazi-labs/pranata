import { chat, list } from '@forge/llm';
import type { ChatResponse, ModelDetails } from '@forge/llm';
import { readAuditCache, writeAuditCache } from '../data/kvsStore';
import type { CacheRead, WriteScope } from '../data/kvsStore';
import { DEFAULT_TOKEN_BUDGET, estimateTokens } from '../core/contextPacker';
import { AUDIT_TOOL, groundAudit, parsePrAudit } from './schemas';
import type { GroundingResult, ParseResult, PrAudit, ToolDefinition } from './schemas';
import type { BuiltPrompt } from './prompts';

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
 * the catalogue *can* be read, the active model of the class is used, so the
 * app follows the platform rather than a hard-coded id that may one day be
 * deprecated.
 */
export const FALLBACK_MODEL = 'claude-haiku-4-5-20251001';

/**
 * The most the model may write.
 *
 * The answer is a fixed shape, so it is small; the cap is here so that a
 * model that keeps talking cannot make the call expensive.
 */
export const MAX_OUTPUT_TOKENS = 1_024;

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
   * What the grounding gate took out of the answer, when it ran.
   *
   * `null` for an answer that came from the cache: it was grounded before it
   * was stored.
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
  const tokens = estimateTokens(request.prompt.system) + estimateTokens(request.prompt.user);
  if (tokens > DEFAULT_TOKEN_BUDGET) {
    return {
      kind: 'unknown',
      reason:
        "Couldn't check this one — the context did not fit the model budget, so nothing was sent.",
    };
  }

  const catalogue = await readModelCatalogue();
  const model = selectModel(catalogue, request.tier);
  if (model === undefined) {
    return {
      kind: 'unknown',
      reason: "Couldn't check this one — no model was available on this site.",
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
  } catch {
    return {
      kind: 'unknown',
      reason: "Couldn't check this one — the model could not be reached.",
    };
  }

  const argumentsOfTool = readToolArguments(response, request.tool.function.name);
  if (argumentsOfTool === null) {
    return {
      kind: 'unknown',
      reason: "Couldn't check this one — the model did not answer in the shape that can be read.",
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
 * @param request the hashes, the files, the prompt and the scope
 * @returns the audit, or the reason there is none
 */
export async function auditDiff(request: AuditRequest): Promise<LlmOutcome<PrAudit>> {
  let cached: CacheRead<PrAudit>;
  try {
    cached = await readAuditCache(request.diffHash, request.contextDigest, parsePrAudit);
  } catch {
    return {
      kind: 'unknown',
      reason:
        "Couldn't check this one — the answer cache could not be read, so nothing was sent to the model.",
    };
  }

  if (cached.kind === 'hit') {
    return {
      kind: 'answered',
      value: cached.value,
      model: null,
      fromCache: true,
      cached: true,
      grounding: null,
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

  const grounding = groundAudit(outcome.value, request.changedFiles);

  let written = false;
  try {
    await writeAuditCache(request.scope, request.diffHash, request.contextDigest, grounding.audit);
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
 * spend credits on. When the catalogue cannot be read at all, the documented
 * id of the cheap class is used, because the error of a call on a model that
 * does not exist is worth having on record; for the stronger class there is
 * no such id to fall back on, so there is no answer.
 *
 * @param catalogue the models this site offers
 * @param tier the class the job needs
 * @returns the model to call, or `undefined` when there is none
 */
export function selectModel(catalogue: ModelCatalogue, tier: ModelTier): string | undefined {
  if (!catalogue.ok) {
    return tier === 'haiku' ? FALLBACK_MODEL : undefined;
  }
  for (const model of catalogue.models) {
    if (model.status === 'active' && model.class === tier) {
      return model.model;
    }
  }
  return undefined;
}

/**
 * Reads the arguments of the tool call the model made.
 *
 * The platform's types say the arguments are an object; the wire format of
 * every model API says they are a JSON string. Both are accepted, because a
 * boundary that is wrong about one of them refuses an answer that is
 * perfectly good. A model that did not call the tool has not answered, and
 * `null` says so.
 *
 * @param response the answer the platform sent
 * @param name the name of the tool that had to be called
 * @returns the arguments, or `null` when there are none to read
 */
export function readToolArguments(response: ChatResponse, name: string): unknown | null {
  const choice = Array.isArray(response.choices) ? response.choices[0] : undefined;
  const calls = choice?.message?.tool_calls;
  if (!Array.isArray(calls)) {
    return null;
  }
  for (const call of calls) {
    if (call?.function?.name !== name) {
      continue;
    }
    const argumentsValue = call.function.arguments;
    if (typeof argumentsValue === 'string') {
      try {
        return JSON.parse(argumentsValue) as unknown;
      } catch {
        return null;
      }
    }
    if (typeof argumentsValue === 'object' && argumentsValue !== null) {
      return argumentsValue;
    }
    return null;
  }
  return null;
}
