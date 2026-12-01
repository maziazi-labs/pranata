/**
 * The sentences the Check module says.
 *
 * Every reason a person reads about the check is written down here, once, in
 * the shape the naming document fixes: "Couldn't check this one — <what was
 * missing>." The sentences of the reasoning layer live in `src/llm/reasons.ts`
 * and are not repeated here; this file holds the ones the check itself owns.
 *
 * A sentence says what was missing and never blames the person whose pull
 * request it is about. The ones that name a code (`REASON_..._UNREADABLE`)
 * carry the code of the failure beside them, for the logs — the code travels
 * with the sentence and never replaces it.
 */

/** The pull request could not be read. */
export const REASON_PR_UNREADABLE =
  "Couldn't check this one — the pull request could not be read.";

/** The changes of the pull request could not be read. */
export const REASON_CHANGES_UNREADABLE =
  "Couldn't check this one — the changes could not be read.";

/** The repository of the pull request could not be read. */
export const REASON_REPOSITORY_UNREADABLE =
  "Couldn't check this one — the repository could not be read.";

/** No ticket was found for this pull request. */
export const REASON_NO_TICKET =
  "Couldn't check this one — no ticket was found for this pull request.";

/** The ticket of this pull request could not be read. */
export const REASON_TICKET_UNREADABLE =
  "Couldn't check this one — the ticket could not be read.";

/**
 * The acceptance criteria of the ticket could not be read.
 *
 * A field the site refuses to answer for is not a ticket without criteria: it
 * is a ticket whose criteria this app could not read, and the check may not
 * say that nothing covers them.
 */
export const REASON_CRITERIA_UNREADABLE =
  "Couldn't check this one — the acceptance criteria of the ticket could not be read.";

/**
 * The comments of the ticket could not be read.
 *
 * A list that came back in part is a list that could not be read: the comments
 * that are missing may say something about the work.
 */
export const REASON_COMMENTS_UNREADABLE =
  "Couldn't check this one — the comments of the ticket could not be read.";

/**
 * The links of the ticket could not be read.
 *
 * A list that came back in part is a list that could not be read: the link
 * that is missing may name the page the decisions were written down on.
 */
export const REASON_LINKS_UNREADABLE =
  "Couldn't check this one — the links of the ticket could not be read.";

/** The decision page could not be read. */
export const REASON_DECISION_PAGE_UNREADABLE =
  "Couldn't check this one — the decision page could not be read.";

/**
 * The history of the bugs could not be read.
 *
 * The history is a ranking input and not a check: the answer of the model
 * stands without it, and the files were ranked without it. It is said out
 * loud all the same, because a run that ranked the files by half of what it
 * could read is a run that did not do all it could.
 */
export const REASON_BUG_HISTORY_UNREADABLE =
  "Couldn't check this one — the history of the bugs could not be read, so the files were not ranked by it.";

/**
 * A burst of pushes holds the model run back.
 *
 * The check of the pull request that ran a moment ago is still the answer, so
 * the run is not spent again. The deterministic checks are not held back by
 * this: they have already run.
 */
export const REASON_MODEL_HELD =
  "Couldn't check this one — another check of this pull request just ran, so nothing was sent to the model.";

/** The store of the app could not be read, so the check could not run. */
export const REASON_STORE_UNREADABLE =
  "Couldn't check this one — the app could not read what it remembers, so nothing was sent to the model.";

/**
 * The answer of an earlier check is not in the cache any more.
 *
 * The claim said the pull request was already audited, and the run that
 * holds no claim may not ask the model: the answer is not there, and the
 * model may not be asked for one without a claim to hold. The run says so
 * instead of spending a credit that two runs could spend at once.
 */
export const REASON_ANSWER_NOT_CACHED =
  "Couldn't check this one — the answer of an earlier check was no longer in the cache, so nothing was sent to the model.";

/**
 * The merge gate holds the merge.
 *
 * The merge check is the one surface that may stop a merge, so the sentence
 * it says when it does is the one the naming document fixes: "Blocked by
 * Pranata: Check is holding".
 */
