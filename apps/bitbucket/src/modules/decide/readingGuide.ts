/**
 * The reading guide of the Decide module.
 *
 * A reading guide is what a Lead reads first: the changed files in the order
 * they deserve to be read, what to look at in each, and the question to hold
 * while reading it. It is the one output of this app that is genuinely
 * generative — the words are the model's — so it is the one output that is
 * asked for from the **stronger** class of model (`sonnet`), and the one
 * output that is cached, because it is paid for.
 *
 * The rules, in one place:
 *
 * - **The order is deterministic.** The order comes from the risk ranking
 *   of the changed files, and the model narrates it — it does not decide it.
 *   An answer that names the files in another order is put back into the
 *   ranked order before it is used.
 * - **The files are grounded.** A file the diff did not change is not a
 *   file a reviewer may be told to read, so an entry that names one is
 *   dropped. An answer that is left with nothing is not an answer: the
 *   guide is `unknown`.
 * - **The answer is checked before it is used.** Every field of the answer
 *   is read by a parser that refuses a shape it cannot read; a refused
 *   answer is `unknown`, never a guide with a hole in it.
 * - **The guide is cached by the hash of the filtered diff.** The cache is
 *   keyed by `guide:{diffHash}`, the key the `get-reading-guide` tool reads
 *   as well: one answer, one place, whatever asks for it.
 * - **A guide that could not be produced is `unknown`,** and says why. It
 *   is never a partial guide and never a made-up one (R9).
 *
 * The sentences the product says live here, next to the rules that produce
 * them, because the Decide module holds no other file of words yet.
 */

import { DEFAULT_TOKEN_BUDGET, estimateTokens, packContext } from '../../../../../src/core/contextPacker';
import type { PackerFile } from '../../../../../src/core/contextPacker';
import { rankByRisk } from '../../../../../src/core/riskRank';
import type { BugHistoryEntry, DiffstatEntry, RankedFile } from '../../../../../src/core/riskRank';
import type { Degradation } from '../../../../../src/core/types';
import { readGuideCache, writeGuideCache } from '../../../../../src/data/kvsStore';
import type { CacheParser, WriteScope } from '../../../../../src/data/kvsStore';
import { runTool } from '../../../../../src/llm/client';
import type { BuiltPrompt } from '../../../../../src/llm/prompts';
import { READING_GUIDE_TOOL } from '../../../../../src/llm/schemas';
import type { ParseResult } from '../../../../../src/llm/schemas';

/**
 * The class of model that answers the reading guide.
 *
 * The reading guide is the only output of this app that is generative rather
 * than a classification, so it is the only one that is asked of the stronger
 * class. Everything else is asked of the cheaper one.
 */
export const READING_GUIDE_TIER = 'sonnet' as const;

/**
 * One file of the reading order.
 *
 * Every field is a text the model wrote, and every field has to be there:
 * an entry without a question to hold is not an entry.
 */
export interface ReadingGuideEntry {
  /** The changed file to read. */
  path: string;
  /** What to look at in it. */
  lookFor: string;
  /** The question to hold while reading it. */
  question: string;
}

/** The reading guide of one pull request. */
export interface ReadingGuide {
  /** The files, in the order they are to be read. */
  entries: ReadingGuideEntry[];
  /** One sentence on what to read first, and why. */
  summary: string;
}

/**
 * A reading guide as it is stored in the cache.
 *
 * The paths the grounding gate dropped are stored with it, so that a run
 * that answers from the cache says the same thing about the answer as the
 * run that paid for it.
 */
export interface CachedReadingGuide {
  /** The stored value is an answer. */
  kind: 'answered';
  /** The grounded guide. */
  guide: ReadingGuide;
  /** The paths the model named that the diff did not change. */
  droppedPaths: string[];
}

/** What the reading guide run concluded. */
export interface ReadingGuideResult {
  /** The guide, when there is one. */
  guide: ReadingGuide | null;
  /** Whether the guide was answered. */
  outcome: 'answered' | 'unknown';
  /** Whether the answer came from the cache instead of the model. */
  fromCache: boolean;
  /** The files the guide names, in the order it names them. */
  order: readonly string[];
  /** What the run could not tell. */
  degradations: Degradation[];
}

