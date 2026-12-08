/**
 * The contract every MCP tool of Pranata answers with.
 *
 * Two apps expose MCP tools — the app that reads Bitbucket and the app that
 * reads Jira — and the platform will not let one app hold a pull request
 * scope and a site scope at the same time, so the two halves cannot share a
 * module of their own. What they may share is the core: this file is the one
 * place where the shape of an MCP answer and the reading of an MCP request
 * live, so the two apps answer in one shape and read a request in one way.
 *
 * The rules, in one place:
 *
 * - **An answer is an envelope.** `{ok, tool, data}` on a success and
 *   `{ok, tool, error}` on a failure. A handler never throws: a failure is
 *   an object with a code, a sentence and — where one exists — the format a
 *   caller may pass to recover.
 * - **The error codes belong to the app.** The codes are a parameter of the
 *   error, so the app that reads Bitbucket may answer `not_checked` and the
 *   app that reads Jira may answer `invalid_input`, while the shape of the
 *   envelope stays the same for both.
 * - **A request is read tolerantly.** The platform does not document the
 *   shape of the payload a Rovo action receives, so the input may be an
 *   object, an object under `payload`, or a JSON string of either, and every
 *   field may be missing.
 * - **A request that says nothing is a failure, never a default.** A
 *   `detailLevel` that is neither `compact` nor `full` — a `null` included —
 *   is an `invalid_input` failure, because a caller that asked for the wrong
 *   thing has to be told so.
 *
 * The module is pure: it imports nothing from `@forge/*` and reads nothing,
 * so it is unit-tested without a tunnel, a dev site or a quota.
 */

/**
 * The codes an MCP tool of Pranata may answer with.
 *
 * These are the codes both apps use. An app may answer more of its own —
 * the app that reads Bitbucket also answers `not_checked`, `cache_missing`
 * and `store_unreadable` — and it says so by passing its own union as the
 * parameter of the error.
 */
export type McpToolErrorCode = 'invalid_input' | 'run_failed';

