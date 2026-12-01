import { normalizePath } from '../core/pathOrder';
import {
  REASON_COVERAGE_UNCONFIRMED,
  REASON_COVERAGE_WITHOUT_FILES,
  REASON_CRITERION_NOT_ANSWERED,
  REASON_MIXED_INTENT_UNTOLD,
  REASON_MIXED_INTENT_WITHOUT_FILES,
} from './reasons';

/**
 * The four tools the app may ask the model to fill.
 *
 * The model is never asked to answer in prose. Every call declares a tool, and
 * the model has to call it with a JSON object of a fixed shape — so what comes
 * back is data that can be checked, rather than a paragraph that has to be
 * believed (R9, R11).
 *
 * The four tools are written down here together, in one place, so that the
 * vocabulary of what the model may be asked to submit cannot grow in two
 * directions at once. Only the audit is wired to a call in this row: the
 * reading guide arrives with the Decide reading-guide row, the overlap
 * summary with the Watch radar row, and the bug ranking with the Trace
 * attribution row. Each of them brings its own parser then, and the adapter in
 * `client.ts` takes the parser as an argument, so no row has to change this
 * file to add one.
 */

/** The names of the tools the app may ask the model to fill. */
export const LLM_TOOL_NAMES = [
  'submit_pr_audit',
  'submit_reading_guide',
  'submit_overlap_summary',
  'submit_bug_ranking',
] as const;

/** The name of one of those tools. */
export type LlmToolName = (typeof LLM_TOOL_NAMES)[number];

/**
 * A tool definition in the shape the platform's `chat()` expects.
 *
 * The shape is written down here rather than imported from `@forge/llm`, so
 * that this file stays a plain description of what the model is asked for and
 * can be read — and tested — without the platform.
 */
export interface ToolDefinition {
  type: 'function';
  function: {
    /** The name the model calls, and the name the answer is read back under. */
    name: string;
    /** What the tool is for, in one sentence. */
    description: string;
    /** The JSON Schema of the arguments. */
    parameters: Record<string, unknown>;
  };
}

/**
 * The tool the Check pipeline asks the model to fill.
 *
 * The shape is the one the use case names: which acceptance criteria the diff
 * covers, which it does not, whether the diff mixes intents, and whether it
 * contradicts a written decision. Every file the answer names is checked
 * against the files the diff actually changed before the answer is used — see
 * `groundAudit()`.
 */
export const AUDIT_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'submit_pr_audit',
    description:
      'Submit the audit of one pull request against its ticket and the decisions written down about it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['coveredCriteria', 'uncoveredCriteria', 'mixedIntent', 'contradictions', 'summary'],
      properties: {
        coveredCriteria: {
          type: 'array',
          description: 'The acceptance criteria this diff addresses.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['criterion', 'evidence', 'files'],
            properties: {
              criterion: { type: 'string', description: 'The criterion, as the ticket spells it.' },
              evidence: { type: 'string', description: 'What in the diff addresses it.' },
              files: {
                type: 'array',
                items: { type: 'string' },
                description: 'The changed files that address it. Only changed files.',
              },
            },
          },
        },
        uncoveredCriteria: {
          type: 'array',
          description: 'The acceptance criteria this diff does not address.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['criterion', 'reason'],
            properties: {
              criterion: { type: 'string', description: 'The criterion, as the ticket spells it.' },
              reason: { type: 'string', description: 'Why nothing in the diff addresses it.' },
            },
          },
        },
        mixedIntent: {
          type: 'object',
          additionalProperties: false,
          required: ['mixed', 'reason', 'files'],
          properties: {
            mixed: { type: 'boolean', description: 'Whether the diff mixes unrelated intents.' },
            reason: { type: 'string', description: 'Why, in one sentence.' },
            files: {
              type: 'array',
              items: { type: 'string' },
              description: 'The changed files that carry the second intent. Only changed files.',
            },
          },
        },
        contradictions: {
          type: 'array',
          description: 'The written decisions this diff contradicts.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['document', 'rule', 'reason', 'files'],
            properties: {
              document: { type: 'string', description: 'The title of the page that holds the rule.' },
              rule: { type: 'string', description: 'The rule itself.' },
              reason: { type: 'string', description: 'How the diff contradicts it.' },
              files: {
                type: 'array',
                items: { type: 'string' },
                description: 'The changed files that contradict it. Only changed files.',
              },
            },
          },
        },
        summary: {
          type: 'string',
          description: 'One sentence on what this diff is about.',
        },
      },
    },
  },
};

