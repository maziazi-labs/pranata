/**
 * The attribution of a bug to the pull request that probably caused it.
 *
 * A bug report names the files it is about. The Trace index knows which
 * merged pull request touched those files, and the **attribution** answers
 * one question: *which of those pull requests probably caused this bug?*
 *
 * The answer is made by two different hands:
 *
 * - the **candidates** come from the database and are deterministic: the
 *   most recent merged pull requests that touched the files or the modules
 *   the report names. The lookup lives in the data layer and stops at ten
 *   rows;
 * - the **ranking** comes from the model, on the cheaper class, and it is
 *   **grounded**: only a candidate may be named, and a pull request the
 *   model made up is dropped.
 *
 * The two states the answer can end in are written down here, because they
 * are not the same thing and must not look the same:
 *
 * - **`unknown`** — the model could not be reached, or the report names
 *   nothing to look for, or no pull request ever touched those files. No
 *   pull request is named as the cause and nothing is written down: a bug
 *   that is attributed to nobody is better than a bug that is attributed to
 *   a guess (R9).
 * - **`attributed`** — a pull request is named. It is either the verdict of
 *   the model (`source: 'model'`) or the **deterministic fallback**
 *   (`source: 'fallback'`): the candidates ranked by the moment they
 *   landed, which is what the answer is when the model answered but named
 *   none of the candidates. The source travels with the answer, so a
 *   fallback is never read as the verdict of the model.
 */

import { CHAR_PER_TOKEN, DEFAULT_TOKEN_BUDGET, estimateTokens } from '../../../../../src/core/contextPacker';
import { normalizePath } from '../../../../../src/core/pathOrder';
import type { Degradation } from '../../../../../src/core/types';
import { modulePrefixOf } from '../../../../../src/data/ownershipRepo';
import type { AttributionCandidate } from '../../../../../src/data/ownershipRepo';
import { runTool } from '../../../../../src/llm/client';
import type { BuiltPrompt } from '../../../../../src/llm/prompts';
import { BUG_RANKING_TOOL } from '../../../../../src/llm/schemas';
import type { ParseResult } from '../../../../../src/llm/schemas';

/**
 * The class of model that ranks the candidates.
 *
 * The ranking is a judgement about a short list of pull requests, and the
 * cheaper class is the one that answers it: the reading guide is the only
 * output of this app that is generative rather than a classification, and
 * it is the only one that is asked of the stronger class.
 */
export const BUG_RANKING_TIER = 'haiku' as const;

/**
 * The shape of a path in the text of a report.
 *
 * A path has at least one directory and a file name with an extension. The
 * characters that may be in a segment are the ones a repository uses.
 */
const PATH_PATTERN = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]{0,9}/g;

/**
 * How many characters of the summary of a candidate travel in the prompt.
 *
 * The summary of a pull request is a whole sentence and may be long; the
 * model needs to know what the pull request was about, not every word of
 * it, and the budget of the call is spent on the description of the bug.
 */
const MAX_SUMMARY_CHARS = 160;

/**
 * How many characters of the title of the bug travel in the prompt.
 */
const MAX_TITLE_CHARS = 200;

/**
 * The tokens that are kept for the separators of the sections.
 *
 * The budget is counted on the sections, and the sections are joined with
 * a blank line. The join is a few characters, and the room that is left
 * for the description of the bug has to hold them.
 */
const SEPARATOR_TOKENS = 4;

/** How plausible a pull request is as the cause of the bug. */
export type BugConfidence = 'low' | 'medium' | 'high';

/** One pull request of the ranking. */
export interface BugRankingEntry {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** How plausible it is as the cause. */
  confidence: BugConfidence;
  /** Why, in a sentence. */
  reason: string;
}

/** The ranking of the candidates, best first. */
export interface BugRanking {
  /** The pull requests, best first. */
  candidates: BugRankingEntry[];
  /** One sentence on what probably caused the bug. */
  summary: string;
}

/**
 * What the bug report is about.
 *
 * Both lists are worth looking for: the file that changed, and the module
 * around it.
 */
export interface BugScope {
  /** The paths of the files the report names. */
  paths: string[];
  /** The modules the report names. */
  modulePrefixes: string[];
}

/** What the attribution concluded. */
export interface AttributionResult {
  /** Whether a pull request was named as the cause. */
  outcome: 'attributed' | 'unknown';
  /** The pull request the bug is attributed to, when there is one. */
  cause: AttributionCandidate | null;
  /** The ranking, best first. */
  ranking: BugRankingEntry[];
  /** Where the ranking came from. */
  source: 'model' | 'fallback' | null;
  /** One sentence on what probably caused the bug. */
  summary: string | null;
  /** What could not be told. */
  degradations: Degradation[];
}

