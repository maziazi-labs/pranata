/**
 * The MCP tools of the site app.
 *
 * One tool, one job: it compiles the **PR Criteria Brief** of a Jira ticket
 * — the same envelope the panel of the issue copies — and hands it to an
 * agent inside Atlassian. The rules, in one place:
 *
 * - **The tool reads. It never writes, never runs a model and never spends a
 *   credit.** It calls the compiler the panel calls, and it answers with the
 *   contract the panel answers with. There is no second implementation of
 *   the rules of the brief.
 * - **The envelope is the same text.** What the panel copies is what the
 *   tool returns, byte for byte, because the pull request app reads that
 *   text and nothing else.
 * - **The default answer is small.** A compact answer carries the outcome,
 *   the ticket, the digest of the criteria, the envelope and what could not
 *   be read. A caller that asks for `detailLevel: 'full'` gets the sections
 *   the compact answer leaves out: the criteria, the rules and the
 *   out-of-scope items, one by one.
 * - **A failure is an object, not an exception.** Every handler returns a
 *   JSON string that holds either an answer or a failure with a code, a
 *   sentence and the format a caller may pass to recover. A handler never
 *   throws.
 * - **A brief that could not be compiled is never an empty brief.** A ticket
 *   that could not be read answers `unknown` with the reason and no
 *   envelope at all.
 *
 * The platform does not document the shape of the payload a Rovo action
 * receives, so the request is read tolerantly — the same way the tools of
 * the pull request app read theirs.
 */

import { readBrief } from '../modules/brief/briefCompiler';
import type { BriefAnswer } from '../modules/brief/briefCompiler';
import { parsePrBrief } from '../../../../src/core/pranataBrief';
import type { BriefRule } from '../../../../src/core/pranataBrief';
import type { Degradation } from '../../../../src/core/types';

/**
 * What went wrong, in the words a caller branches on.
 *
 * - `invalid_input` — the request does not name a ticket, or `detailLevel`
 *   is not one of the two.
 * - `run_failed` — something fell over that was not planned for.
 */
export type McpToolErrorCode = 'invalid_input' | 'run_failed';

/** What went wrong, in the words a caller reads. */
export interface McpToolError {
  /** What went wrong, in the words a caller branches on. */
  readonly code: McpToolErrorCode;
  /** One sentence, in the app's own voice. */
  readonly message: string;
  /** The format hint: what a caller may pass to recover. */
  readonly expected?: string;
}

/** An answer a tool gave. */
export interface McpToolSuccess<T> {
  /** Whether the tool answered. */
  readonly ok: true;
  /** The tool that answered. */
  readonly tool: string;
  /** What it answered. */
  readonly data: T;
}

/** A failure a tool gave. */
export interface McpToolFailure {
  /** Whether the tool answered. */
  readonly ok: false;
  /** The tool that failed. */
  readonly tool: string;
  /** What went wrong. */
  readonly error: McpToolError;
}

/** What a tool returns: an answer or a failure, never an exception. */
export type McpToolResult<T> = McpToolSuccess<T> | McpToolFailure;

/** How much of the answer the caller wants. */
export type McpDetailLevel = 'compact' | 'full';

/** The request of the tool, as it was read. */
export interface McpRequest {
  /** The key of the ticket, such as `PROJ-114`. */
  readonly issueKey: string;
  /** How much of the answer the caller wants. */
  readonly detailLevel: McpDetailLevel;
}

/** The request of the tool, or the failure that stands in for it. */
export type McpRequestRead =
  | { readonly ok: true; readonly request: McpRequest }
  | { readonly ok: false; readonly error: McpToolError };

/** What the tool answers about a ticket. */
export interface BriefData {
  /** What the compilation found: `compiled`, `empty` or `unknown`. */
  readonly outcome: 'compiled' | 'empty' | 'unknown';
  /** The sentence that says what was found. */
  readonly reason: string;
  /** The ticket the brief is about. */
  readonly issueKey: string;
  /** The digest of the criteria, when there are any. */
  readonly digest: string | null;
  /** The envelope, byte for byte as the panel copies it. */
  readonly envelope: string | null;
  /** How many acceptance criteria the envelope carries. */
  readonly criteriaCount: number;
  /** How many architecture rules the envelope carries. */
  readonly rulesCount: number;
  /** How many out-of-scope items the envelope carries. */
  readonly outOfScopeCount: number;
  /** What the compiler could not read. */
  readonly degraded: readonly Degradation[];
  /** The acceptance criteria, one by one — the full answer only. */
  readonly criteria?: readonly string[];
  /** The architecture rules, one by one — the full answer only. */
  readonly rules?: readonly BriefRule[];
  /** The out-of-scope items, one by one — the full answer only. */
  readonly outOfScope?: readonly string[];
}

/** The name of the tool, as the manifest names it. */
const TOOL = 'compile-pr-brief';

/** The sentence that says the request named no ticket. */
export const REASON_MCP_NO_TARGET =
  "Couldn't compile the brief — the request names no ticket.";

/** The format a caller may pass to name a ticket. */
export const EXPECTED_MCP_TARGET = 'issueKey is the key of a ticket, such as PROJ-114.';

/** The sentence that says the detail level is not one of the two. */
export const REASON_MCP_BAD_DETAIL_LEVEL =
  "Couldn't compile the brief — detailLevel must be 'compact' or 'full'.";

