/**
 * The prompts the app sends.
 *
 * A prompt is built here and nowhere else, so that the order of its sections
 * is written down once and cannot drift between the calls that need it.
 *
 * The order is **static first**: the system message and the shape of the
 * answer come first, then the parts that rarely change — the decisions
 * written down in Confluence, the acceptance criteria on the ticket — and
 * last the part that changes with every push, the diff. Two things come out
 * of that order. The stable text sits in front of the variable text, which is
 * what the model's attention follows best; and the part that changes most is
 * the part that can be cut, because the packer has already cut it to the
 * budget.
 */

/**
 * A prompt, ready to be sent.
 */
export interface BuiltPrompt {
  /** The system message: the role, the shape of the answer, the rules. */
  system: string;
  /** The user message: the context and the diff. */
  user: string;
}

/**
 * One decision that was written down, and where it was written.
 */
export interface WrittenRule {
  /** The title of the page the rule is on. */
  title: string;
  /** The rule itself, as the page spells it. */
  rule: string;
}

/**
 * What the audit prompt is built from.
 */
export interface AuditPromptInput {
  /** The ticket the pull request is against. */
  issueKey: string;
  /** The acceptance criteria on the ticket, in the ticket's order. */
  acceptanceCriteria: readonly string[];
  /** The decisions that were written down about this work. */
  writtenRules: readonly WrittenRule[];
  /** The files the pull request changed. */
  changedFiles: readonly string[];
  /** The risk-packed diff: the text the packer produced. */
  packedDiff: string;
  /** What the packer left out, in plain words, when it left anything out. */
  packedNote: string | null;
}

/**
 * Builds the prompt of the Check audit.
 *
 * @param input the ticket, the written decisions and the packed diff
 * @returns the prompt, in the order the sections are sent
 */
export function buildAuditPrompt(input: AuditPromptInput): BuiltPrompt {
  return {
    system: auditSystemPrompt(),
    user: [
      writtenRulesSection(input.writtenRules),
      acceptanceCriteriaSection(input.issueKey, input.acceptanceCriteria),
      diffSection(input.changedFiles, input.packedDiff, input.packedNote),
    ]
      .filter((section) => section !== null)
      .join('\n\n'),
  };
}

/**
 * The system message of the audit.
 *
 * It names the job, the shape of the answer, and the three rules the model
 * must not break: cite only the files that were changed, say so when the
 * answer is not clear, and answer with the tool rather than with prose.
 */
function auditSystemPrompt(): string {
  return [
    'You are reviewing one pull request against its ticket and against the decisions written down about it.',
    'You must call the submit_pr_audit tool with your answer. Do not answer in prose.',
    'The tool takes: coveredCriteria (the acceptance criteria the diff addresses, each with the evidence and the changed files that address it),',
    'uncoveredCriteria (the acceptance criteria nothing in the diff addresses, each with the reason),',
    'mixedIntent (whether the diff mixes unrelated intents, the reason, and the changed files that carry the second intent),',
    'contradictions (the written decisions the diff contradicts, each with the page title, the rule, the reason and the changed files that contradict it),',
    'and summary (one sentence on what the diff is about).',
    'Rules:',
    '- Name only the files the diff changed. If a finding is about a file that is not in the changed file list, leave that file out.',
    '- If the diff does not answer whether something is covered, say it is not covered. Do not guess, and do not leave the field empty to look certain.',
    '- A criterion is covered only when the diff itself addresses it. A file that merely exists in the ticket does not cover anything.',
  ].join(' ');
}

/**
 * The section with the decisions that were written down.
 *
 * It comes first because it is the most stable text in the prompt: the pages
 * behind a ticket change far less often than the diff does.
 */
function writtenRulesSection(rules: readonly WrittenRule[]): string | null {
  if (rules.length === 0) {
    return null;
  }
  const lines = rules.map((rule) => `- ${rule.title}: ${rule.rule}`);
  return ['### Decisions written down', ...lines].join('\n');
}

/**
 * The section with the acceptance criteria of the ticket.
 */
function acceptanceCriteriaSection(issueKey: string, criteria: readonly string[]): string | null {
  if (criteria.length === 0) {
    return null;
  }
  const lines = criteria.map((criterion) => `- ${criterion}`);
  return [`### Acceptance criteria on ${issueKey}`, ...lines].join('\n');
}

/**
 * The section with the changed files and the diff.
 *
 * It comes last because it is the part that changes with every push, and it
 * is the part the packer has already cut to the budget. When the packer left
 * something out, the note says so — a prompt that hides its own gaps is a
 * prompt that answers as if it had seen everything.
 */
function diffSection(
  changedFiles: readonly string[],
  packedDiff: string,
  packedNote: string | null,
): string | null {
  if (changedFiles.length === 0 && packedDiff.length === 0) {
    return null;
  }
  const parts: string[] = ['### Changed files', ...changedFiles.map((path) => `- ${path}`)];
  if (packedDiff.length > 0) {
    parts.push('### Diff', packedDiff);
  }
  if (packedNote !== null && packedNote.length > 0) {
    parts.push(`### What is missing from the diff`, packedNote);
  }
  return parts.join('\n');
}
