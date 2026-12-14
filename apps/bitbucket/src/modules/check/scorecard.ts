/**
 * The clearance scorecard — the one comment the Check module keeps on a pull
 * request.
 *
 * A Free Bitbucket workspace has no merge check: the gate the app writes is
 * not shown there, and a pull request that was held looks like a pull request
 * nobody looked at. The scorecard is what a person reads instead — a comment
 * on the pull request itself that says where the work stands, what holds it,
 * what the diff is checked against and what it could not be told.
 *
 * **One pull request holds one scorecard.** The comment is found by the mark
 * it carries and updated in its place, so a pull request that was pushed to
 * five times carries one comment and not five. The mark is an HTML comment,
 * so it is not shown when the comment is rendered — it is the identity of the
 * comment, not a sentence for a person.
 *
 * The scorecard is **advisory except for the blockers**: the things that hold
 * the pull request are the deterministic findings, and everything else — the
 * acceptance criteria, the decisions that were written down, the files that
 * carried bugs — is shown as context. A person who reads the scorecard knows
 * what to fix and what the check could not tell.
 *
 * The builder is a pure function over plain data: what it writes is decided
 * here, and the module that writes it only carries the text to the platform.
 */

import type { PullRequestStatus } from '../../../../../src/core/types';

/**
 * The states the scorecard is written for.
 *
 * The Check module writes three of the states a pull request can be in: the
 * ones that say where the **check** of the pull request stands. The other
 * three are written by the modules that decide and that watch, and the
 * scorecard of the check is not about them.
 */
export type ClearanceStatus = Extract<
  PullRequestStatus,
  'NEEDS_FIX' | 'READY_FOR_LEAD' | 'CHECKED_WITH_GAPS'
>;

/**
 * The mark that identifies the scorecard of a pull request.
 *
 * It is an HTML comment, so a rendered comment does not show it, and it is
 * the one thing in the comment that is not a sentence for a person.
 */
export const CLEARANCE_MARKER = '<!-- pranata:clearance:v1 -->';

/**
 * What the model answered about the acceptance criteria.
 */
export interface ClearanceCoverage {
  /** The criteria the diff addresses. */
  covered: readonly string[];
  /** The criteria the diff does not address, and why. */
  uncovered: readonly { criterion: string; reason: string }[];
}

/**
 * One thing that holds the pull request.
 */
export interface ClearanceBlocker {
  /** The sentence a person reads. */
  message: string;
  /** The files the blocker is about. */
  files: readonly string[];
}

/**
 * What the scorecard is written from.
 */
export interface ClearanceScorecardInput {
  /** Where the pull request stands. */
  status: ClearanceStatus;
  /** The findings that hold the pull request. */
  blockers: readonly ClearanceBlocker[];
  /** The acceptance criteria the diff is audited against. */
  criteria: readonly string[];
  /** What the model answered about the criteria, when it answered. */
  coverage: ClearanceCoverage | null;
  /** The decisions that were written down behind the criteria. */
  rules: readonly { title: string; rule: string }[];
  /** The files that carried bugs before. */
  bugHistory: readonly { path: string; bugCount: number }[];
  /** The reasons the run could not tell everything. */
  degradations: readonly string[];
}

/**
 * How many files of the history of the bugs the scorecard names.
 *
 * The history is a hint and not a contract: the files that carried the most
 * bugs are the ones worth naming, and ten of them are enough to point a
 * reviewer at the hot part of a repository.
 */
export const MAX_HISTORY_FILES = 10;

/**
 * Where the pull request stands, in the words a person reads.
 *
 * The words are the three the issue fixes, and they say what a person has to
 * do next: fix the work, send it to the lead, or read why one of the checks
 * could not answer.
 */
const HEADLINES: Record<ClearanceStatus, { title: string; sentence: string }> = {
  NEEDS_FIX: {
    title: 'HELD — NEEDS FIX',
    sentence:
      "Pranata's check is holding this pull request. Fix what is listed below and push again — this comment is updated in place, so there is only one of them.",
  },
  READY_FOR_LEAD: {
    title: 'CLEARED — READY FOR LEAD',
    sentence:
      "Pranata's check found nothing to fix. This pull request is ready for the lead.",
  },
  CHECKED_WITH_GAPS: {
    title: 'CHECKED WITH GAPS',
    sentence:
      'The checks that ran found nothing to fix, but one of them could not answer. What it could not tell is below.',
  },
};

/**
 * Writes the scorecard of a pull request.
 *
 * @param input what the scorecard is written from
 * @returns the text of the comment
 */
