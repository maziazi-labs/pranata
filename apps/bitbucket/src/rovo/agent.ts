/**
 * The Rovo Chat agent of Pranata.
 *
 * The agent answers exactly one question — *what did the check find in this
 * pull request?* — and it answers it from what the app already knows. The
 * rules, in one place:
 *
 * - **The panel is the truth.** The verdict is the one the Bitbucket panel
 *   shows, read through the panel's own reader (`readPrState`) and built by
 *   the panel's own rules (`toPanelView`). The agent decides nothing of its
 *   own about a pull request, and it never re-implements a key, a digest or
 *   a verdict shape: the store and the core own those.
 * - **The check runs only on a miss.** A pull request the app has already
 *   checked is answered out of the store: no model, no token, no call. A
 *   pull request nobody has checked is checked — the way the panel's button
 *   checks it, with the same reader and the same pipeline — and the answer
 *   is what that check produced.
 * - **A thing that could not be told is `unknown`.** A store that could not
 *   be read, a request that named no pull request, a check that could not
 *   run and a run that fell over are all `unknown` with the reason named.
 *   None of them is a pass, and none of them blocks anything (R9).
 * - **The answer is grounded.** Every file path, ticket key and page title
 *   the answer names is one the app read out of the store — the cached
 *   verdict of the last model run of that pull request. The agent never
 *   names a file, a ticket or a page it did not read (R12).
 * - **Nothing changes without a person.** The agent reads. It never
 *   approves, never merges and never assigns: a request that asks for one of
 *   those is refused, and the refusal is a sentence a person reads.
 * - **The handler never throws.** The payload of a Rovo action is not
 *   documented, so it is read tolerantly — as an object, as a JSON string or
 *   as a plain sentence — and a failure is an answer, not an exception.
 *
 * What could not be verified is written down in `src/rovo/README.md`: the
 * shape of the payload a Rovo action receives, and the shape of the answer
 * it expects back, are not in the SDK and were not measured on a live
 * install.
 */

import type { PanelAnswer, PanelStateRead } from '../../../../src/core/checkPanel';
import { verdictFindings } from '../../../../src/core/checkVerdict';
import { issueKeyIn } from '../../../../src/core/issueKey';
import {
  readPanelContextTarget,
  readPanelPayloadTarget,
  readPanelWorkspace,
} from '../../../../src/core/panelContext';
import { repositoryRefOf } from '../api/repositoryRef';
import type { CheckOutcome, Degradation, PullRequestStatus, PrRef } from '../../../../src/core/types';
import { unwrapUuid } from '../../../../src/core/uuid';
import {
  actionScope,
  eventScope,
  pressScope,
  readAuditCache,
  readLastLlmRun,
  readPrState,
} from '../../../../src/data/kvsStore';
import type { CacheRead, LlmRunRead, WriteScope } from '../../../../src/data/kvsStore';
import { cachedAuditParser } from '../../../../src/llm/schemas';
import type { CachedAudit, PrAudit } from '../../../../src/llm/schemas';
import { toPanelView } from '../modules/check/panel';
import { runCheck } from '../modules/check/pipeline';
import type { CheckRunResult } from '../modules/check/pipeline';

/**
 * The state-mutating actions the agent refuses to carry out.
 *
 * The set is closed: an action that is not on it is not an action the agent
 * knows how to refuse, and it is not one it may carry out either.
 */
export const MUTATING_ACTIONS = ['approve', 'merge', 'assign', 'send-back', 'split'] as const;

/** One of the actions the agent refuses to carry out. */
export type MutatingAction = (typeof MUTATING_ACTIONS)[number];

/**
 * Where the answer came from.
 *
 * - `cache` — the store already held the verdict; nothing was run.
 * - `check` — the check ran, because the store held nothing.
 * - `none` — no verdict could be read at all.
 */
export type AnswerSource = 'cache' | 'check' | 'none';

