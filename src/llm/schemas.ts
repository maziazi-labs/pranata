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
          required: ['mixed', 'reason'],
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
  /** Whether the diff mixes unrelated intents. */
  mixed: boolean;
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
 * it — never a half-read value. A refusal is a sentence a person can read,
 * because it ends up in a panel.
 */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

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
    return { ok: false, reason: 'the model did not submit an audit at all.' };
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
    const files = readTextArray(entry['files']);
    if (criterion === null || evidence === null || files === null) {
      return { ok: false, reason: 'the model submitted a covered criterion this version cannot read.' };
    }
    coveredCriteria.push({ criterion, evidence, files });
  }

  const uncoveredCriteria: UncoveredCriterion[] = [];
  for (const entry of uncovered.value) {
    const criterion = readText(entry['criterion']);
    const reason = readText(entry['reason']);
    if (criterion === null || reason === null) {
      return { ok: false, reason: 'the model submitted an uncovered criterion this version cannot read.' };
    }
    uncoveredCriteria.push({ criterion, reason });
  }

  const mixedIntentValue = value['mixedIntent'];
  if (!isRecord(mixedIntentValue)) {
    return { ok: false, reason: 'the model did not answer whether the diff mixes intents.' };
  }
  const mixed = mixedIntentValue['mixed'];
  const mixedReason = readText(mixedIntentValue['reason']);
  const mixedFiles = readTextArray(mixedIntentValue['files']);
  if (typeof mixed !== 'boolean' || mixedReason === null || mixedFiles === null) {
    return { ok: false, reason: 'the model answered about the intent of the diff in a way this version cannot read.' };
  }

  const readContradictions: Contradiction[] = [];
  for (const entry of contradictions.value) {
    const document = readText(entry['document']);
    const rule = readText(entry['rule']);
    const reason = readText(entry['reason']);
    const files = readTextArray(entry['files']);
    if (document === null || rule === null || reason === null || files === null) {
      return { ok: false, reason: 'the model submitted a contradiction this version cannot read.' };
    }
    readContradictions.push({ document, rule, reason, files });
  }

  const summary = readText(value['summary']);
  if (summary === null) {
    return { ok: false, reason: 'the model did not summarise what the diff is about.' };
  }

  return {
    ok: true,
    value: {
      coveredCriteria,
      uncoveredCriteria,
      mixedIntent: { mixed, reason: mixedReason, files: mixedFiles },
      contradictions: readContradictions,
      summary,
    },
  };
}

/**
 * What the grounding gate did to an answer.
 *
 * The dropped paths are counted so that a caller can say how much of the
 * answer was not about the files the diff changed.
 */
export interface GroundingResult {
  /** The audit, with the paths that were not in the diff taken out. */
  audit: PrAudit;
  /** The paths that were dropped because the diff did not change them. */
  droppedPaths: string[];
  /** The findings that were dropped because every path in them was dropped. */
  droppedFindings: number;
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
 * A finding whose every path was dropped goes with them: a finding that names
 * no file is a finding the developer cannot act on (R12).
 *
 * Only the structured paths are checked. The prose of a finding — its
 * `evidence`, its `reason` — is the model's own words and cannot be checked
 * against a list of paths, so it is left as it is.
 *
 * @param audit the audit the model submitted
 * @param changedFiles the files the pull request changed
 * @returns the audit without the ungrounded paths, and what was dropped
 */
export function groundAudit(audit: PrAudit, changedFiles: readonly string[]): GroundingResult {
  const changed = new Set(changedFiles);
  const droppedPaths: string[] = [];

  const ground = (paths: readonly string[]): string[] => {
    const kept: string[] = [];
    for (const path of paths) {
      if (changed.has(path)) {
        kept.push(path);
      } else {
        droppedPaths.push(path);
      }
    }
    return kept;
  };

  let droppedFindings = 0;

  const coveredCriteria: CriterionCoverage[] = [];
  for (const entry of audit.coveredCriteria) {
    const files = ground(entry.files);
    if (files.length === 0) {
      droppedFindings += 1;
      continue;
    }
    coveredCriteria.push({ ...entry, files });
  }

  const contradictions: Contradiction[] = [];
  for (const entry of audit.contradictions) {
    const files = ground(entry.files);
    if (files.length === 0) {
      droppedFindings += 1;
      continue;
    }
    contradictions.push({ ...entry, files });
  }

  const mixedFiles = ground(audit.mixedIntent.files);
  const mixedIntent: MixedIntentAnswer =
    mixedFiles.length === 0 && audit.mixedIntent.files.length > 0
      ? { mixed: audit.mixedIntent.mixed, reason: audit.mixedIntent.reason, files: [] }
      : { ...audit.mixedIntent, files: mixedFiles };

  return { audit: { ...audit, coveredCriteria, contradictions, mixedIntent }, droppedPaths, droppedFindings };
}

/**
 * Reads a string that has to be there.
 *
 * An empty string is accepted: it is text the model chose to leave empty, and
 * refusing it would refuse the whole answer over a word. A value that is not
 * a string at all is refused.
 */
function readText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * Reads a list of strings that has to be there.
 *
 * Every entry has to be a string; one entry of the wrong shape refuses the
 * list, because a list with one unreadable entry in it is a list whose
 * meaning is unknown.
 */
function readTextArray(value: unknown): string[] | null {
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
    return { ok: false, reason: `the model did not submit "${field}".` };
  }
  const entries: Record<string, unknown>[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      return { ok: false, reason: `the model submitted something this version cannot read in "${field}".` };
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