/**
 * The sentences the product says when the guide could not be produced.
 */
export const REASON_GUIDE_NO_CHANGED_FILES =
  "Couldn't write the reading guide — the pull request changed no file.";
export const REASON_GUIDE_CACHE_UNREADABLE =
  "Couldn't read the cached reading guide — it was not written by this version of the app.";
export const REASON_GUIDE_NOTHING_GROUNDED =
  "Couldn't write the reading guide — the model named no file of this pull request.";
export const REASON_GUIDE_DROPPED_PATHS =
  'The reading guide left out a file the pull request did not change.';
export const REASON_GUIDE_INCOMPLETE =
  'The reading guide did not cover every file of the reading order.';
export const REASON_GUIDE_CACHE_UNWRITTEN =
  "Couldn't store the reading guide — the app could not write down what it remembers.";

/**
 * The reason a guide that was not written by the model says.
 *
 * The guide is built out of the risk order, and the risk order is
 * deterministic: the words of the model are not in it, and the answer says
 * so, because a guide that was not written by the model is not the guide the
 * product promises.
 */
export const REASON_GUIDE_DETERMINISTIC =
  'The reading guide was built from the risk order of the changed files — the model was not asked.';

/**
 * The reading guide that costs no credit.
 *
 * The order is the risk order, and the words are the facts the ranking
 * already holds: how much the change touches the file, how often the file
 * was blamed, and whether an acceptance criterion names it. Nothing is
 * guessed — the guide says what the diffstat and the history say, and the
 * answer says that the model was not asked for it.
 *
 * @param ranked the changed files, riskiest first
 * @returns the guide
 */
export function deterministicReadingGuide(ranked: readonly RankedFile[]): ReadingGuide {
  const entries: ReadingGuideEntry[] = ranked.map((file) => ({
    path: file.path,
    lookFor: lookForSentence(file),
    question: questionSentence(file),
  }));
  return { entries, summary: summarySentence(ranked) };
}

/**
 * The sentence that says what the first file of the guide is.
 *
 * @param ranked the changed files, riskiest first
 * @returns the sentence
 */
function summarySentence(ranked: readonly RankedFile[]): string {
  const first = ranked[0];
  if (first === undefined) {
    return 'The pull request changed no file.';
  }
  return `The changed files in the order of their risk — read ${first.path} first.`;
}

/**
 * The sentence that says what to look at in one file.
 *
 * @param file the file in the ranking
 * @returns the sentence
 */
function lookForSentence(file: RankedFile): string {
  const parts = [`This change touches ${file.churn} lines of the file.`];
  if (file.pastBugCount > 0) {
    parts.push(`${file.pastBugCount} past bugs were blamed on it.`);
  }
  if (file.criterionHits > 0) {
    parts.push('An acceptance criterion names it.');
  }
  return parts.join(' ');
}

/**
 * The sentence that says the question to hold while reading one file.
 *
 * @param file the file in the ranking
 * @returns the sentence
 */
function questionSentence(file: RankedFile): string {
  if (file.criterionHits > 0) {
    return 'Does this change answer the acceptance criteria that name this file?';
  }
  return 'Does this change answer what the pull request is about?';
}

/**
 * The reason a cached guide that could not be read is said with.
 *
 * @param reason the reason the store gave
 * @returns the sentence
 */
export function guideCacheUnreadableSentence(reason: string): string {
  return `${REASON_GUIDE_CACHE_UNREADABLE} (${reason})`;
}

/**
 * Reads the reading guide the model submitted.
 *
 * The model's answer is untrusted text (R11): every field is checked, and a
 * field of the wrong shape refuses the whole answer rather than being
 * repaired into something plausible. An empty text is refused in the same
 * way — the prompt asks for a sentence that names something, and an empty
 * one is a field the model left blank to look certain (R12).
 *
 * @param value the arguments of the tool call
 * @returns the guide, or the reason it could not be read
 */