/**
 * The sentences the product says when the bug could not be attributed.
 *
 * They follow the shape the naming document fixes: "Couldn't attribute the
 * bug — <what was missing>."
 */
export const REASON_ATTRIBUTION_NO_SCOPE =
  "Couldn't attribute the bug — the report names no file and no module, and no trail was carried either.";
export const REASON_ATTRIBUTION_NO_CANDIDATES =
  "Couldn't attribute the bug — no merged pull request touched the files or the modules the report names.";
export const REASON_ATTRIBUTION_MODEL_UNAVAILABLE =
  "Couldn't attribute the bug — the model could not be reached, so no pull request is named as the cause.";
export const REASON_ATTRIBUTION_DROPPED =
  'The attribution left out a pull request that did not touch the files the report names.';
export const REASON_ATTRIBUTION_FALLBACK =
  'The cause is the most recent pull request that touched those files, not the verdict of the model.';

/**
 * The reason the model could not be reached is said with.
 *
 * @param reason the reason the reasoning layer gave
 * @returns the sentence
 */
export function attributionModelUnreadableSentence(reason: string): string {
  return `${REASON_ATTRIBUTION_MODEL_UNAVAILABLE} (${reason})`;
}

/**
 * Reads the ranking the model submitted.
 *
 * The model's answer is untrusted text (R11): every field is checked, and a
 * field of the wrong shape refuses the whole answer rather than being
 * repaired into something plausible. An empty text is refused in the same
 * way — the prompt asks for a sentence that names something, and an empty
 * one is a field the model left blank to look certain (R12).
 *
 * @param value the arguments of the tool call
 * @returns the ranking, or the reason it could not be read
 */
export function parseBugRanking(value: unknown): ParseResult<BugRanking> {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: 'not_a_ranking',
      detail: 'the model did not submit a ranking at all',
    };
  }

  const summary = readText(value['summary']);
  if (summary === null) {
    return {
      ok: false,
      code: 'summary_unreadable',
      detail: 'the model did not submit a summary of the cause',
    };
  }

  const raw = value['candidates'];
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      code: 'candidates_missing',
      detail: 'the model did not submit any candidate',
    };
  }

  const candidates: BugRankingEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return {
        ok: false,
        code: 'candidate_unreadable',
        detail: 'the model submitted something this version cannot read in the ranking',
      };
    }
    const prKey = readText(item['prKey']);
    const confidence = readConfidence(item['confidence']);
    const reason = readText(item['reason']);
    if (prKey === null || confidence === null || reason === null) {
      return {
        ok: false,
        code: 'candidate_unreadable',
        detail: 'the model submitted a pull request without a key, a confidence or a reason',
      };
    }
    candidates.push({ prKey, confidence, reason });
  }

  return { ok: true, value: { candidates, summary } };
}

/**
 * What the grounding gate did to a ranking.
 */
export interface GroundedBugRanking {
  /** The ranking, with the pull requests that are not candidates taken out. */
  ranking: BugRankingEntry[];
  /** The keys that were dropped because they are not candidates. */
  dropped: string[];
}

/**
 * Grounds a ranking in the candidates it may name.
 *
 * A pull request that is not a candidate is a pull request the model made
 * up, and it is taken out: the answer may only speak about the pull
 * requests that really touched the files of the report. A candidate the
 * model named twice is kept once, in the place it was named first.
 *
 * @param ranking the ranking the model submitted
 * @param candidates the pull requests the answer may name
 * @returns the grounded ranking, and the keys that were dropped
 */
export function groundBugRanking(
  ranking: BugRanking,
  candidates: readonly AttributionCandidate[],
): GroundedBugRanking {
  const known = new Set(candidates.map((candidate) => candidate.prKey));
  const kept: BugRankingEntry[] = [];
  const dropped: string[] = [];

  for (const entry of ranking.candidates) {
    if (!known.has(entry.prKey)) {
      if (!dropped.includes(entry.prKey)) dropped.push(entry.prKey);
      continue;
    }
    if (kept.some((keptEntry) => keptEntry.prKey === entry.prKey)) continue;
    kept.push(entry);
  }

  return { ranking: kept, dropped };
}

/**
 * The ranking of the candidates when the model names none of them.
 *
 * The fallback is **deterministic**: the candidates come from the database
 * most recent first, and the most recent one is the most likely of them.
 * The confidence is `low`, because a pull request that merely touched the
 * file is not a pull request that broke it.
 *
 * @param candidates the candidates, most recent first
 * @returns the ranking of the candidates, best first
 */
