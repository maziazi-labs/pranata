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
 * - **The tool reads only after the caller passed the access check.** The
 *   ticket is asked for as the caller, and a caller that may not see it gets
 *   a `forbidden` failure that never says whether the ticket is there.
 *
 * The platform does not document the shape of the payload a Rovo action
 * receives, so the request is read tolerantly — the same way the tools of
 * the pull request app read theirs.
 */

import { readBrief } from '../modules/brief/briefCompiler';
import type { BriefAnswer } from '../modules/brief/briefCompiler';
import { canReadJiraIssue } from '../api/jira';
import { isAccountNotReadable } from '../api/permissions';
import { parsePrBrief } from '../../../../src/core/pranataBrief';
import type { BriefRule } from '../../../../src/core/pranataBrief';
import {
  firstMcpValue,
  mcpJson,
  mcpMessage,
  readMcpRequest as readMcpRequestOf,
} from '../../../../src/core/mcpTool';
import type {
  McpDetailLevel,
  McpRequestEnvelope,
  McpRequestRead as CoreMcpRequestRead,
  McpRequestVocabulary,
  McpToolError as CoreMcpToolError,
  McpToolErrorCode as CoreMcpToolErrorCode,
  McpToolFailure as CoreMcpToolFailure,
  McpToolResult as CoreMcpToolResult,
  McpToolSuccess,
} from '../../../../src/core/mcpTool';
import type { Degradation } from '../../../../src/core/types';

/**
 * What went wrong, in the words a caller branches on.
 *
 * - `invalid_input` — the request does not name a ticket, or `detailLevel`
 *   is not one of the two.
 * - `forbidden` — the caller may not see the ticket: the app answers the
 *   same way whether the ticket is there or not.
 * - `run_failed` — something fell over that was not planned for.
 */
export type McpToolErrorCode = CoreMcpToolErrorCode | 'forbidden';

/** What went wrong, in the words a caller reads. */
export type McpToolError<Code extends string = McpToolErrorCode> = CoreMcpToolError<Code>;

/** An answer a tool gave. */
export type { McpToolSuccess };

/** A failure a tool gave. */
export type McpToolFailure<Code extends string = McpToolErrorCode> = CoreMcpToolFailure<Code>;

/** What a tool returns: an answer or a failure, never an exception. */
export type McpToolResult<T, Code extends string = McpToolErrorCode> = CoreMcpToolResult<T, Code>;

/** How much of the answer the caller wants. */
export type { McpDetailLevel };

/** The request of the tool, as it was read. */
export interface McpRequest {
  /** The key of the ticket, such as `PROJ-114`. */
  readonly issueKey: string;
  /** How much of the answer the caller wants. */
  readonly detailLevel: McpDetailLevel;
}

/** The request of the tool, or the failure that stands in for it. */
export type McpRequestRead = CoreMcpRequestRead<McpRequest>;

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
 * The sentence that says the caller may not read the ticket.
 *
 * One sentence for every cause — no permission on the ticket, or no consent
 * for the app — so that the answer never says whether the ticket is there.
 */
export const REASON_MCP_FORBIDDEN =
  "Couldn't compile the brief — the caller has no permission on this ticket, or the app was given no consent to read it; see apps/site/src/rovo/README.md.";

/** The sentence that says the access to the ticket could not be checked. */
export const REASON_MCP_ACCESS_UNKNOWN =
  "Couldn't compile the brief — the access to the ticket could not be checked.";

/**
 * The handler of the tool.
 *
 * @param input what the platform delivered
 * @returns the answer, as JSON
 */
export const compilePrBrief = async (input: unknown): Promise<string> =>
  mcpJson(await compilePrBriefResult(input));

/**
 * Answers what the brief of a ticket is.
 *
 * The compiler is the compiler of the panel: the tool does not read Jira
 * itself, and it does not decide anything of its own.
 *
 * The ticket is read only after the caller passed the access check: the app
 * may see a ticket the caller may not, and a tool that reads it anyway would
 * hand over what the caller is not allowed to see.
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
    const access = await canReadJiraIssue(read.request.issueKey);
    if (!access.ok) {
      if (isAccountNotReadable(access.failure)) {
        // One sentence for both causes: an answer that named the cause would
        // tell the caller whether the ticket is there.
        return {
          ok: false,
          tool: TOOL,
          error: { code: 'forbidden', message: REASON_MCP_FORBIDDEN },
        };
      }
      // The check itself could not be carried out: the ticket is not read,
      // and the answer says so rather than pretending there is a brief.
      return { ok: true, tool: TOOL, data: unknownBriefData(read.request.issueKey) };
    }

    // The compiler of the panel is the compiler of the tool: the tool does
    // not read Jira itself, and it decides nothing of its own.
    const answer = await readBrief(read.request.issueKey);

    return { ok: true, tool: TOOL, data: briefDataOf(answer, read.request.detailLevel) };
  } catch (error) {
    console.warn(`pranata: the mcp brief tool fell over: ${mcpMessage(error)}`);
    return {
      ok: false,
      tool: TOOL,
      error: { code: 'run_failed', message: "Couldn't compile the brief — the app fell over." },
    };
  }
}

/**
 * The answer for a ticket whose access could not be checked.
 *
 * The shape is the shape of a ticket that could not be read: no envelope, no
 * digest, no counts, and a reason that names the check and not the ticket.
 *
 * @param issueKey the key of the ticket
 * @returns the answer
 */
function unknownBriefData(issueKey: string): BriefData {
  return {
    outcome: 'unknown',
    reason: REASON_MCP_ACCESS_UNKNOWN,
    issueKey,
    digest: null,
    envelope: null,
    criteriaCount: 0,
    rulesCount: 0,
    outOfScopeCount: 0,
    degraded: [{ status: 'unknown', reason: REASON_MCP_ACCESS_UNKNOWN }],
  };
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
 * The sentences of this app, in its own voice.
 */
const VOCABULARY: McpRequestVocabulary = {
  noTarget: { message: REASON_MCP_NO_TARGET, expected: EXPECTED_MCP_TARGET },
  badDetailLevel: { message: REASON_MCP_BAD_DETAIL_LEVEL, expected: EXPECTED_MCP_DETAIL_LEVEL },
};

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
  return readMcpRequestOf(input, VOCABULARY, readTarget);
}

/**
 * The key of the ticket the request names.
 *
 * @param envelope the request the platform delivered
 * @returns the key of the ticket, or `null` when the request names none
 */
function readTarget(envelope: McpRequestEnvelope): { readonly issueKey: string } | null {
  const raw = firstMcpValue(envelope.payload?.['issueKey'], envelope.root['issueKey']);
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  if (key.length === 0 || key.length > 64) return null;
  return { issueKey: key };
}