export function parseReadingGuide(value: unknown): ParseResult<ReadingGuide> {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: 'not_a_guide',
      detail: 'the model did not submit a reading guide at all',
    };
  }

  const summary = readText(value['summary']);
  if (summary === null) {
    return {
      ok: false,
      code: 'summary_unreadable',
      detail: 'the model did not submit a summary of what to read first',
    };
  }

  const raw = value['entries'];
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      code: 'entries_missing',
      detail: 'the model did not submit any reading order',
    };
  }

  const entries: ReadingGuideEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return {
        ok: false,
        code: 'entry_unreadable',
        detail: 'the model submitted something this version cannot read in the reading order',
      };
    }
    const path = readText(item['path']);
    const lookFor = readText(item['lookFor']);
    const question = readText(item['question']);
    if (path === null || lookFor === null || question === null) {
      return {
        ok: false,
        code: 'entry_unreadable',
        detail: 'the model submitted a file without a path, something to look for or a question',
      };
    }
    entries.push({ path, lookFor, question });
  }

  return { ok: true, value: { entries, summary } };
}

/**
 * Reads a reading guide that comes back from the cache.
 *
 * The store hands the value over as it was written, and the value is only
 * used when it reads as the guide this version writes.
 *
 * @param value the value the store held
 * @returns the guide, or the reason it was refused
 */
export const cachedReadingGuideParser: CacheParser<CachedReadingGuide> = (value) => {
  if (!isRecord(value)) {
    return { ok: false, reason: 'the cached guide is not an object' };
  }
  if (value['kind'] !== 'answered') {
    return { ok: false, reason: 'the cached guide is not an answer' };
  }
  const guide = value['guide'];
  if (!isRecord(guide)) {
    return { ok: false, reason: 'the cached guide holds no guide' };
  }
  const summary = readText(guide['summary']);
  if (summary === null) {
    return { ok: false, reason: 'the cached guide holds no summary' };
  }
  const raw = guide['entries'];
  if (!Array.isArray(raw)) {
    return { ok: false, reason: 'the cached guide holds no reading order' };
  }
  const entries: ReadingGuideEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return { ok: false, reason: 'the cached guide holds an unreadable entry' };
    }
    const path = readText(item['path']);
    const lookFor = readText(item['lookFor']);
    const question = readText(item['question']);
    if (path === null || lookFor === null || question === null) {
      return { ok: false, reason: 'the cached guide holds an entry without a path or a question' };
    }
    entries.push({ path, lookFor, question });
  }
  const dropped = value['droppedPaths'];
  const droppedPaths: string[] = [];
  if (Array.isArray(dropped)) {
    for (const path of dropped) {
      if (typeof path === 'string') droppedPaths.push(path);
    }
  }
  return { ok: true, value: { kind: 'answered', guide: { entries, summary }, droppedPaths } };
};

/**
 * What the grounding gate did to an answer.
 */
export interface GroundedReadingGuide {
  /** The guide, with the files the diff did not change taken out. */
  guide: ReadingGuide;
  /** The paths that were dropped because the diff did not change them. */
  droppedPaths: string[];
}

/**
 * Grounds a reading guide in the files the diff changed.
 *
 * A file the diff did not change is not a file a reviewer may be told to
 * read, so an entry that names one is dropped. The dropped paths are kept,
 * so that the run can say that the model named a file that is not there.
 *
 * @param guide the guide the model submitted
 * @param changedFiles the files the diff changed
 * @returns the grounded guide, and what was dropped
 */
export function groundReadingGuide(
  guide: ReadingGuide,
  changedFiles: readonly string[],
): GroundedReadingGuide {
  const allowed = new Set(changedFiles);
  const entries: ReadingGuideEntry[] = [];
  const droppedPaths: string[] = [];

  for (const entry of guide.entries) {
    if (!allowed.has(entry.path)) {
      droppedPaths.push(entry.path);
      continue;
    }
    entries.push(entry);
  }

  return { guide: { entries, summary: guide.summary }, droppedPaths };
}

/**
 * Puts the entries of a guide back into the order of the risk ranking.
 *
 * The ranking is the contract: the model narrates the order, it does not
 * decide it. An entry whose file the ranking does not know keeps its place
 * after the ranked ones.
 *
 * @param entries the entries of the guide
 * @param ranked the files in the order of the risk ranking
 * @returns the entries, in the order of the ranking
 */