/**
 * The tool the Decide module asks the model to fill.
 *
 * The shape is declared here so that the vocabulary is written down once; the
 * Decide reading-guide row brings the parser and the call.
 */
export const READING_GUIDE_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'submit_reading_guide',
    description: 'Submit the reading order for a pull request, with one question per file.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['entries', 'summary'],
      properties: {
        entries: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'lookFor', 'question'],
            properties: {
              path: { type: 'string', description: 'The changed file to read.' },
              lookFor: { type: 'string', description: 'What to look at in it.' },
              question: { type: 'string', description: 'The question to hold while reading it.' },
            },
          },
        },
        summary: { type: 'string', description: 'One sentence on what to read first, and why.' },
      },
    },
  },
};

/**
 * The tool the Watch module asks the model to fill.
 *
 * The shape is declared here so that the vocabulary is written down once; the
 * Watch radar row brings the parser and the call.
 */
export const OVERLAP_SUMMARY_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'submit_overlap_summary',
    description: 'Submit what two pull requests that touch the same files should do about it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['overlaps', 'summary'],
      properties: {
        overlaps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['otherPrId', 'sharedFiles', 'advice'],
            properties: {
              otherPrId: { type: 'number', description: 'The number of the other pull request.' },
              sharedFiles: {
                type: 'array',
                items: { type: 'string' },
                description: 'The changed files the two pull requests share.',
              },
              advice: { type: 'string', description: 'What to do about it, in one sentence.' },
            },
          },
        },
        summary: { type: 'string', description: 'One sentence on the overlap.' },
      },
    },
  },
};

/**
 * The tool the Trace module asks the model to fill.
 *
 * The shape is declared here so that the vocabulary is written down once; the
 * Trace attribution row brings the parser and the call.
 */
export const BUG_RANKING_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'submit_bug_ranking',
    description: 'Submit the pull requests that most plausibly caused a bug, best first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['candidates', 'summary'],
      properties: {
        candidates: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['prKey', 'confidence', 'reason'],
            properties: {
              prKey: { type: 'string', description: 'The key of the pull request, as the store spells it.' },
              confidence: {
                type: 'string',
                enum: ['low', 'medium', 'high'],
                description: 'How plausible this pull request is as the cause.',
              },
              reason: { type: 'string', description: 'Why, naming the file or the change.' },
            },
          },
        },
        summary: { type: 'string', description: 'One sentence on what probably caused the bug.' },
      },
    },
  },
};

/**
 * One acceptance criterion the diff addresses.
 */
export interface CriterionCoverage {
  /** The criterion, as the ticket spells it. */
  criterion: string;
  /** What in the diff addresses it. */
  evidence: string;
  /** The changed files that address it. */
  files: string[];
}

/**
 * One acceptance criterion the diff does not address.
 */
export interface UncoveredCriterion {
  /** The criterion, as the ticket spells it. */
  criterion: string;
  /** Why nothing in the diff addresses it. */
  reason: string;
}

/**
 * What the model answered about the intent of the diff.
 */
export interface MixedIntentAnswer {
  /**
   * Whether the diff mixes unrelated intents.
   *
   * `false` when the model said it does not mix intents, and also when the
   * model said it does but every file it pointed at was taken out by the
   * grounding gate — that answer is `couldNotTell`, not "it does not mix".
   */
  mixed: boolean;
  /**
   * Whether the answer could not be told apart.
   *
   * The model claimed a second intent and named files that this pull request
   * never changed, so there is nothing left to act on. A claim with no file
   * behind it is not a finding (R12), and it is not the opposite of a finding
   * either.
   */
  couldNotTell: boolean;
  /** Why, in one sentence. */
  reason: string;
  /** The changed files that carry the second intent. */
  files: string[];
}

/**
 * One written decision the diff contradicts.
 */
export interface Contradiction {
  /** The title of the page that holds the rule. */
  document: string;
  /** The rule itself. */
  rule: string;
  /** How the diff contradicts it. */
  reason: string;
  /** The changed files that contradict it. */
  files: string[];
}