export function fallbackRanking(
  candidates: readonly AttributionCandidate[],
): BugRankingEntry[] {
  return candidates.map((candidate, index) => ({
    prKey: candidate.prKey,
    confidence: 'low' as const,
    reason:
      index === 0
        ? 'It is the most recent merged pull request that touched the files the report names.'
        : 'It is one of the most recent merged pull requests that touched the files the report names.',
  }));
}

/**
 * What the attribution is asked.
 */
export interface AttributionInput {
  /** The key of the bug. */
  issueKey: string;
  /** The title of the bug. */
  title: string;
  /** The description of the bug. */
  description: string;
  /** The candidates, most recent first. */
  candidates: readonly AttributionCandidate[];
}

/**
 * Attributes a bug to the pull request that probably caused it.
 *
 * The run never throws: a run that falls over is a run that could not
 * attribute the bug, and the caller is told so.
 *
 * @param input the bug and the candidates
 * @returns what the attribution concluded, and what it could not tell
 */
export async function attributeBug(input: AttributionInput): Promise<AttributionResult> {
  if (input.candidates.length === 0) {
    return {
      outcome: 'unknown',
      cause: null,
      ranking: [],
      source: null,
      summary: null,
      degradations: [{ status: 'unknown', reason: REASON_ATTRIBUTION_NO_CANDIDATES }],
    };
  }

  const prompt = buildBugRankingPrompt(input);
  const answer = await runTool({
    tool: BUG_RANKING_TOOL,
    prompt,
    tier: BUG_RANKING_TIER,
    parse: parseBugRanking,
  });

  if (answer.kind === 'unknown') {
    // The model could not be reached. The bug is not attributed to
    // anybody: a guess that is dressed as the verdict of the model is
    // worse than no verdict (R9).
    return {
      outcome: 'unknown',
      cause: null,
      ranking: [],
      source: null,
      summary: null,
      degradations: [
        { status: 'unknown', reason: attributionModelUnreadableSentence(answer.reason) },
      ],
    };
  }

  const degradations: Degradation[] = [];
  const grounded = groundBugRanking(answer.value, input.candidates);
  if (grounded.dropped.length > 0) {
    degradations.push({ status: 'unknown', reason: REASON_ATTRIBUTION_DROPPED });
  }

  if (grounded.ranking.length === 0) {
    // The model answered about pull requests that are not candidates, so
    // the answer says nothing about the ones this lookup found. The
    // deterministic fallback takes over, and the answer says that it is a
    // fallback.
    const ranking = fallbackRanking(input.candidates);
    degradations.push({ status: 'unknown', reason: REASON_ATTRIBUTION_FALLBACK });
    return {
      outcome: 'attributed',
      cause: candidateOf(input.candidates, ranking[0]?.prKey ?? ''),
      ranking,
      source: 'fallback',
      summary: answer.value.summary,
      degradations,
    };
  }

  const cause = candidateOf(input.candidates, grounded.ranking[0]?.prKey ?? '');
  return {
    outcome: 'attributed',
    cause,
    ranking: grounded.ranking,
    source: 'model',
    summary: answer.value.summary,
    degradations,
  };
}

/**
 * The candidate a key names.
 *
 * @param candidates the candidates
 * @param prKey the key of the pull request
 * @returns the candidate, or `null` when the key names none of them
 */
function candidateOf(
  candidates: readonly AttributionCandidate[],
  prKey: string,
): AttributionCandidate | null {
  return candidates.find((candidate) => candidate.prKey === prKey) ?? null;
}

/**
 * What the prompt of the ranking is built from.
 */
export interface BugRankingPromptInput {
  /** The key of the bug. */
  issueKey: string;
  /** The title of the bug. */
  title: string;
  /** The description of the bug. */
  description: string;
  /** The candidates, most recent first. */
  candidates: readonly AttributionCandidate[];
}

/**
 * Builds the prompt of the bug ranking.
 *
 * The prompt carries the bug and the candidates, and nothing else: the
 * candidates **are** the grounding set of the answer, and a pull request
 * that is not in the prompt cannot be named in the answer.
 *
 * The description is cut to the room that is left in the budget of the
 * call, because the tool schema and the candidates come out of it too.
 *
 * @param input the bug and the candidates
 * @returns the prompt, as the client sends it
 */