export const REASON_MERGE_BLOCKED = 'Blocked by Pranata: Check is holding';

/** The merge gate lets the merge through, because the check found nothing to fix. */
export const REASON_MERGE_CLEARED =
  "Cleared for review — Pranata's check found nothing to fix.";

/**
 * The gate holds the merge, and the state names nothing to fix.
 *
 * The status says the check is holding the pull request, but the state holds
 * no finding a person could act on. The gate says that, rather than counting
 * nothing ("0 things to fix first") and sending the reader away with no next
 * step.
 */
export const REASON_MERGE_NO_FIX_NAMED =
  'Blocked by Pranata: Check is holding — it did not say what to fix.';

/**
 * The merge check could not tell which pull request it is about.
 *
 * The payload is read defensively, because an exception inside a check is a
 * failed check, and a failed check is a merge that stops for the wrong
 * reason.
 */
export const REASON_MERGE_PAYLOAD_UNREADABLE =
  "Couldn't check this one — the merge check could not tell which pull request it is about.";

/**
 * The app has nothing to say about this pull request.
 *
 * No state is stored for it: the check has not run for it yet, or it ran and
 * decided nothing, and nothing was written. It is not a clearance and it is
 * not a hold.
 */
export const REASON_MERGE_NOT_CHECKED =
  "Couldn't check this one — Pranata has not checked this pull request yet.";

/**
 * The state of the pull request could not be read.
 *
 * The store could not be reached, or what it holds is not the shape the app
 * writes. A gate that cannot read the state must not look like a gate that
 * found nothing to block.
 */
export const REASON_MERGE_STATE_UNREADABLE =
  "Couldn't check this one — the app could not read what it remembers about this pull request.";

/**
 * The lead sent the pull request back with a fix plan.
 *
 * The status is not a hold of the check, so the merge gate does not block on
 * it — but the gate says what the state is, because a person reading the
 * merge check is about to merge this pull request.
 */
export const REASON_MERGE_SENT_BACK = 'Your lead sent this back with a fix plan.';

/** The pull request is behind `main`. */
export const REASON_MERGE_BEHIND_MAIN =
  'This pull request is behind `main` — rebase before you continue.';

/** The pull request was merged already. */
export const REASON_MERGE_ALREADY_MERGED = 'Merged. Ownership recorded.';

/**
 * The sentence that names the commit the state was reached at.
 *
 * The state of a pull request is written when the check decides something,
 * and it names the commit it decided at. The merge check cannot tell whether
 * that commit is the head of the pull request — the payload carries no
 * commit — so it says which commit it read, and nothing more.
 *
 * A commit that does not look like a commit is not named at all: a sentence
 * with a piece of a string in it says less than no sentence.
 *
 * @param commitSha the commit the state was reached at
 * @returns the sentence, or `null` when the commit cannot be named
 */
export function checkedAtSentence(commitSha: string): string | null {
  const trimmed = commitSha.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(trimmed)) return null;
  return `Checked at commit ${trimmed.slice(0, 7)}.`;
}

/**
 * The merge check does not hold the merge.
 *
 * It is said at the end of every sentence the merge check says when it does
 * not block, so that a person reading it knows that the merge is going
 * through.
 */
export const REASON_MERGE_NOT_BLOCKING = 'Not blocking.';

/**
 * A sentence that names the thing it is about.
 *
 * The model usually names the criterion or the page in its own words, and the
 * sentence is then left as it is. A sentence that does not name it gets the
 * name in front of it — a finding that names no artifact is noise.
 *
 * The shape lives here, with the other sentences of the module, and not in
 * the file that turns the answer of the model into a finding.
 *
 * @param subject the thing the finding is about
 * @param reason the sentence the finding carries
 * @returns the sentence, with the name of the thing in it
 */
export function findingSentence(subject: string, reason: string): string {
  const text = reason.trim();
  if (subject.length === 0 || text.includes(subject)) return text;
  return `${subject} — ${text}`;
}