/**
 * The audit of one pull request, as the model answered it.
 *
 * This is what the reasoning layer hands to the Check pipeline. It is data:
 * every field has been read out of the model's tool call and checked before it
 * got here.
 */
export interface PrAudit {
  /** The acceptance criteria the diff addresses. */
  coveredCriteria: CriterionCoverage[];
  /** The acceptance criteria the diff does not address. */
  uncoveredCriteria: UncoveredCriterion[];
  /** What the model answered about the intent of the diff. */
  mixedIntent: MixedIntentAnswer;
  /** The written decisions the diff contradicts. */
  contradictions: Contradiction[];
  /** One sentence on what this diff is about. */
  summary: string;
}

/**
 * What a parser answered.
 *
 * The answer carries either the value it accepted or the reason it refused
 * it — never a half-read value. A refusal carries a **code** and a detail:
 * the code is what the caller branches on and what ends up in the logs, and
 * the detail says what was wrong in words. Neither of them reaches the panel
 * on its own — the panel gets one of the sentences of `reasons.ts`, so that
 * every sentence the product says is written down in one place.
 */
export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; detail: string };

/**
 * Reads the audit the model submitted.
 *
 * The model's answer is untrusted text (R11): every field is checked, and a
 * field of the wrong shape refuses the whole answer rather than being
 * repaired into something plausible. A refused answer is a cache miss and a
 * visible "couldn't check this one" — never a silent pass (R9).
 *
 * @param value the arguments of the tool call
 * @returns the audit, or the reason it could not be read
 */
export function parsePrAudit(value: unknown): ParseResult<PrAudit> {
  if (!isRecord(value)) {
    return { ok: false, code: 'not_an_audit', detail: 'the model did not submit an audit at all' };
  }

  const covered = readArray(value['coveredCriteria'], 'coveredCriteria');
  if (!covered.ok) return covered;
  const uncovered = readArray(value['uncoveredCriteria'], 'uncoveredCriteria');
  if (!uncovered.ok) return uncovered;
  const contradictions = readArray(value['contradictions'], 'contradictions');
  if (!contradictions.ok) return contradictions;

  const coveredCriteria: CriterionCoverage[] = [];
  for (const entry of covered.value) {
    const criterion = readText(entry['criterion']);
    const evidence = readText(entry['evidence']);
    const files = readTextArray(entry['files'], { optional: true });
    if (criterion === null || evidence === null || files === null) {
      return {
        ok: false,
        code: 'covered_criterion_unreadable',
        detail: 'a covered criterion could not be read',
      };
    }
    coveredCriteria.push({ criterion, evidence, files });
  }

  const uncoveredCriteria: UncoveredCriterion[] = [];
  for (const entry of uncovered.value) {
    const criterion = readText(entry['criterion']);
    const reason = readText(entry['reason']);
    if (criterion === null || reason === null) {
      return {
        ok: false,
        code: 'uncovered_criterion_unreadable',
        detail: 'an uncovered criterion could not be read',
      };
    }
    uncoveredCriteria.push({ criterion, reason });
  }

  const mixedIntentValue = value['mixedIntent'];
  if (!isRecord(mixedIntentValue)) {
    return {
      ok: false,
      code: 'mixed_intent_unreadable',
      detail: 'the model did not answer whether the diff mixes intents',
    };
  }
  const mixed = mixedIntentValue['mixed'];
  const mixedReason = readText(mixedIntentValue['reason']);
  const mixedFiles = readTextArray(mixedIntentValue['files'], { optional: true });
  if (typeof mixed !== 'boolean' || mixedReason === null || mixedFiles === null) {
    return {
      ok: false,
      code: 'mixed_intent_unreadable',
      detail: 'the answer about the intent of the diff could not be read',
    };
  }

  const readContradictions: Contradiction[] = [];
  for (const entry of contradictions.value) {
    const document = readText(entry['document']);
    const rule = readText(entry['rule']);
    const reason = readText(entry['reason']);
    const files = readTextArray(entry['files'], { optional: true });
    if (document === null || rule === null || reason === null || files === null) {
      return {
        ok: false,
        code: 'contradiction_unreadable',
        detail: 'a contradiction could not be read',
      };
    }
    readContradictions.push({ document, rule, reason, files });
  }

  const summary = readText(value['summary']);
  if (summary === null) {
    return {
      ok: false,
      code: 'summary_missing',
      detail: 'the model did not summarise what the diff is about',
    };
  }

  return {
    ok: true,
    value: {
      coveredCriteria,
      uncoveredCriteria,
      mixedIntent: {
        mixed,
        // The flag is the gate's own, not the model's: the tool does not ask
        // for it, so whatever the model wrote under that name is left aside
        // — it is neither read nor refused. The flag is restored when a
        // stored answer is read back, in {@link parseCachedAudit}, and it is
        // set by the gate, after it has checked the files the model named.
        couldNotTell: false,
        reason: mixedReason,
        files: mixedFiles,
      },
      contradictions: readContradictions,
      summary,
    },
  };
}