/** What went wrong, in the words a caller reads. */
export interface McpToolError<Code extends string = McpToolErrorCode> {
  /** What went wrong, in the words a caller branches on. */
  readonly code: Code;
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
export interface McpToolFailure<Code extends string = McpToolErrorCode> {
  /** Whether the tool answered. */
  readonly ok: false;
  /** The tool that failed. */
  readonly tool: string;
  /** What went wrong. */
  readonly error: McpToolError<Code>;
}

/** What a tool returns: an answer or a failure, never an exception. */
export type McpToolResult<T, Code extends string = McpToolErrorCode> =
  | McpToolSuccess<T>
  | McpToolFailure<Code>;

/** How much of the answer the caller wants. */
export type McpDetailLevel = 'compact' | 'full';

/** A sentence and the format a caller may pass to recover from it. */
export interface McpFailureSentence {
  /** The sentence a caller reads. */
  readonly message: string;
  /** The format a caller may pass to recover. */
  readonly expected: string;
}

/**
 * The sentences of an app.
 *
 * The two apps speak in different voices — one answers about a pull
 * request, the other about a ticket — so the sentences stay with the app
 * and only their shape comes from here.
 */
export interface McpRequestVocabulary {
  /** The sentence and the format for a request that names no target. */
  readonly noTarget: McpFailureSentence;
  /** The sentence and the format for a detail level that is not one of the two. */
  readonly badDetailLevel: McpFailureSentence;
}

/** The request as it was read: the record the platform delivered, and its payload. */
export interface McpRequestEnvelope {
  /** The request the platform delivered. */
  readonly root: Record<string, unknown>;
  /** The request under `payload`, when it carries one. */
  readonly payload: Record<string, unknown> | null;
}

/**
 * The request of a tool, or the failure that stands in for it.
 *
 * The request carries the level the caller asked for, so the shape of a
 * request is the shape the app reads, plus that level.
 */
export type McpRequestRead<TRequest> =
  | { readonly ok: true; readonly request: TRequest }
  | { readonly ok: false; readonly error: McpToolError<'invalid_input'> };
/**
 * A record, when the value is one.
 *
 * The platform does not document whether it delivers a payload as an object
 * or as text, so a JSON string of an object is read as one too.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not one
 */
export function mcpRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return mcpRecord(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * The first of several values that is there.
 *
 * A value that is `null` is not there: a field the platform left empty says
 * nothing, so the next one is read instead.
 *
 * @param values the values to look at, in order
 * @returns the value, or `undefined` when none is there
 */
export function firstMcpValue(...values: (unknown | undefined)[]): unknown {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

/**
 * The first of several values that is a text.
 *
 * @param values the values to look at, in order
 * @returns the text, or `null` when none is one
 */
export function firstMcpString(...values: (unknown | undefined)[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}

/**
 * The failure of a request that does not say what it means.
 *
 * @param message the sentence a caller reads
 * @param expected the format a caller may pass to recover
 * @returns the failure
 */
export function mcpInvalidInput(message: string, expected: string): McpToolError<'invalid_input'> {
  return { code: 'invalid_input', message, expected };
}

/**
 * The message of what was thrown.
 *
 * @param error what was thrown
 * @returns the message, or a short line when there is none
 */
export function mcpMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}

/**
 * The answer of a tool, as JSON.
 *
 * @param result the answer, or the failure that stands in for it
 * @returns the answer as it travels
 */
export function mcpJson<T, Code extends string>(result: McpToolResult<T, Code>): string {
  return JSON.stringify(result);
}

/**
 * Reads the request of a tool, tolerantly.
 *
 * The input may be an object, an object under `payload`, or a JSON string of
 * either, and every field may be missing. The app says what a target is by
 * reading it out of the envelope; the reader says everything else.
 *
 * A request that names no target is an `invalid_input` failure, and a
 * `detailLevel` that is neither of the two is an `invalid_input` failure
 * too — never a silent default, because a caller that asked for the wrong
 * thing has to be told so.
 *
 * @param input what the platform delivered
 * @param vocabulary the sentences of the app
 * @param readTarget the app's own reading of the target the request names
 * @returns the request, or the failure that stands in for it
 */
export function readMcpRequest<TTarget extends object>(
  input: unknown,
  vocabulary: McpRequestVocabulary,
  readTarget: (envelope: McpRequestEnvelope) => TTarget | null,
): McpRequestRead<TTarget & { readonly detailLevel: McpDetailLevel }> {
  const root = mcpRecord(input);
  if (root === null) {
    return {
      ok: false,
      error: mcpInvalidInput(vocabulary.noTarget.message, vocabulary.noTarget.expected),
    };
  }

  const envelope: McpRequestEnvelope = { root, payload: mcpRecord(root['payload']) };

  const target = readTarget(envelope);
  if (target === null) {
    return {
      ok: false,
      error: mcpInvalidInput(vocabulary.noTarget.message, vocabulary.noTarget.expected),
    };
  }

  const detailLevel = detailLevelOf(envelope);
  if (detailLevel === null) {
    return {
      ok: false,
      error: mcpInvalidInput(vocabulary.badDetailLevel.message, vocabulary.badDetailLevel.expected),
    };
  }

  return {
    ok: true,
    request: { ...target, detailLevel } as TTarget & { readonly detailLevel: McpDetailLevel },
  };
}

/**
 * The detail level the request asks for.
 *
 * The level under `payload` comes first, and the one at the root comes
 * second. A level that is neither `compact` nor `full` is no level at all:
 * the caller asked for something the tool cannot give, and it has to be told
 * so rather than be given a default.
 *
 * A level that is `null` says nothing — the caller wrote the field down and
 * did not fill it in — so the other place may still name the level that is.
 * A level that is `null` in the last place that could name one is a failure:
 * the caller named a level the tool cannot give, and it has to be told so
 * rather than be given a default.
 *
 * @param envelope the request as it was read
 * @returns the level, or `null` when the request asks for one of the two
 */
function detailLevelOf(envelope: McpRequestEnvelope): McpDetailLevel | null {
  const underPayload = envelope.payload?.['detailLevel'];
  const asked =
    underPayload !== undefined && underPayload !== null ? underPayload : envelope.root['detailLevel'];
  if (asked === undefined) {
    return 'compact';
  }
  if (asked === 'compact' || asked === 'full') return asked;
  return null;
}