/** The request of the agent, as it was read. */
export interface AgentRequest {
  /** The pull request the request is about, when it names one. */
  readonly pr: PrRef | null;
  /** The words of the request. */
  readonly question: string;
  /** Whether the request carries an explicit confirmation. */
  readonly confirmed: boolean;
  /** The state-mutating action the request asks for, when it asks for one. */
  readonly mutation: MutatingAction | null;
}

/** What the agent answers. */
export interface AgentAnswer {
  /** The readable answer, as Rovo shows it. */
  readonly answer: string;
  /** What the check concluded, in the vocabulary of the core. */
  readonly outcome: CheckOutcome;
  /** The status the state held, when there was one. */
  readonly status: PullRequestStatus | null;
  /** The things to fix, as the panel shows them. */
  readonly failures: string[];
  /** The pull request the answer is about, when there is one. */
  readonly pr: PrRef | null;
  /** Where the answer came from. */
  readonly source: AnswerSource;
  /** The files the cached verdict is about. */
  readonly files: string[];
  /** The tickets the cached verdict names. */
  readonly jiraKeys: string[];
  /** The pages the cached verdict names. */
  readonly confluenceTitles: string[];
  /** What the run could not tell. */
  readonly degradations: Degradation[];
  /** The panel's own answer, verbatim. */
  readonly panel: PanelAnswer | null;
}

/** The sentences the agent says. */
export const REASON_AGENT_NO_TARGET =
  "Couldn't check this one — the agent could not tell which pull request this is about.";

export const REASON_AGENT_NO_SCOPE =
  "Couldn't check this one — the check could not be run from this chat, because the request carried no action marker.";

export const REASON_AGENT_RUN_FAILED =
  "Couldn't check this one — the check could not be run.";

export const REASON_AGENT_FAILED =
  "Couldn't check this one — the app could not answer.";

/** The line that says what the answer is about. */
const LINE_ABOUT = 'Pranata Check';

/** The line that says what the answer is grounded in. */
const LINE_GROUNDED = 'Grounded in:';

/** The line that says what to fix. */
const LINE_FIX = 'What to fix:';

/**
 * The gerund of each action the agent refuses to carry out.
 *
 * The sentence a person reads is built from it, so every refusal says what
 * was refused in the same words.
 */
const MUTATION_GERUNDS: Record<MutatingAction, string> = {
  approve: 'approving this pull request',
  merge: 'merging this pull request',
  assign: 'assigning this pull request',
  'send-back': 'sending this pull request back',
  split: 'splitting this pull request',
};

/**
 * The phrases that ask for a state-mutating action.
 *
 * They are closed on purpose: a word that happens to appear in a question —
 * "what does the merge commit change?" — is not a request to merge, and a
 * refusal that fires on it would be worse than no refusal at all.
 */