/**
 * What the grounding gate did to an answer.
 *
 * The dropped paths are counted so that a caller can say how much of the
 * answer was not about the files the diff changed, and the findings are
 * counted apart from the ones that were moved: a finding that was removed is
 * gone, and a finding that was moved to another list is still there.
 */
export interface GroundingResult {
  /** The audit, with the paths that were not in the diff taken out. */
  audit: PrAudit;
  /** The paths that were dropped because the diff did not change them. */
  droppedPaths: string[];
  /** The findings that were removed because nothing in them was grounded. */
  droppedFindings: number;
  /** The covered criteria that were moved to the uncovered list. */
  movedCoverage: number;
  /** Whether a mixed-intent claim lost the file it was about. */
  lostMixedClaim: boolean;
}

/**
 * The things the answer is allowed to be about.
 *
 * The prompt is the only place the acceptance criteria and the written
 * decisions came from, so the prompt is what the answer is checked against:
 * a criterion that is not on the ticket is not a criterion of this pull
 * request, and a page that was not in the prompt was never read.
 */
export interface GroundingContext {
  /** The acceptance criteria on the ticket, as the prompt spelled them. */
  criteria: readonly string[];
  /** The titles of the pages the prompt held. */
  documents: readonly string[];
}

/**
 * An audit as it is stored in the cache.
 *
 * The counts of what the grounding gate took out are stored with it, so that
 * a run that answers from the cache can say the same thing about the answer
 * as the run that paid for it.
 *
 * A cut-off answer is not stored here: it is not an answer, and a key that
 * holds one reads as a key that holds an answer. The cut-off is marked under
 * a key of its own, by the store, for an hour.
 */
export interface CachedAudit {
  /** The stored value is an answer. */
  kind: 'answered';
  /** The grounded audit. */
  audit: PrAudit;
  /** The paths that were dropped because the diff did not change them. */
  droppedPaths: string[];
  /** The findings that were removed because nothing in them was grounded. */
  droppedFindings: number;
  /** The covered criteria that were moved to the uncovered list. */
  movedCoverage: number;
  /** Whether a mixed-intent claim lost the file it was about. */
  lostMixedClaim: boolean;
}

/**
 * Reads an audit that was stored in the cache.
 *
 * The stored value is read with the same parser as a fresh answer, so a
 * cached value of an old shape is refused rather than believed — a cache
 * that holds something this version cannot read is `invalid`, and the run
 * asks the model again instead of answering from a shape it does not
 * understand.
 *
 * The "could not tell" of the gate is restored here: it is not a field of
 * the answer the model gave — the model cannot set it — so it is read out of
 * the stored value itself. A stored answer that says the diff mixes intents
 * and that it could not be told is an answer that contradicts itself, and it
 * is refused.
 *
 * @param value the value that was stored
 * @returns the audit and its counts, or the reason it could not be read
 */