/** The format a caller may pass to recover from a bad detail level. */
export const EXPECTED_MCP_DETAIL_LEVEL = "detailLevel is 'compact' or 'full'.";

/**
 * The handler of the tool.
 *
 * @param input what the platform delivered
 * @returns the answer, as JSON
 */
export const compilePrBrief = async (input: unknown): Promise<string> =>
  JSON.stringify(await compilePrBriefResult(input));

/**
 * Answers what the brief of a ticket is.
 *
 * The compiler is the compiler of the panel: the tool does not read Jira
 * itself, and it does not decide anything of its own.
 *
 * @param input what the platform delivered
 * @returns the answer, or the failure that stands in for it
 */
export async function compilePrBriefResult(input: unknown): Promise<McpToolResult<BriefData>> {
  const read = readMcpRequest(input);
  if (!read.ok) {
    return { ok: false, tool: TOOL, error: read.error };
  }

  try {
    // The compiler of the panel is the compiler of the tool: the tool does
    // not read Jira itself, and it decides nothing of its own.
    const answer = await readBrief(read.request.issueKey);

    return { ok: true, tool: TOOL, data: briefDataOf(answer, read.request.detailLevel) };
  } catch (error) {
    console.warn(`pranata: the mcp brief tool fell over: ${messageOf(error)}`);
    return {
      ok: false,
      tool: TOOL,
      error: { code: 'run_failed', message: "Couldn't compile the brief — the app fell over." },
    };
  }
}

/**
 * The answer of the tool, built from what the compiler found.
 *
 * The shaping is here and not in the handler, so that a caller — and a test
 * — can assert on the answer without a JSON round trip.
 *
 * @param answer what the compiler found
 * @param detailLevel how much of the answer the caller wants
 * @returns the answer
 */
export function briefDataOf(answer: BriefAnswer, detailLevel: McpDetailLevel): BriefData {
  const envelope = answer.view.brief;
  const parsed = parsePrBrief(envelope);

  const data: BriefData = {
    outcome: answer.view.state,
    reason: answer.view.headline,
    issueKey: answer.view.issueKey,
    digest: parsed?.digest ?? null,
    envelope,
    criteriaCount: answer.view.criteriaCount,
    rulesCount: answer.view.rulesCount,
    outOfScopeCount: answer.view.outOfScopeCount,
    degraded: [...answer.degradations],
  };

  if (detailLevel !== 'full' || parsed === null) return data;

  return {
    ...data,
    criteria: [...parsed.acceptanceCriteria],
    rules: [...parsed.rules],
    outOfScope: [...parsed.outOfScope],
  };
}

/**
 * Reads the request of the tool, tolerantly.
 *
 * The platform does not document the shape of the payload a Rovo action
 * receives, so the request may be an object, an object under `payload`, or
 * a JSON string of either, and every field may be missing.
 *
 * A request that names no ticket is an `invalid_input` failure, and a
 * `detailLevel` that is neither of the two is an `invalid_input` failure
 * too — never a silent default, because a caller that asked for the wrong
 * thing has to be told so.
 *
 * @param input what the platform delivered
 * @returns the request, or the failure that stands in for it
 */
export function readMcpRequest(input: unknown): McpRequestRead {
  const root = recordOf(input);
  if (root === null) {
    return { ok: false, error: invalidInput(REASON_MCP_NO_TARGET, EXPECTED_MCP_TARGET) };
  }
  const payload = recordOf(root['payload']);

  const issueKey = issueKeyOf(root, payload);
  if (issueKey === null) {
    return { ok: false, error: invalidInput(REASON_MCP_NO_TARGET, EXPECTED_MCP_TARGET) };
  }

  const rawLevel = firstDefined(payload?.['detailLevel'], root['detailLevel']);
  let detailLevel: McpDetailLevel = 'compact';
  if (rawLevel !== undefined) {
    if (rawLevel !== 'compact' && rawLevel !== 'full') {
      return {
        ok: false,
        error: invalidInput(REASON_MCP_BAD_DETAIL_LEVEL, EXPECTED_MCP_DETAIL_LEVEL),
      };
    }
    detailLevel = rawLevel;
  }

  return { ok: true, request: { issueKey, detailLevel } };
}

/**
 * The key of the ticket the request names.
 *
 * @param root the request the platform delivered
 * @param payload the payload of the request, when it carries one
 * @returns the key of the ticket, or `null` when the request names none
 */
function issueKeyOf(
  root: Record<string, unknown>,
  payload: Record<string, unknown> | null,
): string | null {
  const raw = firstDefined(payload?.['issueKey'], root['issueKey']);
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  if (key.length === 0 || key.length > 64) return null;
  return key;
}

/**
 * The first of two values that is there.
 *
 * @param first the first value
 * @param second the second value
 * @returns the value that is there, or `undefined` when neither is
 */
function firstDefined(first: unknown, second: unknown): unknown {
  return first !== undefined && first !== null ? first : second;
}

/**
 * A record, when the value is one.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not one
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return recordOf(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * The failure of a request that named no ticket, or asked for the wrong
 * shape.
 *
 * @param message the sentence the caller reads
 * @param expected the format the caller may pass to recover
 * @returns the failure
 */
function invalidInput(message: string, expected: string): McpToolError {
  return { code: 'invalid_input', message, expected };
}

/**
 * The message of whatever fell over.
 *
 * @param error what fell over
 * @returns the message of it
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
