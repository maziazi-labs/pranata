/**
 * The sentences the Trace module says about a bug.
 *
 * Every reason a person reads about the attribution of a bug is written down
 * here, once, in the shape the naming document fixes: a sentence says what
 * was observed, names the artifact it concerns, and says plainly when
 * something could not be read.
 *
 * The sentences of the Check module live in `src/modules/check/reasons.ts`
 * and are not repeated here; this file holds the ones the bug panel owns.
 */

/** The badge the panel shows when a pull request was traced to the bug. */
export const PANEL_BADGE_TRACED = 'Traced';

/** The badge the panel shows when nothing was traced to the bug. */
export const PANEL_BADGE_NOT_TRACED = 'Not traced';

/** The badge the panel shows when the app could not read what it remembers. */
export const PANEL_BADGE_UNKNOWN = 'Unknown';

/** The headline the panel shows when a pull request was traced to the bug. */
export const REASON_PANEL_TRACED = 'This bug is probably caused by a pull request.';

/** The headline the panel shows when nothing was traced to the bug. */
export const REASON_PANEL_NOT_TRACED = 'No pull request has been traced to this bug yet.';

/**
 * The headline the panel shows when the app could not read what it remembers.
 *
 * A bug that could not be traced is not a bug that has no cause: the app
 * does not know, and it says so.
 */
export const REASON_PANEL_STATE_UNREADABLE =
  "Couldn't trace this bug — the app could not read what it remembers.";

/** The attribution of the bug could not be read. */
export const REASON_ATTRIBUTION_UNREADABLE =
  "Couldn't trace this bug — the attribution could not be read.";

/**
 * The merge of the pull request could not be read.
 *
 * The pull request is still named — its number is in the attribution — so
 * the panel says that only the number is shown.
 */
export const REASON_MERGE_RECORD_UNREADABLE =
  'The merge of the pull request could not be read, so only its number is shown.';

/** The author of the pull request could not be read. */
export const REASON_AUTHOR_UNREADABLE = "Couldn't read the author of the pull request.";

/**
 * The author of the pull request has no Atlassian account.
 *
 * Jira names its people by an account id, and the pull request platform
 * does not always carry one. Without it there is nobody to assign the bug
 * to, and the panel says that instead of offering a button that cannot
 * work.
 */
export const REASON_AUTHOR_UNMATCHED =
  'The author of the pull request could not be matched to an Atlassian account, so the assignment is not offered.';

/** The workload of the author could not be read. */
export const REASON_WORKLOAD_UNREADABLE = "Couldn't read the workload of the author.";

/**
 * The Teamwork Graph did not answer, and Jira answered instead.
 *
 * The workload is still the workload; what is said is where it came from.
 */
export const REASON_WORKLOAD_FROM_JIRA =
  'The Teamwork Graph did not answer, so the workload comes from Jira.';

/** The button that assigns the bug to the author of the pull request. */
export const BUTTON_ASSIGN_TO_AUTHOR = 'Assign to the author';

/** The label of the pull request a bug is traced to. */
export const LABEL_PULL_REQUEST = 'Pull request';

/** The label of the merge of the pull request. */
export const LABEL_MERGED = 'Merged';

/** The label of the workload of the author. */
export const LABEL_WORKLOAD = 'What the author is carrying';

/** The label of the source of the attribution. */
export const LABEL_ATTRIBUTION_SOURCE = 'How it was traced';

/**
 * The sentence that says the graph did not answer, and Jira did.
 *
 * @returns the sentence
 */
export function workloadFromJiraSentence(): string {
  return REASON_WORKLOAD_FROM_JIRA;
}

/**
 * The sentence that says the bug was assigned to its author.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @param displayName the name the author is shown under, when there is one
 * @returns the sentence
 */
export function assignedSentence(issueKey: string, displayName: string | null): string {
  const who = displayName === null || displayName.length === 0 ? 'the author' : displayName;
  return `Assigned ${issueKey} to ${who}.`;
}

/**
 * The sentence that says Jira refused the assignment.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the sentence
 */
export function assignRefusedSentence(issueKey: string): string {
  return `Couldn't assign ${issueKey} — Jira refused the change.`;
}

/**
 * The sentence that says Jira could not be reached.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the sentence
 */
export function assignUnavailableSentence(issueKey: string): string {
  return `Couldn't assign ${issueKey} — Jira could not be reached.`;
}

/**
 * The sentence that says the bug was not assigned because there is nobody
 * to assign it to.
 *
 * The author of the pull request is known to the pull request platform and
 * not to Jira, and a bug cannot be given to a person Jira cannot name.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the sentence
 */
export function assignWithoutAuthorSentence(issueKey: string): string {
  return `Couldn't assign ${issueKey} — Jira does not know the author of the pull request.`;
}

/**
 * The sentence that says the bug was not assigned because nothing was
 * traced to it.
 *
 * There is no pull request to assign the bug from, so there is nobody to
 * assign it to — and Jira never refused anything.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the sentence
 */
export function assignWithoutCauseSentence(issueKey: string): string {
  return `Couldn't assign ${issueKey} — no pull request has been traced to this bug.`;
}

/**
 * The sentence the panel shows when the answer did not come.
 *
 * The panel could not ask, or the answer was not one the panel knows how to
 * read. Either way the panel does not know, and it says so.
 */
export const REASON_BUG_PANEL_FAILED =
  "Couldn't read what the app remembers about this bug.";

/**
 * The sentence the panel shows while the assignment is in flight.
 */
export const REASON_BUG_ASSIGNING = 'Assigning the bug…';

/**
 * The sentence that says the panel does not know which bug it is about.
 *
 * @returns the sentence
 */
export function assignWithoutIssueSentence(): string {
  return "Couldn't assign — the panel did not name a bug.";
}