export function clearanceScorecard(input: ClearanceScorecardInput): string {
  const headline = HEADLINES[input.status];

  const parts: string[] = [CLEARANCE_MARKER, '', `**${headline.title}**`, '', headline.sentence];

  const blockers = blockerSection(input.blockers);
  if (blockers !== null) parts.push('', blockers);

  const criteria = criteriaSection(input.criteria, input.coverage);
  if (criteria !== null) parts.push('', criteria);

  const rules = rulesSection(input.rules);
  if (rules !== null) parts.push('', rules);

  const history = historySection(input.bugHistory);
  if (history !== null) parts.push('', history);

  const gaps = gapsSection(input.degradations);
  if (gaps !== null) parts.push('', gaps);

  return parts.join('\n');
}

/**
 * The section of the things that hold the pull request.
 *
 * A pull request that is held and names nothing is a pull request a person
 * cannot act on, and the section says so rather than showing an empty list.
 *
 * @param blockers the findings that hold the pull request
 * @returns the section, or `null` when nothing holds it
 */
function blockerSection(blockers: readonly ClearanceBlocker[]): string | null {
  if (blockers.length === 0) return null;
  const lines = blockers.map((blocker) => `- ${blocker.message}`);
  return ['**What to fix**', '', ...lines].join('\n');
}

/**
 * The section of the acceptance criteria.
 *
 * The checklist is **advisory**: a criterion the diff does not address is
 * something the model did not find covered, and it never holds a merge. A
 * criterion the model never judged is shown as it is — neither covered nor
 * uncovered — because a criterion that was not looked at is not a criterion
 * the diff failed to cover.
 *
 * @param criteria the acceptance criteria
 * @param coverage what the model answered about them, when it answered
 * @returns the section, or `null` when there are no criteria
 */
function criteriaSection(
  criteria: readonly string[],
  coverage: ClearanceCoverage | null,
): string | null {
  if (criteria.length === 0) return null;

  const covered = new Set((coverage?.covered ?? []).map((criterion) => criterion.trim()));
  const uncovered = new Map(
    (coverage?.uncovered ?? []).map((entry) => [entry.criterion.trim(), entry.reason.trim()]),
  );

  const lines = criteria.map((criterion, index) => {
    const text = criterion.trim();
    const number = `AC-${index + 1}`;
    if (covered.has(text)) return `- [x] ${number} — ${text}`;
    const reason = uncovered.get(text);
    if (reason !== undefined && reason.length > 0) {
      return `- [ ] ${number} — ${text} — nothing in the diff addresses it: ${reason}`;
    }
    return `- [ ] ${number} — ${text}`;
  });

  return ['**Acceptance criteria (advisory)**', '', ...lines].join('\n');
}

/**
 * The section of the decisions that were written down.
 *
 * @param rules the decisions that were written down
 * @returns the section, or `null` when there are none
 */
function rulesSection(rules: readonly { title: string; rule: string }[]): string | null {
  if (rules.length === 0) return null;
  const lines = rules.map((rule) =>
    rule.title.length > 0 ? `- ${rule.title} — ${rule.rule}` : `- ${rule.rule}`,
  );
  return ['**Decisions written down (advisory)**', '', ...lines].join('\n');
}

/**
 * The section of the files that carried bugs before.
 *
 * The files are named with the number of bugs they were blamed in, and the
 * path is in backticks: a person reads it as a path, and a path is what they
 * have to look at.
 *
 * @param history the files that carried bugs before
 * @returns the section, or `null` when there is no history
 */
function historySection(history: readonly { path: string; bugCount: number }[]): string | null {
  if (history.length === 0) return null;
  const lines = history
    .slice(0, MAX_HISTORY_FILES)
    .map((entry) => `- \`${entry.path}\` — carried ${entry.bugCount} ${bugsOf(entry.bugCount)}`);
  return ['**Historical bug risk**', '', ...lines].join('\n');
}

/**
 * The word for a number of bugs.
 *
 * @param count how many bugs
 * @returns the word that fits the number
 */
function bugsOf(count: number): string {
  return count === 1 ? 'bug' : 'bugs';
}

/**
 * The section of what the run could not tell.
 *
 * @param degradations the reasons the run could not tell everything
 * @returns the section, or `null` when the run told everything
 */
function gapsSection(degradations: readonly string[]): string | null {
  if (degradations.length === 0) return null;
  const lines = degradations.map((reason) => `- ${reason}`);
  return ['**What could not be answered**', '', ...lines].join('\n');
}