export function parseCachedAudit(value: unknown): ParseResult<CachedAudit> {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: 'cached_answer_unreadable',
      detail: 'the cached answer is not an audit this version can read',
    };
  }
  if (value['kind'] !== 'answered') {
    return {
      ok: false,
      code: 'cached_answer_unreadable',
      detail: 'the cached value is not an answer this version can read',
    };
  }
  const audit = parsePrAudit(value['audit']);
  if (!audit.ok) {
    return {
      ok: false,
      code: 'cached_answer_unreadable',
      detail: `the cached answer cannot be read: ${audit.detail}`,
    };
  }
  const couldNotTell = readCouldNotTell(value['audit']);
  if (couldNotTell === null) {
    return {
      ok: false,
      code: 'cached_answer_unreadable',
      detail: 'the cached answer does not say whether the intent could be told apart',
    };
  }
  if (audit.value.mixedIntent.mixed && couldNotTell) {
    // The stored answer says the diff mixes intents and that it could not be
    // told. An answer that contradicts itself cannot be read.
    return {
      ok: false,
      code: 'mixed_intent_contradiction',
      detail: 'the cached answer said the diff mixes intents and that it could not be told',
    };
  }
  const droppedPaths = readTextArray(value['droppedPaths'], { optional: true });
  const droppedFindings = value['droppedFindings'];
  const movedCoverage = value['movedCoverage'];
  const lostMixedClaim = value['lostMixedClaim'];
  if (
    droppedPaths === null ||
    typeof droppedFindings !== 'number' ||
    typeof movedCoverage !== 'number' ||
    typeof lostMixedClaim !== 'boolean'
  ) {
    return {
      ok: false,
      code: 'cached_answer_unreadable',
      detail: 'the cached answer does not say what the grounding gate took out',
    };
  }
  return {
    ok: true,
    value: {
      kind: 'answered',
      audit: {
        ...audit.value,
        mixedIntent: { ...audit.value.mixedIntent, couldNotTell },
      },
      droppedPaths,
      droppedFindings,
      movedCoverage,
      lostMixedClaim,
    },
  };
}

/**
 * The check a cached answer is read with, in the shape the store reads a
 * cache with.
 *
 * The store does not know what an answer looks like, so the caller brings
 * the check. There is **one** check for the cached audit, and every reader
 * of that cache uses it: a claim that says "already audited" and a read that
 * answers from the cache have to agree on what an answer is, or a run may
 * hold no claim while it asks the model for an answer it already has.
 *
 * @param value the value that was stored
 * @returns the answer, or the reason it could not be read
 */
export function cachedAuditParser(
  value: unknown,
): { ok: true; value: CachedAudit } | { ok: false; reason: string } {
  const parsed = parseCachedAudit(value);
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, reason: parsed.code };
}

/**
 * Reads the "could not tell" out of a stored answer.
 *
 * The flag is the gate's own, so it is not part of the answer the model
 * gave: it is read out of the stored value itself. An answer that was stored
 * before the flag existed reads as `false`.
 *
 * @param stored the stored audit
 * @returns the flag, or `null` when it is not one
 */
function readCouldNotTell(stored: unknown): boolean | null {
  if (!isRecord(stored)) {
    return null;
  }
  const mixedIntent = stored['mixedIntent'];
  if (!isRecord(mixedIntent)) {
    return null;
  }
  const flag = mixedIntent['couldNotTell'];
  if (flag === undefined) {
    return false;
  }
  return typeof flag === 'boolean' ? flag : null;
}

/**
 * Takes the paths the model named that the diff did not change out of an
 * answer.
 *
 * A model that names a file the pull request never touched has either
 * hallucinated the file or answered about a different pull request. Either
 * way the answer about that file is not about this diff, and it is dropped
 * before the answer is cached or returned — the rule is the guardrail of the
 * last plan row, and it is the one that keeps a wrong answer from becoming a
 * finding a developer has to chase.
 *
 * Three kinds of thing are checked, because three kinds of thing can name
 * something that was never there:
 *
 * - **the paths**, against the files the diff changed, compared by the
 *   spelling rule the rest of the codebase compares by (`normalizePath`), so
 *   `./src/a.ts` and `src/a.ts` are one file;
 * - **the criteria**, against the acceptance criteria the prompt carried, so
 *   a criterion that is not on the ticket is not a criterion of this pull
 *   request; and
 * - **the documents**, against the pages the prompt carried, so a rule that
 *   was never read cannot be contradicted.
 *
 * A finding whose every path was dropped goes with them: a finding that names
 * no file is a finding the developer cannot act on (R12). A *covered
 * criterion* whose every path was dropped does not simply disappear, though —
 * it moves to the uncovered list with the reason written down, because a
 * criterion that the model called covered and that nothing in the diff
 * supports has to be counted as not covered, and a criterion that is counted
 * nowhere is a criterion nobody reads about.
 *
 * A criterion of the ticket that the model did not mention at all is put in
 * the uncovered list as well, with a reason of its own: the ticket is the
 * list of what the pull request was asked to do, and a criterion the model
 * skipped is a criterion nobody read about.
 *
 * A criterion that is in both lists is one criterion: the covered one wins,
 * because the model said the diff addresses it, and the other one is
 * dropped.
 *
 * A mixed-intent claim whose every path was dropped is not "the diff does
 * not mix intents" either: it is `couldNotTell`, because the model said it
 * does and the evidence is gone (R9).
 *
 * The prose of a finding — its `evidence`, its `reason` — is the model's own
 * words. It is read by a person, not checked against a list, and it is left
 * as it is.
 *
 * @param audit the audit the model submitted
 * @param changedFiles the files the pull request changed
 * @param context the criteria and the pages the prompt carried
 * @returns the audit without the ungrounded paths, and what was dropped
 */