const MUTATION_PHRASES: readonly { action: MutatingAction; pattern: RegExp }[] = [
  { action: 'approve', pattern: /\b(?:approve|approval of)\s+(?:this|the|my)?\s*(?:pull request|pr|it)\b/i },
  { action: 'merge', pattern: /\bmerge\s+(?:this|the|my)?\s*(?:pull request|pr|it)\b/i },
  { action: 'assign', pattern: /\bassign\s+(?:this|the|my)?\s*(?:pull request|pr|it|me)\b/i },
  { action: 'send-back', pattern: /\bsend\s+(?:this|the|my)?\s*(?:pull request|pr|it)(?:\s*#?\s*\d+)?\s+back\b/i },
  { action: 'split', pattern: /\bsplit\s+(?:this|the|my)?\s*(?:pull request|pr|the rest)\b/i },
  { action: 'approve', pattern: /\bauto[- ]?approve\b/i },
  { action: 'merge', pattern: /\bauto[- ]?merge\b/i },
];

/**
 * The phrases that confirm a request.
 *
 * A confirmation is a word, not a tone: "confirmed", "I confirm", "do it",
 * "go ahead" and "proceed" are the words of a person who means it. Anything
 * else is not a confirmation, and a request without one is refused.
 */
const CONFIRMATION_PHRASES: readonly string[] = [
  'i confirm',
  'confirmed',
  'do it',
  'go ahead',
  'proceed',
];

/**
 * The fields that carry an explicit confirmation.
 *
 * A boolean field is a confirmation whatever the words say, because the
 * caller said it in a field and not in a sentence.
 */
const CONFIRMATION_FIELDS: readonly string[] = ['confirmed', 'confirm', 'confirmation'];

/**
 * The fields that name the action the request asks for.
 *
 * A field is read before the words: a caller that names the action it wants
 * has said more than a sentence could.
 */
const ACTION_FIELDS: readonly string[] = ['action', 'intent', 'operation'];

/**
 * Reads the request of the agent.
 *
 * The payload of a Rovo action is not documented, so every field is read
 * tolerantly: the request may be an object, an object under `payload`, a
 * JSON string of either, or a plain sentence. The pull request is named by
 * the platform's own context first, then by the payload, and the number may
 * be in the words of the request ("audit PR #45").
 *
 * @param input what the platform delivered
 * @returns what the request asks for
 */
export function readAgentRequest(input: unknown): AgentRequest {
  const { payload, context, text } = readInput(input);

  const pr = targetOf(payload, context, text);
  const confirmed = isConfirmed(payload, text);
  const mutation = mutationOf(payload, text);

  return { pr, question: text, confirmed, mutation };
}

/**
 * Answers the request of the agent.
 *
 * The answer is the panel's verdict, read through the panel's own reader,
 * and the check runs only when the store holds no verdict at all. A failure
 * of any kind is an answer that says so — this function never throws.
 *
 * @param input what the platform delivered
 * @returns what the agent answers
 */
export async function answerAgent(input: unknown): Promise<AgentAnswer> {
  try {
    return await answer(input);
  } catch (error) {
    // The handler of a Rovo action must not throw: a failure is a sentence a
    // person reads, not an exception the platform turns into an error.
    console.warn(`pranata: the rovo agent could not answer: ${messageOf(error)}`);
    return {
      answer: REASON_AGENT_FAILED,
      outcome: 'unknown',
      status: null,
      failures: [],
      pr: null,
      source: 'none',
      files: [],
      jiraKeys: [],
      confluenceTitles: [],
      degradations: [{ status: 'unknown', reason: REASON_AGENT_FAILED }],
      panel: null,
    };
  }
}

/**
 * The handler of the Rovo action.
 *
 * It returns the readable answer, because that is the shape the tutorial
 * of the platform shows an action returning. The structured answer is one
 * call away, for a caller that wants the verdict rather than the sentence.
 *
 * @param input what the platform delivered
 * @returns the readable answer
 */
export const handler = async (input: unknown): Promise<string> => {
  const answer = await answerAgent(input);
  return answer.answer;
};

/**
 * The answer of the agent, as the rules above describe it.
 *
 * @param input what the platform delivered
 * @returns what the agent answers
 */
async function answer(input: unknown): Promise<AgentAnswer> {
  const request = readAgentRequest(input);

  // A request that asks for a state-mutating action is refused before
  // anything is read: the agent does not approve, merge or assign, and it
  // says so instead of doing half of it.
  if (request.mutation !== null) {
    return await refusal(request);
  }

  if (request.pr === null) {
    return unknownAnswer(null, REASON_AGENT_NO_TARGET);
  }

  const target = request.pr;
  const read = await readPrState(target.repoUuid, target.prId);

  if (read.kind === 'found') {
    // **The cache hit.** The store holds the verdict of the check, so the
    // check is not run: no model, no token, no call. The answer is the
    // panel's answer, built by the panel's own rules.
    const grounding = await readGrounding(target);
    return answerFrom(panelAnswerOf(read, []), grounding, 'cache', target, []);
  }

  if (read.kind !== 'missing') {
    // The store could not be read, or what it holds is not a state. The
    // panel says `unknown` about that, and so does the agent: a check that
    // could not read what it remembers is not a check that found nothing.
    return answerFrom(panelAnswerOf(read, []), EMPTY_GROUNDING, 'none', target, []);
  }

  // **The cache miss.** Nobody has checked this pull request, so the check
  // runs — the way the panel's button runs it: the same reader, the same
  // pipeline, the cooldown of the burst of pushes ignored.
  const scope = scopeOf(input);
  if (scope === null) {
    // The app hands out three scopes and only three, and a request that
    // carries none of their markers is not a request the app may write for.
    // The agent says so rather than writing without one.
    return unknownAnswer(target, REASON_AGENT_NO_SCOPE);
  }

  let result: CheckRunResult;
  try {
    result = await runCheck({
      // The workspace comes with the target: the platform answers a
      // repository under its workspace and its slug and never under the
      // repository alone.
      repository: repositoryRefOf(target.repoUuid, { workspace: target.workspace }),
      pr: { repoUuid: target.repoUuid, prId: target.prId },
      scope,
      bypassCooldown: true,
    });
  } catch (error) {
    console.warn(`pranata: the rovo agent could not run the check: ${messageOf(error)}`);
    const after = await readPrState(target.repoUuid, target.prId);
    return answerFrom(
      panelAnswerOf(after, []),
      EMPTY_GROUNDING,
      'check',
      target,
      [{ status: 'unknown', reason: REASON_AGENT_RUN_FAILED }],
    );
  }

  // The state is read again, because the run may have written it: the answer
  // is what the store holds now, not what it held before.
  const after = await readPrState(target.repoUuid, target.prId);
  const grounding = await readGrounding(target);
  return answerFrom(
    panelAnswerOf(after, result.degradations),
    withVerdictKeys(grounding, result),
    'check',
    target,
    result.degradations,
  );
}

/**
 * The grounding of a run, with the tickets the run's own verdict names.
 *
 * The findings of the check carry the key of the ticket they are about, so
 * the key is exact here: the run read the ticket, and the key it found is
 * the one the answer names.
 *
 * @param grounding what the cached verdict is about
 * @param result what the run concluded
 * @returns the grounding, with the tickets of the run
 */
function withVerdictKeys(grounding: Grounding, result: CheckRunResult): Grounding {
  const keys: string[] = [...grounding.jiraKeys];
  for (const finding of verdictFindings(result.verdict)) {
    if (finding.issueKey !== undefined) {
      keys.push(finding.issueKey);
    }
  }
  return { ...grounding, jiraKeys: unique(keys) };
}

/**
 * The answer that refuses a state-mutating action.
 *
 * The refusal is a sentence a person reads, and it says two things: that
 * nothing was done, and why. A request that carried no explicit
 * confirmation is refused on that ground alone; a request that carried one
 * is refused on the ground that the decision is a person's — and the verdict
 * of the check is read anyway, because that is what the person needs to make
 * the decision themselves.
 *
 * @param request what the request asked for
 * @returns the refusal, and the verdict when it could be read
 */
async function refusal(request: AgentRequest): Promise<AgentAnswer> {
  const action = request.mutation;
  if (action === null) {
    return unknownAnswer(request.pr, REASON_AGENT_NO_TARGET);
  }
  const gerund = MUTATION_GERUNDS[action];

  if (!request.confirmed) {
    const reason = `Nothing was done — ${gerund} needs an explicit confirmation, and this request carried none.`;
    return {
      answer: reason,
      outcome: 'unknown',
      status: null,
      failures: [],
      pr: request.pr,
      source: 'none',
      files: [],
      jiraKeys: [],
      confluenceTitles: [],
      degradations: [],
      panel: null,
    };
  }

  const reason = `Nothing was done — ${gerund} is a person's decision in the pull request itself, even when you confirm it here.`;
  if (request.pr === null) {
    return {
      answer: reason,
      outcome: 'unknown',
      status: null,
      failures: [],
      pr: null,
      source: 'none',
      files: [],
      jiraKeys: [],
      confluenceTitles: [],
      degradations: [],
      panel: null,
    };
  }

  const read = await readPrState(request.pr.repoUuid, request.pr.prId);
  const grounding = await readGrounding(request.pr);
  const verdict = answerFrom(panelAnswerOf(read, []), grounding, 'cache', request.pr, []);
  return { ...verdict, answer: `${reason}\n${verdict.answer}` };
}

/**
 * The answer of a pull request nobody could tell anything about.
 *
 * @param pr the pull request, when the request named one
 * @param reason the sentence a person reads
 * @returns the answer
 */
function unknownAnswer(pr: PrRef | null, reason: string): AgentAnswer {
  return {
    answer: reason,
    outcome: 'unknown',
    status: null,
    failures: [],
    pr,
    source: 'none',
    files: [],
    jiraKeys: [],
    confluenceTitles: [],
    degradations: [{ status: 'unknown', reason }],
    panel: null,
  };
}

/**
 * The panel's answer, built from what the store answered.
 *
 * The panel reads the state with the store's own reader and builds the view
 * with the panel's own rules, and a read has no degradations of its own.
 *
 * @param read what the store answered
 * @param degradations what the run could not tell
 * @returns the panel's answer
 */
function panelAnswerOf(read: PanelStateRead, degradations: Degradation[]): PanelAnswer {
  return { view: toPanelView(read), degradations };
}

/**
 * What the cached verdict of a pull request is about.
 *
 * The grounding comes out of the store and out of nowhere else: the cached
 * verdict of the last model run of that pull request, read with the store's
 * own reader and the reasoning layer's own parser. A store that cannot be
 * reached, a run whose hashes are not known and a cache that holds nothing
 * are all the same thing here: there is no grounding to give.
 */
interface Grounding {
  /** The files the cached verdict is about. */
  readonly files: string[];
  /** The tickets the cached verdict names. */
  readonly jiraKeys: string[];
  /** The pages the cached verdict names. */
  readonly confluenceTitles: string[];
}

/** The grounding of a pull request nobody has an answer for. */
const EMPTY_GROUNDING: Grounding = { files: [], jiraKeys: [], confluenceTitles: [] };

/**
 * Reads the grounding of a pull request out of the store.
 *
 * Two reads, and the second one depends on the first: the record of the
 * last model run holds the hash of the diff and the digest of the context
 * the answer was reached for, and those two are what the cache of the
 * answer is keyed by.
 *
 * @param target the pull request
 * @returns what the cached verdict is about
 */
async function readGrounding(target: PrRef): Promise<Grounding> {
  let last: LlmRunRead;
  try {
    last = await readLastLlmRun(target.repoUuid, target.prId);
  } catch {
    return EMPTY_GROUNDING;
  }
  if (last.kind !== 'found') {
    return EMPTY_GROUNDING;
  }
  const diffHash = last.run.diffHash;
  const contextDigest = last.run.contextDigest;
  if (diffHash === null || contextDigest === null) {
    return EMPTY_GROUNDING;
  }

  let cached: CacheRead<CachedAudit>;
  try {
    cached = await readAuditCache(diffHash, contextDigest, cachedAuditParser);
  } catch {
    // The store could not be reached: a cache that cannot be read must not
    // look like a cache that holds nothing, and the answer says so by
    // grounding itself in nothing.
    return EMPTY_GROUNDING;
  }
  if (cached.kind !== 'hit') {
    return EMPTY_GROUNDING;
  }
  return groundingOf(cached.value.audit);
}

/**
 * What a cached verdict is about.
 *
 * The files are the ones the verdict names — the files of the covered
 * criteria, of the contradictions and of the claim about the intent of the
 * diff. The pages are the pages the verdict names. The tickets are the
 * keys the verdict names, read with the app's own reader, so that a key is
 * a key and never a word that looks like one.
 *
 * @param audit the cached verdict
 * @returns what the verdict is about
 */
function groundingOf(audit: PrAudit): Grounding {
  const files: string[] = [];
  for (const entry of audit.coveredCriteria) {
    files.push(...entry.files);
  }
  for (const entry of audit.contradictions) {
    files.push(...entry.files);
  }
  files.push(...audit.mixedIntent.files);

  const texts: string[] = [
    audit.summary,
    ...audit.coveredCriteria.map((entry) => entry.criterion),
    ...audit.uncoveredCriteria.map((entry) => entry.criterion),
    ...audit.uncoveredCriteria.map((entry) => entry.reason),
    ...audit.contradictions.map((entry) => entry.reason),
    audit.mixedIntent.reason,
  ];
  const jiraKeys: string[] = [];
  for (const text of texts) {
    const key = issueKeyIn(text);
    if (key !== null) {
      jiraKeys.push(key);
    }
  }

  return {
    files: unique(files),
    jiraKeys: unique(jiraKeys),
    confluenceTitles: unique(
      audit.contradictions.map((entry) => entry.document).filter((title) => title.length > 0),
    ),
  };
}

/**
 * The answer of the agent, built from the panel's answer and the grounding.
 *
 * @param panel the panel's answer
 * @param grounding what the cached verdict is about
 * @param source where the answer came from
 * @param pr the pull request
 * @param degradations what the run could not tell
 * @returns the answer
 */
function answerFrom(
  panel: PanelAnswer,
  grounding: Grounding,
  source: AnswerSource,
  pr: PrRef | null,
  degradations: Degradation[],
): AgentAnswer {
  const view = panel.view;
  const lines: string[] = [];

  const about = pr === null ? LINE_ABOUT : `${LINE_ABOUT} — PR #${pr.prId}`;
  lines.push(`${about}: ${view.badge}`);
  lines.push(view.headline);

  if (view.failures.length > 0) {
    lines.push(LINE_FIX);
    for (const failure of view.failures) {
      lines.push(`- ${failure}`);
    }
  }

  const grounded = groundingLines(grounding);
  if (grounded.length > 0) {
    lines.push(LINE_GROUNDED);
    lines.push(...grounded);
  }

  for (const degradation of degradations) {
    lines.push(degradation.reason);
  }

  return {
    answer: lines.join('\n'),
    outcome: outcomeOf(view.outcome, degradations),
    status: view.status,
    failures: view.failures,
    pr,
    source,
    files: grounding.files,
    jiraKeys: grounding.jiraKeys,
    confluenceTitles: grounding.confluenceTitles,
    degradations,
    panel,
  };
}

/**
 * What the answer concludes.
 *
 * The panel's outcome is the answer's outcome, with one exception: when the
 * agent knows that something failed — a run that fell over, a store that
 * could not be read — the outcome is `unknown` and not the panel's
 * `skipped`. A run that fell over is not a check that decided nothing about
 * this pull request, and it is never a pass (R9).
 *
 * @param outcome the outcome the panel concluded
 * @param degradations what the run could not tell
 * @returns what the answer concludes
 */
function outcomeOf(outcome: CheckOutcome, degradations: Degradation[]): CheckOutcome {
  return degradations.some((degradation) => degradation.status === 'unknown')
    ? 'unknown'
    : outcome;
}

/**
 * The lines that say what the answer is grounded in.
 *
 * @param grounding what the cached verdict is about
 * @returns the lines, empty when there is nothing to name
 */
function groundingLines(grounding: Grounding): string[] {
  const lines: string[] = [];
  if (grounding.files.length > 0) {
    lines.push(`- Files: ${grounding.files.join(', ')}`);
  }
  if (grounding.jiraKeys.length > 0) {
    lines.push(`- Tickets: ${grounding.jiraKeys.join(', ')}`);
  }
  if (grounding.confluenceTitles.length > 0) {
    lines.push(`- Confluence pages: ${grounding.confluenceTitles.join(', ')}`);
  }
  return lines;
}

/**
 * The scope the check runs under, when the request carries one.
 *
 * The app hands out three scopes and only three: the scope of an event, the
 * scope of an action and the scope of a press. The agent is not an event
 * handler and it is not the panel, so the scope it may take is the one of
 * an action — a person asked in chat and the platform marked the request as
 * one — or the one of a press, when the request names the panel's own
 * button. A request that carries no marker of its own gets no scope, and
 * the agent says that it could not run the check rather than writing
 * without one.
 *
 * @param input what the platform delivered
 * @returns the scope, or `null` when the request carries none
 */
function scopeOf(input: unknown): WriteScope | null {
  const root = record(input);
  const payload = root === null ? {} : (record(root['payload']) ?? root);

  try {
    return pressScope({ payload });
  } catch {
    // The request names no button of the panel.
  }

  const marker = actionMarkerOf(payload);
  if (marker !== null) {
    try {
      return actionScope({ payload: { actionId: marker } });
    } catch {
      // The store refused the scope.
    }
  }

  try {
    return eventScope(payload);
  } catch {
    // The request is not a pull request event.
  }

  return null;
}

/**
 * The marker of an action, wherever the request carries it.
 *
 * The platform marks the request it delivered, and the marker may sit at
 * the top of the payload or under `extension`. Only a marker the request
 * actually carries is read: the agent never writes one of its own, because
 * a marker is the platform's word for "a person asked".
 *
 * @param payload what the request carries
 * @returns the marker, or `null` when the request carries none
 */
function actionMarkerOf(payload: Record<string, unknown>): string | null {
  const extension = record(payload['extension']);
  for (const field of ['actionId', 'actionToken', 'actionVerb']) {
    for (const source of [payload, extension]) {
      if (source === null) continue;
      const value = source[field];
      if (typeof value === 'string' && value.length > 0) {
        return value;
      }
    }
  }
  return null;
}

/**
 * The pull request the request is about.
 *
 * The platform's own context comes first — it names the pull request the
 * chat is about — then the payload, and the number may be in the words of
 * the request when neither names it ("audit PR #45"). The repository comes
 * from the context, because the store keys everything by it.
 *
 * @param payload what the request carries
 * @param context what the platform delivered about the chat
 * @param text the words of the request
 * @returns the pull request, or `null` when none is named
 */
function targetOf(
  payload: Record<string, unknown>,
  context: Record<string, unknown>,
  text: string,
): PrRef | null {
  const fromContext = readPanelContextTarget(context);
  if (fromContext !== null) {
    return fromContext;
  }
  const workspace = readPanelWorkspace(context);

  const fromPayload = readPanelPayloadTarget(payload);
  if (fromPayload !== null) {
    return workspace === null ? fromPayload : { ...fromPayload, workspace };
  }

  const repoUuid = repoOf(context) ?? repoOf(payload);
  const prId = prIdOf(payload) ?? prIdInText(text);
  if (repoUuid === null || prId === null) {
    return null;
  }
  return workspace === null ? { repoUuid, prId } : { repoUuid, prId, workspace };
}

/**
 * The repository the request is about.
 *
 * @param source what the request carries
 * @returns the unwrapped uuid, or `null` when none is named
 */
function repoOf(source: Record<string, unknown>): string | null {
  const extension = record(source['extension']);
  const candidates: unknown[] = [
    record(extension?.['repository'])?.['uuid'],
    record(source['repository'])?.['uuid'],
    source['repositoryUuid'],
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const uuid = unwrapUuid(candidate).trim();
    if (uuid.length > 0 && !uuid.includes('{') && !uuid.includes('}')) {
      return uuid;
    }
  }
  return null;
}

/**
 * The number of the pull request the payload names.
 *
 * @param payload what the request carries
 * @returns the number, or `null` when none is named
 */
function prIdOf(payload: Record<string, unknown>): number | null {
  for (const field of ['prId', 'pullRequestId']) {
    const value = payload[field];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      return value;
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
}

/**
 * The number of the pull request the words of the request name.
 *
 * The number has to stand next to a word that names a pull request: "PR #45"
 * and "pull request 45" name one, and a bare number does not.
 *
 * @param text the words of the request
 * @returns the number, or `null` when none is named
 */
function prIdInText(text: string): number | null {
  const named = /\b(?:pull\s+request|pr)\s*#?\s*(\d+)/i.exec(text);
  const hashed = /#\s*(\d+)/.exec(text);
  const match = named ?? hashed;
  if (match === null) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * The state-mutating action the request asks for.
 *
 * @param payload what the request carries
 * @param text the words of the request
 * @returns the action, or `null` when the request asks for none
 */
function mutationOf(payload: Record<string, unknown>, text: string): MutatingAction | null {
  for (const field of ACTION_FIELDS) {
    const value = payload[field];
    if (typeof value !== 'string') continue;
    const named = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if ((MUTATING_ACTIONS as readonly string[]).includes(named)) {
      return named as MutatingAction;
    }
  }
  for (const phrase of MUTATION_PHRASES) {
    if (phrase.pattern.test(text)) {
      return phrase.action;
    }
  }
  return null;
}

/**
 * Whether the request carries an explicit confirmation.
 *
 * @param payload what the request carries
 * @param text the words of the request
 * @returns whether the request was confirmed
 */
function isConfirmed(payload: Record<string, unknown>, text: string): boolean {
  for (const field of CONFIRMATION_FIELDS) {
    const value = payload[field];
    if (value === true) {
      return true;
    }
    if (typeof value === 'string' && ['true', 'yes', 'confirmed'].includes(value.trim().toLowerCase())) {
      return true;
    }
  }
  const lower = text.toLowerCase();
  return CONFIRMATION_PHRASES.some((phrase) => lower.includes(phrase));
}

/**
 * The parts of the request that were read.
 */
interface ReadInput {
  /** What the request carries. */
  readonly payload: Record<string, unknown>;
  /** What the platform delivered about the chat. */
  readonly context: Record<string, unknown>;
  /** The words of the request. */
  readonly text: string;
}

/**
 * Reads the request tolerantly.
 *
 * The request may be an object, an object under `payload`, a JSON string of
 * either, or a plain sentence. A string that is not JSON is the words of
 * the request and nothing else.
 *
 * @param input what the platform delivered
 * @returns the parts of the request that were read
 */
function readInput(input: unknown): ReadInput {
  if (typeof input === 'string') {
    const parsed = parseJson(input);
    if (parsed === null) {
      return { payload: {}, context: {}, text: input };
    }
    return readInput(parsed);
  }

  const root = record(input);
  if (root === null) {
    return { payload: {}, context: {}, text: '' };
  }

  const payload = record(root['payload']) ?? root;
  const context = record(root['context']) ?? record(payload['context']) ?? {};
  const text = firstText(payload['message'], root['message'], payload['text']);

  return { payload, context, text };
}

/**
 * The first of several values that is a text.
 *
 * @param values the values to look at, in order
 * @returns the text, or an empty text when none is one
 */
function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return '';
}

/**
 * A value that is an object and not an array.
 *
 * @param value the value to look at
 * @returns the object, or `null` when the value is not one
 */
function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * A JSON value, when the text is JSON.
 *
 * @param text the text to read
 * @returns the value, or `null` when the text is not JSON
 */
function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * The texts of a list, without the empty ones and without the repeats.
 *
 * @param texts the texts
 * @returns the texts that are worth naming
 */
function unique(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const text of texts) {
    const trimmed = text.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    kept.push(trimmed);
  }
  return kept;
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
