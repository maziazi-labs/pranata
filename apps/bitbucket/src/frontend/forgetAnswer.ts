/**
 * The answer of the forget surface, as the page receives it.
 *
 * The platform wraps the answer of a resolver in an envelope when it wants
 * to send metadata with it, and it sends the answer on its own when it does
 * not. The page does not know which of the two it got, so it reads both
 * shapes and takes the answer out of them.
 *
 * The view is **read**, not taken as it is: every field the page renders is
 * checked, because an answer that arrived half-formed would throw inside
 * the render — and a page that throws shows nothing at all, instead of the
 * sentence that says the app could not answer.
 */

import { isSentence } from '../../../../src/core/guards';
import { isForgetScopeKind, isForgetStage } from '../../../../src/core/forgetSurface';
import type {
  ForgetProposalView,
  ForgetRemovedRow,
  ForgetReportView,
  ForgetScope,
  ForgetSurfaceView,
} from '../../../../src/core/forgetSurface';

/**
 * The answer of the server, when there is one the page can show.
 *
 * @param response what the page received
 * @returns the view, or `null` when the response is not one
 */
export function forgetAnswerOf(response: unknown): ForgetSurfaceView | null {
  if (!isRecord(response)) {
    return null;
  }
  const candidate = 'body' in response ? response.body : response;
  if (!isRecord(candidate)) {
    return null;
  }
  if (!isForgetStage(candidate.stage)) {
    return null;
  }
  if (!isSentence(candidate.sentence)) {
    return null;
  }
  const scopes = readScopeKinds(candidate.scopes);
  if (scopes === null) {
    return null;
  }
  const proposal = readProposal(candidate.proposal);
  if (proposal === undefined) {
    return null;
  }
  const report = readReport(candidate.report);
  if (report === undefined) {
    return null;
  }
  return { stage: candidate.stage, scopes, sentence: candidate.sentence, proposal, report };
}

/**
 * Reads the scopes the surface offers.
 *
 * @param value the value to look at
 * @returns the scopes, or `null` when it is not a list the page can read
 */
function readScopeKinds(value: unknown): ForgetSurfaceView['scopes'] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const scopes: ForgetSurfaceView['scopes'] = [];
  for (const entry of value) {
    if (!isForgetScopeKind(entry)) {
      return null;
    }
    scopes.push(entry);
  }
  return scopes;
}

/**
 * Reads the proposal of an answer.
 *
 * A proposal that is absent and one that is `null` are the same thing: there
 * is nothing to confirm. A proposal that is neither is a value the page
 * cannot read, and it is refused.
 *
 * @param value the value to look at
 * @returns the proposal, `null` when there is none, `undefined` when it is wrong
 */
function readProposal(value: unknown): ForgetProposalView | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const scope = readScope(value.scope);
  if (scope === null) {
    return undefined;
  }
  const proposalId = readSentence(value.proposalId);
  const wouldRemove = readSentence(value.wouldRemove);
  if (proposalId === undefined || wouldRemove === undefined) {
    return undefined;
  }
  return { scope, proposalId, wouldRemove };
}

/**
 * Reads the report of an answer.
 *
 * @param value the value to look at
 * @returns the report, `null` when there is none, `undefined` when it is wrong
 */
function readReport(value: unknown): ForgetReportView | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if (!isForgetScopeKind(value.scope)) {
    return undefined;
  }
  const requestedBy = readSentence(value.requestedBy);
  if (requestedBy === undefined) {
    return undefined;
  }
  const removed = readRemovedRows(value.removed);
  if (removed === null) {
    return undefined;
  }
  if (!isCount(value.removedTotal)) {
    return undefined;
  }
  const failed = readSentenceList(value.failed);
  if (failed === null) {
    return undefined;
  }
  const notRemoved = readSentenceList(value.notRemoved);
  if (notRemoved === null) {
    return undefined;
  }
  return {
    scope: value.scope,
    requestedBy,
    removed,
    removedTotal: value.removedTotal,
    failed,
    notRemoved,
  };
}

/**
 * Reads the rows a delete removed.
 *
 * @param value the value to look at
 * @returns the rows, or `null` when it is not a list the page can read
 */
function readRemovedRows(value: unknown): ForgetRemovedRow[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const rows: ForgetRemovedRow[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      return null;
    }
    const table = readSentence(entry.table);
    if (table === undefined || !isCount(entry.rows)) {
      return null;
    }
    rows.push({ table, rows: entry.rows });
  }
  return rows;
}

/**
 * Reads the scope of a proposal.
 *
 * @param value the value to look at
 * @returns the scope, or `null` when it is not one the page can read
 */
function readScope(value: unknown): ForgetScope | null {
  if (!isRecord(value) || !isForgetScopeKind(value.kind)) {
    return null;
  }
  if (value.kind === 'installation') {
    return { kind: 'installation' };
  }
  const repoUuid = readSentence(value.repoUuid);
  if (repoUuid === undefined) {
    return null;
  }
  if (value.kind === 'repository') {
    return { kind: 'repository', repoUuid };
  }
  if (!isCount(value.prId) || value.prId <= 0) {
    return null;
  }
  return { kind: 'pull-request', repoUuid, prId: value.prId };
}

/**
 * A sentence, when the value is one.
 *
 * @param value the value to look at
 * @returns the sentence, or `undefined` when it is not one
 */
function readSentence(value: unknown): string | undefined {
  return isSentence(value) ? value : undefined;
}

/**
 * A list of sentences, when the value is one.
 *
 * @param value the value to look at
 * @returns the list, or `null` when it is not one the page can read
 */
function readSentenceList(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const sentences: string[] = [];
  for (const entry of value) {
    if (!isSentence(entry)) {
      return null;
    }
    sentences.push(entry);
  }
  return sentences;
}

/**
 * Whether a value is a count of rows: a whole number that is not negative.
 *
 * @param value the value to look at
 * @returns whether it is a count
 */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Whether a value is an object.
 *
 * @param value the value to look at
 * @returns whether it is an object and not an array
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
