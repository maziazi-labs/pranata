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
 * The pull request carries no brief.
 *
 * This app may not read the ticket of a pull request — the platform does not
 * let one app hold a pull request scope and a site scope at the same time —
 * so the criteria the diff is audited against travel in the description of
 * the pull request, as the brief the site app compiled. A description that
 * carries no brief holds no criteria: the audit cannot be given, and the run
 * says where the criteria come from and how to bring them.
 */
export const REASON_NO_BRIEF =
  "Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.";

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
 * The check answered what it could, and could not answer everything.
 *
 * The **deterministic** checks passed and an **advisory** one could not tell
 * — the model was out of reach, or there was nothing to ask it about. The
 * run is neither a pass nor a hold: it says what it could and could not
 * decide, and it never holds a merge (R9).
 *
 * The state carries no reason of its own, so the sentence is the general one:
 * what the state says is that a part of the check did not answer.
 */
export const REASON_CHECKED_WITH_GAPS =
  'Checked with gaps — the checks that ran found nothing to fix, but one of them could not answer.';

/**
 * The panel says the check answered what it could.
 *
 * The panel adds the one thing a developer can do about it: the criteria
 * audit runs when the description of the pull request carries a brief, and
 * the brief comes from the ticket in Jira. A pull request that carries none
 * is not held and not cleared — it is checked with gaps, and the panel says
 * where the criteria come from.
 *
 * The nudge is **conditional**, because a gap is not always a missing brief:
 * the model may have been held by a burst of pushes, or the store may have
 * been unreadable, and then a brief is already there and pasting one changes
 * nothing. The panel never claims the brief is the cause — the reason the
 * run actually gave travels with the run, next to this sentence.
 */
export const REASON_PANEL_GAPS =
  'Checked with gaps — one of the checks could not answer. If the description carries no Pranata Brief, paste the brief from Jira, or add an Acceptance Criteria section, and the criteria audit runs.';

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
 * The labels of the buttons of the panel.
 *
 * They are fixed by the naming document, like every other string a person
 * reads, and they live here so that the page and the document cannot drift
 * apart.
 */

/** The button that runs the check again. */
export const PANEL_BUTTON_RUN_CHECK = 'Run check';

/** The button that takes the things to fix to the clipboard. */
export const PANEL_BUTTON_COPY_FIX = 'Copy fix instructions';

/**
 * The panel says the check found nothing to fix.
 *
 * The panel and the merge gate say it in different words on purpose: the
 * merge gate answers a person who is about to merge, and the panel answers a
 * developer who is about to push again.
 */
export const REASON_PANEL_CLEARED = 'Cleared for review';

/**
 * The panel says the check is holding the pull request.
 *
 * The count is the count of the things that are **shown**: a finding that is
 * blank is not a thing a person could act on, so it is not counted. A hold
 * that names nothing to fix says so, rather than counting nothing and
 * sending the reader away with no next step.
 *
 * @param fixCount how many things there are to fix
 * @returns the sentence the panel shows
 */
export function panelHoldingHeadline(fixCount: number): string {
  if (fixCount <= 0) {
    return REASON_PANEL_HOLD_NO_FIX;
  }
  return fixCount === 1
    ? 'Holding — 1 thing to fix first'
    : `Holding — ${fixCount} things to fix first`;
}

/**
 * The panel says the check is holding and named nothing to fix.
 */
export const REASON_PANEL_HOLD_NO_FIX = 'Holding — it did not say what to fix.';

/**
 * The panel says that the check is running.
 *
 * It is said while the button is pressed, so that a person who asked for a
 * check knows that the app is answering.
 */
export const REASON_PANEL_RUNNING = 'Running the check…';

/**
 * The clipboard took the instructions.
 */
export const REASON_PANEL_COPIED = 'Copied to the clipboard.';

/**
 * The panel could not tell which pull request it is about.
 *
 * The context of the panel names the pull request, and a context that could
 * not be read names none. The panel says so rather than asking about a pull
 * request it does not know — and it says so only when the **page's** words
 * name none either: a context that names none may still be answered by the
 * words the page read.
 */