export function groundAudit(
  audit: PrAudit,
  changedFiles: readonly string[],
  context: GroundingContext,
): GroundingResult {
  const changed = new Set(changedFiles.map((path) => normalizePath(path)));
  // A criterion or a page without a text of its own is not one: an empty
  // line on the ticket and a checkbox with nothing behind it are both
  // nothing to be covered by, and a page without a title cannot be named
  // by a finding. Neither is in the set, so a finding about one is dropped
  // instead of being reported against nothing.
  const criteria = new Set(
    context.criteria.map((criterion) => normalizeText(criterion)).filter((text) => text.length > 0),
  );
  const documents = new Set(
    context.documents.map((document) => normalizeText(document)).filter((text) => text.length > 0),
  );
  const droppedPaths: string[] = [];

  const ground = (paths: readonly string[]): string[] => {
    const kept: string[] = [];
    for (const path of paths) {
      if (changed.has(normalizePath(path))) {
        kept.push(path);
      } else {
        droppedPaths.push(path);
      }
    }
    return kept;
  };

  let droppedFindings = 0;
  let movedCoverage = 0;

  const coveredCriteria: CriterionCoverage[] = [];
  const movedToUncovered: UncoveredCriterion[] = [];
  const movedTexts = new Set<string>();
  for (const entry of audit.coveredCriteria) {
    if (!criteria.has(normalizeText(entry.criterion))) {
      // The criterion is not on the ticket: it is not a criterion of this
      // pull request, and it is not reported as one.
      droppedFindings += 1;
      continue;
    }
    const files = ground(entry.files);
    if (files.length === 0) {
      // The model called this criterion covered and nothing in the diff
      // backs it up, so it is counted as not covered — with the reason of
      // the move written down.
      movedCoverage += 1;
      movedTexts.add(normalizeText(entry.criterion));
      movedToUncovered.push({
        criterion: entry.criterion,
        reason: entry.files.length === 0 ? REASON_COVERAGE_WITHOUT_FILES : REASON_COVERAGE_UNCONFIRMED,
      });
      continue;
    }
    coveredCriteria.push({ ...entry, files });
  }

  const coveredTexts = new Set(coveredCriteria.map((entry) => normalizeText(entry.criterion)));
  const uncoveredCriteria: UncoveredCriterion[] = [...movedToUncovered];
  for (const entry of audit.uncoveredCriteria) {
    if (!criteria.has(normalizeText(entry.criterion))) {
      droppedFindings += 1;
      continue;
    }
    if (coveredTexts.has(normalizeText(entry.criterion))) {
      // The model called this criterion covered and uncovered at the same
      // time. The covered answer wins, and the other one is dropped.
      droppedFindings += 1;
      continue;
    }
    if (movedTexts.has(normalizeText(entry.criterion))) {
      // The criterion was moved to the uncovered list already, with the
      // reason of the move. The model's own copy says less.
      droppedFindings += 1;
      continue;
    }
    uncoveredCriteria.push(entry);
  }

  // The criteria of the ticket the model did not mention at all. The ticket
  // is the list of what this pull request was asked to do, and a criterion
  // the model skipped is a criterion nobody read about.
  const answered = new Set(
    [...coveredCriteria, ...uncoveredCriteria].map((entry) => normalizeText(entry.criterion)),
  );
  for (const criterion of context.criteria) {
    const text = normalizeText(criterion);
    if (text.length === 0) {
      // A blank line on the ticket is not a criterion. Reporting it would
      // put a criterion in the list that the parser refuses to read, and
      // every answer that carries it would be read back as invalid.
      continue;
    }
    if (answered.has(text)) {
      continue;
    }
    uncoveredCriteria.push({
      criterion,
      reason: REASON_CRITERION_NOT_ANSWERED,
    });
  }

  const contradictions: Contradiction[] = [];
  for (const entry of audit.contradictions) {
    if (!documents.has(normalizeText(entry.document))) {
      // The page was never in the prompt, so the rule it holds was never read.
      droppedFindings += 1;
      continue;
    }
    const files = ground(entry.files);
    if (files.length === 0) {
      droppedFindings += 1;
      continue;
    }
    contradictions.push({ ...entry, files });
  }

  const mixedFiles = ground(audit.mixedIntent.files);
  const lostMixedClaim = audit.mixedIntent.mixed && mixedFiles.length === 0;
  const mixedIntent: MixedIntentAnswer = lostMixedClaim
    ? {
        mixed: false,
        couldNotTell: true,
        reason:
          audit.mixedIntent.files.length === 0
            ? REASON_MIXED_INTENT_WITHOUT_FILES
            : REASON_MIXED_INTENT_UNTOLD,
        files: [],
      }
    : { ...audit.mixedIntent, files: mixedFiles };

  return {
    audit: { ...audit, coveredCriteria, uncoveredCriteria, contradictions, mixedIntent },
    droppedPaths,
    droppedFindings,
    movedCoverage,
    lostMixedClaim,
  };
}

