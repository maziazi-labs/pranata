/**
 * The answer of the Decide modal, as the page receives it.
 *
 * The platform wraps the answer of a resolver in an envelope when it wants
 * to send metadata with it, and it sends the answer on its own when it does
 * not. The page does not know which of the two it got, so it reads both
 * shapes and takes the answer out of them.
 *
 * An answer that is neither shape is not an answer the page can show: the
 * page says that it could not tell, and it shows nothing it does not know.
 *
 * The view is **read**, not taken as it is: every field the page renders is
 * checked, because an answer that arrived half-formed would throw inside
 * the render — and a page that throws shows nothing at all, instead of the
 * sentence that says the app could not answer.
 */

import { isPullRequestStatus, isSentence } from '../../../../src/core/guards';
import { isLeadModalStage } from '../../../../src/core/decideModal';
import type {
  LeadModalDraft,
  LeadModalDrift,
  LeadModalDriftNotice,
  LeadModalGuideEntry,
  LeadModalGuideRead,
  LeadModalView,
} from '../../../../src/core/decideModal';

/**
 * The answer of the server, when there is one the page can show.
 *
 * @param response what the page received
 * @returns the view, or `null` when the response is not one
 */
export function readModalView(response: unknown): LeadModalView | null {
  if (!isRecord(response)) {
    return null;
  }
  const candidate = 'body' in response ? response.body : response;
  if (!isRecord(candidate)) {
    return null;
  }
  return readView(candidate);
}

/**
 * Reads the view of an answer.
 *
 * @param value the value to look at
 * @returns the view, or `null` when it is not one the page can show
 */
function readView(value: Record<string, unknown>): LeadModalView | null {
  if (!isLeadModalStage(value.stage)) {
    return null;
  }
  if (!isSentence(value.headline)) {
    return null;
  }
  const status = readNothingOrStatus(value.status);
  if (status === undefined) {
    return null;
  }
  const sentence = readNothingOrSentence(value.sentence);
  if (sentence === undefined) {
    return null;
  }
  const failures = readSentenceList(value.failures);
  if (failures === null) {
    return null;
  }
  const guide = readGuide(value.guide);
  if (guide === null) {
    return null;
  }
  const drift = readDrift(value.drift);
  if (drift === null) {
    return null;
  }
  const draft = readDraft(value.draft);
  if (draft === undefined) {
    return null;
  }
  return {
    stage: value.stage,
    status,
    headline: value.headline,
    guide,
    drift,
    failures,
    draft,
    sentence,
  };
}

/**
 * A text that says nothing, when the value is one.
 *
 * A value that is **absent** says nothing, and a value that is `null` says
 * nothing: the two are the same to the page, and both are the `null` the
 * core writes. A value that is neither is a value the page cannot read.
 *
 * @param value the value to look at
 * @returns the text, `null` when it says nothing, `undefined` when it is wrong
 */
function readNothingOrSentence(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  return isSentence(value) ? value : undefined;
}

/**
 * A status of the core, when the value is one.
 *
 * @param value the value to look at
 * @returns the status, `null` when there is none, `undefined` when it is wrong
 */
function readNothingOrStatus(value: unknown): LeadModalView['status'] | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return isPullRequestStatus(value) ? value : undefined;
}

/**
 * Whether a value is a list of sentences.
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
 * Reads the reading guide of an answer.
 *
 * A guide that is `unknown` carries the reason there is none, and a guide
 * that is `known` carries its entries — every one of them a sentence, for
 * the same reason the failures are.
 *
 * @param value the value to look at
 * @returns the guide, or `null` when it is not one the page can read
 */
function readGuide(value: unknown): LeadModalGuideRead | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.kind === 'unknown') {
    const reason = readNothingOrSentence(value.reason);
    if (reason === undefined || reason === null) {
      return null;
    }
    return { kind: 'unknown', reason };
  }
  if (value.kind !== 'known') {
    return null;
  }
  const summary = readNothingOrSentence(value.summary);
  if (summary === undefined || summary === null) {
    return null;
  }
  if (!Array.isArray(value.entries)) {
    return null;
  }
  const entries: LeadModalGuideEntry[] = [];
  for (const entry of value.entries) {
    const read = readGuideEntry(entry);
    if (read === null) {
      return null;
    }
    entries.push(read);
  }
  return { kind: 'known', entries, summary };
}

/**
 * Reads one entry of the reading guide.
 *
 * @param value the value to look at
 * @returns the entry, or `null` when it is not one the page can read
 */
function readGuideEntry(value: unknown): LeadModalGuideEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const path = readNothingOrSentence(value.path);
  const lookFor = readNothingOrSentence(value.lookFor);
  const question = readNothingOrSentence(value.question);
  if (
    path === undefined ||
    path === null ||
    lookFor === undefined ||
    lookFor === null ||
    question === undefined ||
    question === null
  ) {
    return null;
  }
  return { path, lookFor, question };
}

/**
 * Reads the drift of an answer.
 *
 * @param value the value to look at
 * @returns the drift, or `null` when it is not one the page can read
 */
function readDrift(value: unknown): LeadModalDrift | null {
  if (!isRecord(value)) {
    return null;
  }
  const reason = readNothingOrSentence(value.reason);
  if (reason === undefined) {
    return null;
  }
  if (!Array.isArray(value.notices)) {
    return null;
  }
  const notices: LeadModalDriftNotice[] = [];
  for (const notice of value.notices) {
    const read = readDriftNotice(notice);
    if (read === null) {
      return null;
    }
    notices.push(read);
  }
  const criteria = value.criteria === undefined ? [] : readSentenceList(value.criteria);
  if (criteria === null) {
    return null;
  }
  const read = value.read === undefined ? false : value.read === true;
  return { notices, reason, criteria, read };
}

/**
 * Reads one notice of drift.
 *
 * @param value the value to look at
 * @returns the notice, or `null` when it is not one the page can read
 */
function readDriftNotice(value: unknown): LeadModalDriftNotice | null {
  if (!isRecord(value)) {
    return null;
  }
  const summary = readNothingOrSentence(value.summary);
  if (summary === undefined || summary === null) {
    return null;
  }
  const kind = readNothingOrSentence(value.kind);
  if (kind === undefined || kind === null) {
    return null;
  }
  return { kind, summary };
}

/**
 * Reads the draft of an answer.
 *
 * A draft that is absent and a draft that is `null` are the same thing: the
 * modal has no draft to show. A draft that is neither is a value the page
 * cannot read, and it is refused.
 *
 * @param value the value to look at
 * @returns the draft, `null` when there is none, `undefined` when it is wrong
 */
function readDraft(value: unknown): LeadModalDraft | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.intent !== 'split' && value.intent !== 'fix') {
    return undefined;
  }
  const title = readNothingOrSentence(value.title);
  if (title === undefined) {
    return undefined;
  }
  const owner = readNothingOrSentence(value.suggestedOwner);
  if (owner === undefined) {
    return undefined;
  }
  const comment = readNothingOrSentence(value.comment);
  if (comment === undefined || comment === null) {
    return undefined;
  }
  const proposalId = readNothingOrSentence(value.proposalId);
  if (proposalId === undefined || proposalId === null) {
    return undefined;
  }
  const lines = readSentenceList(value.lines);
  if (lines === null) {
    return undefined;
  }
  return { intent: value.intent, title, lines, suggestedOwner: owner, comment, proposalId };
}

/**
 * Whether a value is an object.
 *
 * @param value the value to check
 * @returns whether the value is an object and not an array
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