export function orderReadingEntries(
  entries: readonly ReadingGuideEntry[],
  ranked: readonly RankedFile[],
): ReadingGuideEntry[] {
  const rank = new Map<string, number>();
  ranked.forEach((file, index) => {
    if (!rank.has(file.path)) {
      rank.set(file.path, index);
    }
  });
  const unknown = ranked.length;
  return [...entries].sort((left, right) => {
    const leftRank = rank.get(left.path) ?? unknown;
    const rightRank = rank.get(right.path) ?? unknown;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return 0;
  });
}

/** What the reading guide run needs to know. */
export interface ReadingGuideInput {
  /** The hash of the filtered diff — the key the guide is cached under. */
  diffHash: string;
  /** The changed files, with the lines of their diff. */
  files: PackerFile[];
  /** The diffstat of the pull request, every changed file in it. */
  diffstat: DiffstatEntry[];
  /** The history of the bugs in the files, when it is known. */
  bugHistory: BugHistoryEntry[];
  /** The acceptance criteria of the ticket — they are part of the ranking. */
  criteria: readonly string[];
  /** The titles of the pages that hold the decisions behind the ticket. */
  documents: readonly string[];
  /** The moment the guide is reached at, in epoch milliseconds. */
  now: number;
  /** The scope the cache is written under. */
  scope: WriteScope;
}

/**
 * Writes the reading guide of one pull request.
 *
 * The order of the run:
 *
 * 1. the changed files are ranked by risk — deterministically, before any
 *    model is asked;
 * 2. the cache is read, and a guide that is already there is the answer;
 * 3. the diff is packed into the budget of the call;
 * 4. the model is asked, on the stronger class, for one entry per ranked
 *    file;
 * 5. the answer is parsed, grounded in the changed files and put back into
 *    the ranked order;
 * 6. the guide is stored under `guide:{diffHash}`, the key the
 *    `get-reading-guide` tool reads as well.
 *
 * The run never throws: a run that falls over is a run that could not
 * produce a guide, and the caller is told so.
 *
 * @param input what the run needs to know
 * @returns the guide, and what the run could not tell
 */
export async function runReadingGuide(
  input: ReadingGuideInput,
): Promise<ReadingGuideResult> {
  const degradations: Degradation[] = [];
  const now = new Date(input.now).toISOString();

  const ranked = rankByRisk(
    { diffstat: input.diffstat, bugHistory: input.bugHistory, now },
    { criteria: input.criteria },
  );
  const changedFiles = [...new Set(input.diffstat.map((entry) => entry.path))];
  if (changedFiles.length === 0) {
    return {
      guide: null,
      outcome: 'unknown',
      fromCache: false,
      order: [],
      degradations: [{ status: 'unknown', reason: REASON_GUIDE_NO_CHANGED_FILES }],
    };
  }

  const cached = await readGuideCache(input.diffHash, cachedReadingGuideParser, input.now);
  if (cached.kind === 'hit') {
    const guide = cached.value.guide;
    return {
      guide,
      outcome: 'answered',
      fromCache: true,
      order: guide.entries.map((entry) => entry.path),
      degradations: degradationsOfCache(cached.value),
    };
  }
  if (cached.kind === 'invalid') {
    // The key holds something this version does not read. It is not a
    // guide, so the model is asked again — and the run says that the cache
    // could not be read.
    degradations.push({
      status: 'unknown',
      reason: guideCacheUnreadableSentence(cached.reason),
    });
  }

  const prompt = buildReadingGuidePrompt(input, ranked);
  const answer = await runTool({
    tool: READING_GUIDE_TOOL,
    prompt,
    tier: READING_GUIDE_TIER,
    parse: parseReadingGuide,
  });

  if (answer.kind === 'unknown') {
    return {
      guide: null,
      outcome: 'unknown',
      fromCache: false,
      order: [],
      degradations: [...degradations, { status: 'unknown', reason: answer.reason }],
    };
  }

  const grounded = groundReadingGuide(answer.value, changedFiles);
  if (grounded.guide.entries.length === 0) {
    // Everything the model said was about a file this pull request did not
    // change: what is left is not a reading guide, and it is not said as
    // one.
    return {
      guide: null,
      outcome: 'unknown',
      fromCache: false,
      order: [],
      degradations: [...degradations, { status: 'unknown', reason: REASON_GUIDE_NOTHING_GROUNDED }],
    };
  }

  const guide: ReadingGuide = {
    entries: orderReadingEntries(grounded.guide.entries, ranked),
    summary: grounded.guide.summary,
  };
  const order = guide.entries.map((entry) => entry.path);

  if (grounded.droppedPaths.length > 0) {
    degradations.push({ status: 'unknown', reason: REASON_GUIDE_DROPPED_PATHS });
  }
  if (guide.entries.length < ranked.length) {
    degradations.push({ status: 'unknown', reason: REASON_GUIDE_INCOMPLETE });
  }

  const written = await writeGuideCache(
    input.scope,
    input.diffHash,
    { kind: 'answered', guide, droppedPaths: grounded.droppedPaths },
    input.now,
  );
  if (!written.expiryScheduled) {
    degradations.push({ status: 'unknown', reason: REASON_GUIDE_CACHE_UNWRITTEN });
  }

  return { guide, outcome: 'answered', fromCache: false, order, degradations };
}

