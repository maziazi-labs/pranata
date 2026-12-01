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

/** The decision page could not be read. */
export const REASON_DECISION_PAGE_UNREADABLE =
  "Couldn't check this one — the decision page could not be read.";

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