/**
 * Puts a piece of text into the spelling a set of texts is compared by.
 *
 * A model may write a criterion with a space at the end of it, with a
 * different case, with quotes around it, with a checkbox in front of it, with
 * the number of a list in front of it, or with two spaces where the ticket
 * has one. The text is still the same text, and a text that is dropped for a
 * space at the end of it is a text that silently disappeared from the report.
 *
 * The list marker is taken off before the checkbox, so that a criterion
 * written as a list of checkboxes ("- [ ]") is read as what it is: a
 * checkbox, and nothing behind it.
 *
 * @param text the text as it was written
 * @returns the text without its spaces, its case and its punctuation
 */
export function normalizeText(text: string): string {
  return text
    .trim()
    .replace(/^[-*]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/^\[(?:x|X| )?\]\s*/, '')
    .replace(/^["“‘']+/, '')
    .replace(/["“”‘’]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .toLowerCase();
}

/**
 * Reads a string that has to be there.
 *
 * An empty string is refused: the prompt asks for a sentence that names
 * something, and an empty one is not a sentence — it is a field the model
 * left blank to look certain (R12). A value that is not a string at all is
 * refused in the same way.
 *
 * @param value the value to read
 * @returns the text, or `null` when there is none to read
 */
function readText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().length === 0 ? null : value;
}

/**
 * Reads a list of strings that has to be there.
 *
 * Every entry has to be a string; one entry of the wrong shape refuses the
 * list, because a list with one unreadable entry in it is a list whose
 * meaning is unknown.
 *
 * A list that is not there at all is read as an empty list when the caller
 * says it is optional: a model that leaves a list out has said "nothing is
 * in it", and refusing the whole answer over an empty list would turn a
 * schema-conforming answer into a call that is paid for again on every push.
 *
 * @param value the value to read
 * @param options whether the list may be missing
 * @returns the list, or `null` when it cannot be read
 */
function readTextArray(
  value: unknown,
  options: { optional: boolean },
): string[] | null {
  if (value === undefined && options.optional) {
    return [];
  }
  if (!Array.isArray(value)) return null;
  const entries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return null;
    entries.push(entry);
  }
  return entries;
}

/**
 * Reads a list of objects that has to be there.
 */
function readArray(value: unknown, field: string): ParseResult<Record<string, unknown>[]> {
  if (!Array.isArray(value)) {
    return { ok: false, code: 'section_missing', detail: `the model did not submit "${field}"` };
  }
  const entries: Record<string, unknown>[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      return {
        ok: false,
        code: 'section_unreadable',
        detail: `the model submitted something this version cannot read in "${field}"`,
      };
    }
    entries.push(entry);
  }
  return { ok: true, value: entries };
}

/**
 * Whether a value is an object that can be read field by field.
 *
 * An array is not one: `Array.isArray` is checked, because an array has
 * numeric keys and reading `entry['criterion']` off one would answer `null`
 * rather than refusing the answer.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