/**
 * What a cached guide says about itself.
 *
 * @param cached the guide as it was cached
 * @returns what could not be told about it
 */
function degradationsOfCache(cached: CachedReadingGuide): Degradation[] {
  const degradations: Degradation[] = [];
  if (cached.droppedPaths.length > 0) {
    degradations.push({ status: 'unknown', reason: REASON_GUIDE_DROPPED_PATHS });
  }
  return degradations;
}

/**
 * Builds the prompt of the reading guide.
 *
 * The diff is packed against what is left of the budget once the rest of the
 * prompt is paid for: the budget of a call belongs to the whole call.
 *
 * The prompt carries the ranked files with their scores, the criteria of
 * the ticket, the decisions written down behind it, and the diff as far as
 * it fits in the budget of the call. The allowed set travels with it: the
 * grounding set of the answer is the prompt, and only the prompt.
 *
 * @param input what the run needs to know
 * @param ranked the files in the order of the risk ranking
 * @returns the prompt, as the client sends it
 */
export function buildReadingGuidePrompt(
  input: ReadingGuideInput,
  ranked: RankedFile[],
): BuiltPrompt {
  const system = [
    'You are the reading guide of a code review.',
    'You are given the changed files of a pull request, in the order they are to be read.',
    'For each file, say what to look at in it and the question to hold while reading it.',
    'Only name files that are in the list of the changed files.',
    'Answer with the submit_reading_guide tool, and with nothing else.',
  ].join('\n');

  const order = ranked
    .map((file, index) => `${index + 1}. ${file.path} (score ${file.score})`)
    .join('\n');
  const criteria = input.criteria.map((criterion) => `- ${criterion}`).join('\n');
  const documents = input.documents.map((document) => `- ${document}`).join('\n');

  const fixed = [
    `The acceptance criteria of the ticket:`,
    criteria.length > 0 ? criteria : '- none',
    `The decisions written down behind the ticket:`,
    documents.length > 0 ? documents : '- none',
    `The changed files, in the order they are to be read:`,
    order.length > 0 ? order : '- none',
  ].join('\n\n');

  // The budget of a call belongs to the whole call: the tool schema and the
  // prompt around the diff come out of it too, so what is left for the diff
  // is what the call has not spent on them yet.
  const spent =
    estimateTokens(system) +
    estimateTokens(fixed) +
    estimateTokens(JSON.stringify(READING_GUIDE_TOOL));
  const budget = Math.max(0, DEFAULT_TOKEN_BUDGET - spent);
  const packed = packContext({
    files: input.files,
    diffstat: input.diffstat,
    ranked,
    budget,
  });

  const user = [fixed, 'The diff:', packed.text].join('\n\n');

  return {
    system,
    user,
    allowed: { criteria: input.criteria, documents: input.documents },
  };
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