export const REASON_PANEL_NO_TARGET =
  "Couldn't check this one — the panel could not tell which pull request it is about.";

/**
 * The run could not be answered.
 *
 * The button was pressed and the app could not answer. The state the pull
 * request already has is still the state it has, and the panel says that
 * the run did not happen.
 */
export const REASON_PANEL_RUN_FAILED = "Couldn't run the check — the app could not answer.";

/**
 * The person may not read this pull request.
 *
 * The panel answers about a pull request, and it answers it to a person. The
 * app holds the site's own read permission, so a read made as the app would
 * say yes to everybody — the panel asks the platform as the **person**
 * instead, and a pull request that person may not see is one sentence.
 *
 * The sentence says nothing about the pull request: a pull request that is
 * not there and a pull request the person may not see are the same answer,
 * so the panel does not tell a caller which of the two it was.
 */
export const REASON_PANEL_REFUSED =
  "Couldn't check this one — this pull request is not available to you.";

/**
 * The app could not check whether the person may read this pull request.
 *
 * The platform did not answer, so nothing is known about this person's
 * permission. It is not a refusal: the panel says that the check did not
 * happen rather than pretending the person was turned away.
 */
export const REASON_PANEL_UNVERIFIED =
  "Couldn't check this one — the app could not check your access to this pull request.";

/**
 * The list of the open pull requests could not be read whole.
 *
 * The Watch module compares the open pull requests with each other — the
 * rebase radar and the stale watchdog — and both of them need the whole
 * list. A list that could not be read whole is a fact about the whole
 * installation, and it is said here, next to the standing of the pull
 * request: a person who reads "cleared" must not read it as "everything was
 * compared".
 */
export const REASON_PANEL_WATCH_BLIND =
  "Couldn't see the whole list of open pull requests — the rebase radar and the stale watchdog could not compare them.";

/**
 * The clipboard was not reachable.
 *
 * The instructions are on the screen either way, so the person can take
 * them by hand.
 */
export const REASON_PANEL_COPY_FAILED =
  "Couldn't reach the clipboard — copy the text above.";

/**
 * The badges of the panel and of the card.
 *
 * They are the short words the naming document fixes for each state, and
 * they are what a developer reads first: the panel says more, and the card
 * says only this.
 */
export const PANEL_BADGE_CLEARED = 'Cleared';

/** The badge of a pull request the check is holding. */
export const PANEL_BADGE_HOLDING = 'Holding';

/** The badge of a pull request the lead sent back. */
export const PANEL_BADGE_SENT_BACK = 'Sent back';

/** The badge of a pull request that is behind `main`. */
export const PANEL_BADGE_BEHIND_MAIN = 'Behind main';

/** The badge of a pull request that was merged. */
export const PANEL_BADGE_MERGED = 'Merged';

/** The badge of a pull request whose check answered what it could. */
export const PANEL_BADGE_CHECKED_WITH_GAPS = 'Checked with gaps';

/** The badge of a pull request nobody has checked yet. */
export const PANEL_BADGE_NOT_CHECKED = 'Not checked';

/**
 * What the panel says the first time it meets a pull request.
 *
 * The badge says a check has not happened; this sentence says what will make
 * one happen, and where the ticket goes. It is shown **beside** the badge,
 * because the state is still "not checked" and hiding it would be a lie in
 * the other direction.
 *
 * Nothing in it is a configuration step: the check runs by itself, and the
 * key is found without being asked for.
 */
export const REASON_PANEL_FIRST_RUN =
  'A check runs by itself when this pull request opens or changes. The Jira key in the title — or the branch, or the description — is what lets it ground itself. There is nothing to configure; press Run check to start one now.';

/** The badge of a pull request the app could not read what it remembers about. */
export const PANEL_BADGE_UNKNOWN = 'Unknown';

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