export function buildBugRankingPrompt(input: BugRankingPromptInput): BuiltPrompt {
  const system = [
    'You are the bug attribution of a code review.',
    'You are given a bug report and the merged pull requests that touched the files or the modules the report names.',
    'Rank those pull requests by how plausibly they caused the bug, best first.',
    'Only name pull requests that are in the list of the candidates.',
    'Answer with the submit_bug_ranking tool, and with nothing else.',
  ].join('\n');

  const candidates = input.candidates
    .map((candidate, index) => {
      const author = candidate.authorId === '' ? 'unknown author' : candidate.authorId;
      const summary = cutChars(candidate.summary, MAX_SUMMARY_CHARS);
      return `${index + 1}. ${candidate.prKey} (merged ${candidate.mergedAt}, ${author}) ${summary}`;
    })
    .join('\n');

  const head = `The bug:\n${input.issueKey} — ${cutChars(input.title, MAX_TITLE_CHARS)}`;
  const tail = `The pull requests that touched the files or the modules the bug names:\n${candidates}`;

  // The budget of a call belongs to the whole call: the tool schema, the
  // system message, the bug and the candidates come out of it too, so what
  // is left for the description of the bug is what the call has not spent
  // on them yet.
  const spent =
    estimateTokens(system) +
    estimateTokens(head) +
    estimateTokens(tail) +
    estimateTokens(JSON.stringify(BUG_RANKING_TOOL));
  const room = Math.max(0, DEFAULT_TOKEN_BUDGET - spent - SEPARATOR_TOKENS);

  const fixed = [head, cutToTokens(input.description, room), tail].join('\n\n');

  return {
    system,
    user: fixed,
    // The grounding set of this answer is the candidate pull requests, and
    // the prompt carries them: the criteria and the pages of a ticket are
    // not part of this question.
    allowed: { criteria: [], documents: [] },
  };
}

/**
 * Cuts a text to the tokens that are left in the budget.
 *
 * @param text the text to cut
 * @param tokens the tokens that are left
 * @returns the text, cut at a word, with a marker when it was cut
 */
function cutToTokens(text: string, tokens: number): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return '- no description';
  if (tokens <= 0) return '…';
  if (estimateTokens(trimmed) <= tokens) return trimmed;

  const limit = tokens * CHAR_PER_TOKEN;
  const cut = trimmed.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  const kept = lastSpace > 0 ? cut.slice(0, lastSpace) : cut;
  return `${kept}…`;
}

/**
 * Cuts a text to the characters that are left.
 *
 * @param text the text to cut
 * @param characters the characters that are left
 * @returns the text, with a marker when it was cut
 */
function cutChars(text: string, characters: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= characters) return trimmed;
  return `${trimmed.slice(0, Math.max(characters - 1, 0))}…`;
}

/**
 * The files and the modules a bug report is about.
 *
 * The paths are the ones the report spells out: a text that carries a path
 * with a directory and a file name is talking about that file. The modules
 * are the ones around those paths, by the rule of the data layer: the first
 * two **directories** of the path.
 *
 * A path whose first segment carries a dot is not a path of a repository —
 * it is the tail of an address — and it is left out.
 *
 * @param text the text of the report
 * @returns the files and the modules the report names
 */
export function extractBugScope(text: string): BugScope {
  const paths: string[] = [];
  for (const match of text.matchAll(PATH_PATTERN)) {
    const path = normalizePath(match[0]);
    if (path.length === 0) continue;
    const first = path.split('/')[0] ?? '';
    if (first.includes('.')) continue;
    if (!paths.includes(path)) paths.push(path);
  }

  const modulePrefixes: string[] = [];
  for (const path of paths) {
    const prefix = modulePrefixOf(path);
    if (prefix.length > 0 && !modulePrefixes.includes(prefix)) {
      modulePrefixes.push(prefix);
    }
  }

  return { paths, modulePrefixes };
}

/**
 * Whether a value is an object that can be read field by field.
 *
 * @param value the value to read
 * @returns whether it is an object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a text that has to be there.
 *
 * An empty text is refused: the prompt asks for a sentence that names
 * something, and an empty one is a field the model left blank to look
 * certain (R12).
 *
 * @param value the value to read
 * @returns the text, or `null` when there is none to read
 */
function readText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().length === 0 ? null : value.trim();
}

/**
 * Reads the confidence of a candidate.
 *
 * @param value the value to read
 * @returns the confidence, or `null` when it is not one of the three
 */
function readConfidence(value: unknown): BugConfidence | null {
  if (value === 'low' || value === 'medium' || value === 'high') return value;
  return null;
}
