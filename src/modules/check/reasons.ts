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
