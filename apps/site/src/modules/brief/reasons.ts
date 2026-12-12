/**
 * The sentences the Brief module says about a ticket.
 *
 * Every reason a person reads about the brief of a ticket is written down
 * here, once: a sentence says what was observed, names the artifact it
 * concerns, and says plainly when something could not be read.
 *
 * The module compiles a ticket into the **Bridge envelope** — the piece of
 * text a developer pastes into the description of a pull request — and the
 * sentences here are about that compilation: what was compiled, what was not
 * compiled, and what could not be read while it was compiled.
 *
 * **No sentence here blames anybody.** A ticket that could not be read is not
 * a ticket nobody filled in; a page that could not be read is not a page
 * nobody wrote. The sentences say what the app could not read, and stop
 * there.
 *
 * The sentences of the Trace module live in
 * `apps/site/src/modules/trace/reasons.ts` and are not repeated here; this
 * file holds the ones the brief panel owns.
 */

/** The badge the panel shows when a brief was compiled. */
export const PANEL_BADGE_COMPILED = 'Brief compiled';

/** The badge the panel shows when the ticket carries nothing to compile. */
export const PANEL_BADGE_EMPTY = 'Nothing to compile';

/** The badge the panel shows when the app could not read what it needs. */
export const PANEL_BADGE_UNKNOWN = 'Unknown';

/**
 * The headline the panel shows when a brief was compiled.
 *
 * The brief is what a developer pastes into the description of the pull
 * request, and the panel says so.
 */
export const REASON_PANEL_BRIEF_READY =
  'The brief of this ticket is ready — copy it into the description of the pull request.';

/**
 * The headline the panel shows when the ticket carries no criteria.
 *
 * A brief with no acceptance criteria is an empty contract: there is nothing
 * to audit a diff against, and the panel says that instead of handing over
 * an envelope that promises nothing.
 */
export const REASON_PANEL_BRIEF_EMPTY =
  'This ticket has no acceptance criteria — there is nothing to compile.';

/**
 * The headline the panel shows when the ticket could not be read.
 *
 * A ticket that could not be read is not a ticket without criteria: the app
 * does not know, and it says so.
 */
export const REASON_PANEL_STATE_UNREADABLE =
  "Couldn't compile the brief — this ticket could not be read.";

/**
 * The headline the panel shows when this account may not read the ticket.
 *
 * The reads of this panel run as the person who is looking at it, so a ticket
 * this account may not read is a ticket the app does not know — and the panel
 * says **that**, rather than that the ticket could not be read at all.
 */
export const REASON_TICKET_NOT_READABLE =
  "Couldn't compile the brief — this account may not read this ticket.";

/** The acceptance criteria of the ticket could not be read. */
export const REASON_CRITERIA_UNREADABLE =
  "Couldn't read the acceptance criteria of this ticket.";

/** The comments of the ticket could not be read. */
export const REASON_COMMENTS_UNREADABLE = "Couldn't read the comments of this ticket.";

/**
 * Only a part of the comments of the ticket could be read.
 *
 * A thread that came back in part is a thread the app does not know all of:
 * the brief is compiled with the comments it has, and the panel says that it
 * does not have them all.
 */
export const REASON_COMMENTS_PARTIAL =
  'Only part of the comments of this ticket could be read.';

/**
 * This account may not read the comments of the ticket.
 *
 * The comments are read as the person who is looking, so a refusal is about
 * that account — and the panel says so, rather than that the comments could
 * not be read at all.
 */
export const REASON_COMMENTS_NOT_READABLE =
  "Couldn't read the comments of this ticket — this account may not read them.";

/** The links of the ticket could not be read, so the page is not known. */
export const REASON_LINKS_UNREADABLE =
  "Couldn't read the links of this ticket — the architecture page is not known.";

/**
 * This account may not read the links of the ticket.
 *
 * The links are read as the person who is looking, so a refusal is about that
 * account — and the page is not known because of it.
 */
export const REASON_LINKS_NOT_READABLE =
  "Couldn't read the links of this ticket — this account may not read them, and the architecture page is not known.";

/** The Confluence page the ticket links to could not be read. */
export const REASON_PAGE_UNREADABLE =
  "Couldn't read the Confluence page this ticket links to.";

/**
 * This account may not read the Confluence page the ticket links to.
 *
 * The page is read as the person who is looking, so a refusal is about that
 * account — and the panel says so, rather than that the page could not be
 * read at all.
 */
export const REASON_PAGE_NOT_READABLE =
  "Couldn't read the Confluence page this ticket links to — this account may not read it.";

/**
 * The page of the ticket could not be named.
 *
 * The links were read, but not all of them, or the site of the ticket could
 * not be named: the page the ticket links to is not known, and the panel
 * does not say that the ticket links to no page.
 */
export const REASON_PAGE_UNKNOWN =
  'The Confluence page this ticket links to could not be named.';

/** The button that takes the brief to the clipboard. */
export const BUTTON_COPY_BRIEF = 'Copy PR Criteria Brief';

/** The label of the text the panel shows above the brief. */
export const LABEL_BRIEF = 'The brief of this ticket';

/**
 * The sentence the panel shows while the brief is being copied.
 */
export const REASON_BRIEF_COPYING = 'Copying the brief…';

/** The clipboard took the brief. */
export const REASON_BRIEF_COPIED = 'Copied to the clipboard.';

/**
 * The clipboard was not reachable.
 *
 * The brief is on the screen either way, so the person can take it by hand.
 */
export const REASON_BRIEF_COPY_FAILED = "Couldn't reach the clipboard — copy the text above.";

/**
 * The sentence the panel shows when the answer did not come.
 *
 * The panel could not ask, or the answer was not one the panel knows how to
 * read. Either way the panel does not know, and it says so.
 */
export const REASON_BRIEF_PANEL_FAILED = "Couldn't read the brief — the app could not answer.";

/**
 * The sentence that says the panel does not know which ticket it is about.
 *
 * @returns the sentence
 */
export function briefWithoutIssueSentence(): string {
  return "Couldn't compile the brief — the panel did not name a ticket.";
}
