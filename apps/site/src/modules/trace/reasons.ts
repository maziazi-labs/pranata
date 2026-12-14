/**
 * The sentences the Trace module says about a bug.
 *
 * Every reason a person reads about the likely owner of a bug is written
 * down here, once, in the shape the naming document fixes: a sentence says
 * what was observed, names the artifact it concerns, and says plainly when
 * something could not be read.
 *
 * The panel of this app names **no pull request**: the pull request that
 * caused a bug lives in the other app of Pranata, and this app may not read
 * it. The sentences here are therefore about the likely owner and about what
 * could not be read.
 *
 * The sentences of the Check module live in
 * `apps/bitbucket/src/modules/check/reasons.ts` and are not repeated here;
 * this file holds the ones the bug panel owns.
 */

/** The badge the panel shows when a likely owner was found. */
export const PANEL_BADGE_OWNER_NAMED = 'Likely owner';

/** The badge the panel shows when no issue that names the module is assigned. */
export const PANEL_BADGE_NO_OWNER = 'No likely owner';

/** The badge the panel shows when the app could not read what it needs. */
export const PANEL_BADGE_UNKNOWN = 'Unknown';

/**
 * The headline the panel shows when a likely owner was found.
 *
 * The owner is a **likely** one: it is the person who carries the most of
 * the issues that mention the modules the bug names, and the panel says so.
 */
export const REASON_PANEL_OWNER_NAMED =
  'This bug is probably owned by the person below — they carry the most issues that mention the modules it names.';

/**
 * The headline the panel shows when nobody carries the module.
 *
 * The reads worked and there is nobody: that is an answer, and it is not a
 * failure.
 */
export const REASON_PANEL_NO_OWNER =
  'No issue that mentions the modules this bug names is assigned to anybody.';

/**
 * The headline the panel shows when the app could not read what it needs.
 *
 * A bug whose owner could not be found is not a bug that has no owner: the
 * app does not know, and it says so.
 */
export const REASON_PANEL_STATE_UNREADABLE =
  "Couldn't find the likely owner — the app could not read what it needs.";

/** The bug itself could not be read. */
export const REASON_ISSUE_UNREADABLE =
  "Couldn't find the likely owner — this bug could not be read.";

/**
 * This account may not read the bug.
 *
 * The reads of this panel run as the person who is looking at it, so a bug
 * this account may not read is a bug the app does not know — and the panel
 * says **that**, rather than that the bug could not be read at all.
 */
export const REASON_ISSUE_NOT_READABLE =
  "Couldn't find the likely owner — this account may not read this bug.";

/** The issues that mention the modules of the bug could not be read. */
export const REASON_MODULE_SEARCH_UNREADABLE =
  "Couldn't find the likely owner — the issues that mention the modules could not be read.";

/**
 * This account may not read the issues that mention the modules of the bug.
 *
 * The search is made as the person who is looking, so a refusal is about that
 * account — and the panel says so, rather than that the issues could not be
 * read at all.
 */
export const REASON_MODULE_SEARCH_NOT_READABLE =
  "Couldn't find the likely owner — this account may not read the issues that mention the modules.";

/** The workload of the likely owner could not be read. */
export const REASON_WORKLOAD_UNREADABLE = "Couldn't read the workload of the likely owner.";

/**
 * The Teamwork Graph did not answer, and Jira answered instead.
 *
 * The workload is still the workload; what is said is where it came from.
 */
export const REASON_WORKLOAD_FROM_JIRA =
  'The Teamwork Graph did not answer, so the workload comes from Jira.';

/** The button that assigns the bug to the likely owner. */
export const BUTTON_ASSIGN_TO_OWNER = 'Assign to the owner';

/** The label of the likely owner. */
export const LABEL_OWNER = 'Likely owner';

/** The label of the modules the bug names. */
export const LABEL_MODULES = 'The modules this bug names';

/** The label of the workload of the likely owner. */
export const LABEL_WORKLOAD = 'What the likely owner is carrying';

/**
 * The caption that says the workload came from the Teamwork Graph.
 *
 * The workload is read from the graph first and from Jira REST when the
 * graph does not answer, and the two are told apart by the caption: a
 * person reading the panel can see which of them answered.
 */
export const LABEL_WORKLOAD_SOURCE_TWG = 'Source: Teamwork Graph';

/**
 * The sentence that says the bug was assigned to its likely owner.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @param displayName the name the owner is shown under, when there is one
 * @returns the sentence
 */
export function assignedSentence(issueKey: string, displayName: string | null): string {
  const who = displayName === null || displayName.length === 0 ? 'the likely owner' : displayName;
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
 * The panel may name nobody when no issue that mentions the modules of the
 * bug is assigned, and a bug cannot be given to a person nobody may name.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns the sentence
 */
export function assignWithoutOwnerSentence(issueKey: string): string {
  return `Couldn't assign ${issueKey} — no likely owner could be named.`;
}

/**
 * The sentence the panel shows when the answer did not come.
 *
 * The panel could not ask, or the answer was not one the panel knows how to
 * read. Either way the panel does not know, and it says so.
 */
export const REASON_BUG_PANEL_FAILED =
  "Couldn't read what the app needs to name the likely owner of this bug.";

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
