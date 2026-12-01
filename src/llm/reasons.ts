/**
 * The sentences the reasoning layer says.
 *
 * Every reason a person reads is written down here, once, and every one of
 * them is registered in the naming document (`docs/08-NAMING.md`, section 3).
 * Nothing in this folder invents a sentence at the call site: the rule is
 * that a string is either in this file or it is not in the product.
 *
 * The shape of a degradation sentence is the one the naming document fixes:
 * "Couldn't check this one — <what was missing>." It never says "an error
 * occurred", and it never blames the person whose pull request it is about.
 */

/** The AI is not available on this site. */
export const REASON_AI_NOT_ENABLED =
  "Couldn't check this one — Rovo isn't enabled on this site.";

/** The model could not be reached at all. */
export const REASON_MODEL_UNREACHABLE =
  "Couldn't check this one — the model could not be reached.";

/** The model ran out of credits. */
export const REASON_OUT_OF_CREDITS =
  "Couldn't check this one — the model ran out of credits.";

/** The model was answering other work and refused this one for now. */
export const REASON_MODEL_BUSY =
  "Couldn't check this one — the model is busy right now.";

/** This site offers no model of the class the job needs. */
export const REASON_NO_MODEL =
  "Couldn't check this one — no model was available on this site.";

/** The context did not fit into the budget of one call. */
export const REASON_OUT_OF_BUDGET =
  "Couldn't check this one — the context did not fit the model budget, so nothing was sent.";

/** The cache of answers could not be read. */
export const REASON_CACHE_UNREADABLE =
  "Couldn't check this one — the answer cache could not be read, so nothing was sent to the model.";

/** The answer arrived in a shape this version cannot read. */
export const REASON_UNREADABLE_SHAPE =
  "Couldn't check this one — the model did not answer in the shape that can be read.";

/** The answer was cut off before it was complete. */
export const REASON_CUT_OFF =
  "Couldn't check this one — the answer was cut off before it was complete.";

/** There are no changed files to check, so nothing was sent. */
export const REASON_NO_CHANGED_FILES =
  "Couldn't check this one — this pull request has no changed files to check, so nothing was sent.";

/**
 * The reason a criterion that was called covered could not be confirmed.
 *
 * This one is not a degradation: it is the reason on a finding, in the panel.
 * It says what was observed (the files the model pointed at are not in this
 * diff) and what that means (the criterion is not confirmed).
 */
export const REASON_COVERAGE_UNCONFIRMED =
  'Nothing in this diff confirms it — the files the model pointed at were not changed by this pull request.';

/**
 * The reason a criterion that was called covered cannot be confirmed, when
 * the model pointed at no file at all.
 */
export const REASON_COVERAGE_WITHOUT_FILES =
  'Nothing in this diff confirms it — the model did not point at any file in this pull request.';

/**
 * The reason a criterion of the ticket is not in the answer at all.
 *
 * The model did not say anything about this criterion, and a criterion that
 * is counted nowhere is a criterion nobody reads about.
 */
export const REASON_CRITERION_NOT_ANSWERED =
  'Nothing in this diff answers it — the model did not say whether this pull request covers it.';

/**
 * The reason a mixed-intent answer could not be told apart.
 *
 * The model said the diff mixes two intents and pointed at files that this
 * pull request never touched, so there is nothing a reader can act on.
 */
export const REASON_MIXED_INTENT_UNTOLD =
  "Couldn't tell — the files that would show a second intent were not changed by this pull request.";

/**
 * The reason a mixed-intent answer could not be told apart, when the model
 * pointed at no file at all.
 */
export const REASON_MIXED_INTENT_WITHOUT_FILES =
  "Couldn't tell — the model did not point at any file that would show a second intent.";
