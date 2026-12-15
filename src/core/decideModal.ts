/**
 * The rules of the Decide modal.
 *
 * The modal is where a Lead acts on a pull request. It shows what the check
 * found, the reading guide and the drift of the ticket — and it carries the
 * **two clicks** of a Lead decision (R7):
 *
 * - **Propose.** The Lead says which of the two decisions they mean, and the
 *   app writes a **draft**. Nothing is written to Bitbucket or to the store
 *   by a proposal: the proposal is a pure function of what the Lead asked
 *   for (see `src/modules/decide/leadActions.ts`).
 * - **Review the draft.** The Lead reads the draft, and may change the lines
 *   of it and the owner. A change is a **new proposal**, so the digest of
 *   the plan is the digest of what the Lead will confirm.
 * - **Confirm.** Only now is the decision carried out. A draft that was
 *   changed between the proposal and the confirmation is refused by the
 *   module that carries it out.
 *
 * The rules here are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota — and the page of the modal holds
 * no rule of its own: it renders what this module says, it asks the server
 * for the definition the action names, and it decides nothing.
 *
 * The sentences live here, next to the rules that produce them, because the
 * Decide module holds the words of its own surface.
 */

import type { PullRequestStatus } from './types';

/**
 * The field of a payload that names the action that was pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 */
export const LEAD_ACTION_FIELD = 'leadAction';

/**
 * The name of the action that proposes an *approve and split* decision.
 */
export const LEAD_ACTION_PROPOSE_SPLIT = 'propose-split';

/** The name of the action that proposes a *send back* decision. */
export const LEAD_ACTION_PROPOSE_FIX = 'propose-fix';

/** The name of the action that saves the draft the Lead changed. */
export const LEAD_ACTION_SAVE_DRAFT = 'save-draft';

/** The name of the action that carries the decision out. */
export const LEAD_ACTION_CONFIRM = 'confirm';

/**
 * The name of the action that closes the modal without deciding anything.
 *
 * A cancel is a **press** like any other: it is a person saying "no", and
 * the app writes nothing for it.
 */
export const LEAD_ACTION_CANCEL = 'cancel';

/**
 * The name of the action that writes the reading guide of the pull request.
 *
 * The guide is the one output of this app that costs a credit, so it is
 * never written on its own: a person presses the button, and the press is
 * what asks the model.
 */
export const LEAD_ACTION_GENERATE_GUIDE = 'generate-guide';

/**
 * The actions the modal's own buttons press.
 *
 * It is the **closed set** of them: a request that names another action is
 * not a press of the modal's button. The store that takes the scope of a
 * press and the resolver that refuses the request read the same set, so the
 * two cannot drift apart.
 */
export const LEAD_MODAL_ACTIONS: readonly string[] = [
  LEAD_ACTION_PROPOSE_SPLIT,
  LEAD_ACTION_PROPOSE_FIX,
  LEAD_ACTION_SAVE_DRAFT,
  LEAD_ACTION_CONFIRM,
  LEAD_ACTION_CANCEL,
  LEAD_ACTION_GENERATE_GUIDE,
];

/**
 * The actions that **write** something outside the modal.
 *
 * A proposal writes nothing at all, a cancel writes nothing, and the save of
 * a draft writes nothing outside the modal either — the draft is held by the
 * page. The confirmation writes the decision, and the writing of the reading
 * guide writes the cache the guide is kept in: both are writes, and both
 * need a scope of their own.
 */
export const LEAD_MODAL_WRITE_ACTIONS: readonly string[] = [
  LEAD_ACTION_CONFIRM,
  LEAD_ACTION_GENERATE_GUIDE,
];

/**
 * The definitions of the server that the actions of the modal ask.
 *
 * The page asks the server **by the name of the definition**, and the name
 * is here so that the page does not have to know it: the page asks for the
 * definition of the action it presses, and the server answers with the one
 * shape of view.
 */
export const LEAD_MODAL_DEFINITIONS: Record<string, string> = {
  [LEAD_ACTION_PROPOSE_SPLIT]: 'proposeLeadAction',
  [LEAD_ACTION_PROPOSE_FIX]: 'proposeLeadAction',
  [LEAD_ACTION_SAVE_DRAFT]: 'saveLeadDraft',
  [LEAD_ACTION_CANCEL]: 'cancelLeadModal',
  [LEAD_ACTION_CONFIRM]: 'confirmLeadAction',
  [LEAD_ACTION_GENERATE_GUIDE]: 'generateReadingGuide',
};

/**
 * Whether an action is one of the modal's own buttons.
 *
 * @param action the name of the action
 * @returns whether the modal has a button that presses it
 */
export function isLeadModalAction(action: string): boolean {
  return LEAD_MODAL_ACTIONS.includes(action);
}

/**
 * The definition of the server that an action asks for.
 *
 * @param action the name of the action
 * @returns the name of the definition, or `null` when the action is not one of the modal's
 */
export function leadModalDefinitionOf(action: string): string | null {
  const definition = LEAD_MODAL_DEFINITIONS[action];
  return definition === undefined ? null : definition;
}

/**
 * Where the modal is in its own flow.
 *
 * The set is closed: a stage is one of these three.
 */
export const LEAD_MODAL_STAGES = ['reading', 'draft', 'done'] as const;

/** Where the modal is in its own flow. */
export type LeadModalStage = (typeof LEAD_MODAL_STAGES)[number];

/**
 * Whether a value is one of the modal's own stages.
 *
 * @param value the value to look at
 * @returns whether it is a stage the modal knows
 */
export function isLeadModalStage(value: unknown): value is LeadModalStage {
  return typeof value === 'string' && (LEAD_MODAL_STAGES as readonly string[]).includes(value);
}

/**
 * What the page of the modal sends to the server.
 *
 * Every field is optional and every field is checked: the page is not
 * trusted, and a request that names no pull request is refused rather than
 * guessed at.
 */
export type LeadModalPayload = {
  /** The UUID of the repository, with or without the braces it may carry. */
  repositoryUuid?: string | undefined;
  /** The number of the pull request. */
  prId?: number | undefined;
  /**
   * The name of the action that was pressed.
   *
   * It is there only when a person pressed a button, and it is what tells
   * the write path that a person asked.
   */
  [LEAD_ACTION_FIELD]?: string | undefined;
  /**
   * The lines the Lead changed in the draft.
   *
   * They are the **fields** of the draft, not the draft: the text that will
   * be posted is written by the server, so that what the Lead confirms is
   * what the server says. An **absent** list means that the Lead did not
   * touch the draft, and an **empty** list means that the Lead emptied it.
   */
  lines?: string[] | undefined;
  /** The owner the Lead named in the draft. */
  owner?: string | undefined;
  /** Which of the two decisions the draft is about. */
  intent?: 'split' | 'fix' | undefined;
  /** The digest of the plan the Lead read before confirming. */
  proposalId?: string | undefined;
};

/**
 * Reads which decision the Lead is about out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the decision, or `null` when the payload names none
 */
export function readLeadIntent(payload: unknown): 'split' | 'fix' | null {
  const root = isRecord(payload) ? payload : {};
  const value = root.intent;
  if (value === 'split' || value === 'fix') return value;
  return null;
}

/**
 * Reads the digest of the plan the Lead read out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the digest, or `null` when the payload carries none
 */
export function readLeadProposalId(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root.proposalId;
  if (typeof value !== 'string' || value.length === 0) return null;
  return value;
}

/**
 * Reads the name of the action that was pressed out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the name of the action, or `null` when the payload names none
 */
export function readLeadAction(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root[LEAD_ACTION_FIELD];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Reads the lines the Lead changed out of the payload.
 *
 * A list is read only when every entry is a text: a list with something
 * else in it is a list the page did not write, and it is refused rather
 * than half-read. An **absent** list is not the same as an empty one — the
 * first means that the Lead did not touch the draft and the second means
 * that the Lead emptied it — so the absent one reads as `null`.
 *
 * @param payload the payload the page sent
 * @returns the lines, or `null` when the payload carries none
 */
export function readLeadLines(payload: unknown): string[] | null {
  const root = isRecord(payload) ? payload : {};
  const value = root.lines;
  if (!Array.isArray(value)) return null;
  const lines: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return null;
    lines.push(entry);
  }
  return lines;
}

/**
 * Reads the owner the Lead named out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the owner, or `null` when the payload names none
 */
export function readLeadOwner(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root.owner;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * One file of the reading order, as the modal shows it.
 */
export interface LeadModalGuideEntry {
  /** The changed file to read. */
  path: string;
  /** What to look at in it. */
  lookFor: string;
  /** The question to hold while reading it. */
  question: string;
}

/**
 * The reading guide, or the reason there is none.
 *
 * A guide that could not be read is `unknown` and never a partial one (R9).
 */
export type LeadModalGuideRead =
  | {
      kind: 'known';
      /** The files, in the order they are to be read. */
      entries: LeadModalGuideEntry[];
      /** One sentence on what to read first, and why. */
      summary: string;
    }
  | { kind: 'unknown'; reason: string };

/**
 * One notice of drift, as the modal shows it.
 */
export interface LeadModalDriftNotice {
  /** What kind of drift it is. */
  kind: string;
  /** What the drift is, in one sentence. */
  summary: string;
}

/**
 * The drift of the ticket, and what could not be told about it.
 *
 * The notices and the reason live side by side: a ticket that changed after
 * the pull request was opened may carry a notice **and** a reason, and
 * neither replaces the other.
 *
 * The **criteria** are the acceptance criteria that drifted — the ones the
 * ticket holds now and did not hold when the pull request was opened. They
 * are what a split is built of, so they are carried here and not only in the
 * sentence of a notice.
 */
export interface LeadModalDrift {
  /** What the drift is, one notice per change. */
  notices: LeadModalDriftNotice[];
  /** What could not be told, when something could not be told. */
  reason: string | null;
  /**
   * The acceptance criteria that drifted, when the drift is of criteria.
   *
   * The list is empty when the drift is of another kind, and when there is
   * no drift at all.
   */
  criteria: string[];
  /**
   * Whether the app could tell the drift.
   *
   * `false` when the drift could not be read at all: the panel then says
   * that it could not tell, and says nothing about there being no drift.
   */
  read: boolean;
}

/**
 * The draft the Lead reads before confirming.
 *
 * The comment is part of the draft: what the Lead reads on the second click
 * is exactly what will be posted.
 *
 * The **lines** are the editable part of the draft, and they are one list
 * for both of the decisions: the acceptance criteria of the proposed
 * follow-up when the Lead approves and splits, and the findings of the fix
 * plan when the Lead sends the pull request back.
 */
export interface LeadModalDraft {
  /** Which decision the draft is about. */
  intent: 'split' | 'fix';
  /**
   * The title of the proposed follow-up.
   *
   * It is `null` when the decision is a send back: there is no follow-up to
   * name then.
   */
  title: string | null;
  /** The lines of the draft, one per entry. */
  lines: string[];
  /** Who should take the follow-up, when a hint is known. */
  suggestedOwner: string | null;
  /** The comment that will be posted, verbatim. */
  comment: string;
  /** The digest of the plan — the proof that the plan was not changed. */
  proposalId: string;
}

/**
 * What the modal shows.
 *
 * It is the **one shape** the page renders and the one shape the server
 * answers with: the page holds no rule of its own.
 */
export interface LeadModalView {
  /** Where the modal is in its flow. */
  stage: LeadModalStage;
  /** Where the pull request stands, when the app knows. */
  status: PullRequestStatus | null;
  /** The sentence the modal opens with. */
  headline: string;
  /** The reading guide, or the reason there is none. */
  guide: LeadModalGuideRead;
  /** The drift of the ticket, and what could not be told. */
  drift: LeadModalDrift;
  /** The things the check found. */
  failures: string[];
  /** The draft, when there is one. */
  draft: LeadModalDraft | null;
  /** What the last press did, when a press happened. */
  sentence: string | null;
}

/**
 * The buttons of the modal, per stage.
 *
 * The set is closed: the page renders the buttons of the stage it is in,
 * and a button that is not in the set is not a button of the modal.
 */
export const LEAD_MODAL_BUTTONS: Record<LeadModalStage, readonly string[]> = {
  reading: [LEAD_ACTION_PROPOSE_SPLIT, LEAD_ACTION_PROPOSE_FIX],
  draft: [LEAD_ACTION_SAVE_DRAFT, LEAD_ACTION_CONFIRM, LEAD_ACTION_CANCEL],
  done: [],
};

/**
 * The labels of the buttons of the modal.
 *
 * The two decisions are named as the naming document names them: **Approve
 * & split the rest** and **Send back with fix plan**. The other three
 * buttons are the ones of the draft the Lead is holding.
 */
export const LEAD_BUTTON_PROPOSE_SPLIT = 'Approve & split the rest';
export const LEAD_BUTTON_PROPOSE_FIX = 'Send back with fix plan';
export const LEAD_BUTTON_SAVE_DRAFT = 'Save the draft';
export const LEAD_BUTTON_CONFIRM = 'Confirm';
export const LEAD_BUTTON_CANCEL = 'Cancel';
export const LEAD_BUTTON_GENERATE_GUIDE = 'Generate reading guide';

/**
 * The label of a button of the modal.
 *
 * @param action the name of the action the button presses
 * @returns the label, or `null` when the action is not one of the modal's
 */
export function leadModalButtonLabel(action: string): string | null {
  switch (action) {
    case LEAD_ACTION_PROPOSE_SPLIT:
      return LEAD_BUTTON_PROPOSE_SPLIT;
    case LEAD_ACTION_PROPOSE_FIX:
      return LEAD_BUTTON_PROPOSE_FIX;
    case LEAD_ACTION_SAVE_DRAFT:
      return LEAD_BUTTON_SAVE_DRAFT;
    case LEAD_ACTION_CONFIRM:
      return LEAD_BUTTON_CONFIRM;
    case LEAD_ACTION_CANCEL:
      return LEAD_BUTTON_CANCEL;
    case LEAD_ACTION_GENERATE_GUIDE:
      return LEAD_BUTTON_GENERATE_GUIDE;
    default:
      return null;
  }
}

/**
 * The action that writes the reading guide, when the modal has one to write.
 *
 * The guide is written **only** when there is none: a modal that shows a
 * guide has nothing to write, and a button that would write it again is a
 * button that costs a credit for the same answer.
 *
 * @param view the view the modal shows
 * @returns the name of the action, or `null` when there is nothing to write
 */
export function leadModalGuideAction(view: LeadModalView): string | null {
  return view.guide.kind === 'unknown' ? LEAD_ACTION_GENERATE_GUIDE : null;
}

/**
 * The buttons of a stage.
 *
 * @param stage the stage the modal is in
 * @returns the names of the buttons the modal shows
 */
export function leadModalButtons(stage: LeadModalStage): readonly string[] {
  return LEAD_MODAL_BUTTONS[stage];
}

/**
 * The lines of a draft, as the page's one field holds them.
 *
 * @param lines the lines of the draft
 * @returns the text of the field, one line per entry
 */
export function leadModalLinesToText(lines: readonly string[]): string {
  return lines.join('\n');
}

/**
 * The lines of a draft, as the page's one field says them.
 *
 * A line that is only spaces is not a line: the draft that the Lead reads
 * has no empty line in it, and one that is only spaces would be a line the
 * Lead cannot read.
 *
 * @param text the text of the field
 * @returns the lines of the draft
 */
export function leadModalTextToLines(text: string): string[] {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length > 0) lines.push(trimmed);
  }
  return lines;
}

/**
 * The sentences the modal says.
 */
export const REASON_MODAL_NO_TARGET =
  "Couldn't open the modal — the app could not tell which pull request it is about.";
export const REASON_MODAL_NO_GUIDE =
  'No reading guide yet — the app has not written one for this pull request.';
export const REASON_MODAL_NO_DIFF =
  "Couldn't build the reading guide — the changes of the pull request could not be read.";
export const REASON_MODAL_NO_FILES =
  "Couldn't build the reading guide — the changed files of the pull request could not be read.";
export const REASON_MODAL_NO_STATE =
  'No check yet — Pranata has not checked this pull request.';
export const REASON_MODAL_STATE_UNREADABLE =
  "Couldn't open the modal — the app could not read what it remembers about this pull request.";
/**
 * The person may not read this pull request.
 *
 * The modal answers about a pull request, and it answers it to a person. The
 * app holds the site's own read permission, so a read made as the app would
 * say yes to everybody — the modal asks the platform as the **person**
 * instead, and a pull request that person may not see is one sentence.
 *
 * The sentence says nothing about the pull request: a pull request that is
 * not there and a pull request the person may not see are the same answer.
 */
export const REASON_MODAL_REFUSED =
  "Couldn't open the modal — this pull request is not available to you.";
/**
 * The app could not check whether the person may read this pull request.
 *
 * The platform did not answer, so nothing is known about this person's
 * permission. It is not a refusal: the modal says that the check did not
 * happen rather than pretending the person was turned away.
 */
export const REASON_MODAL_UNVERIFIED =
  "Couldn't open the modal — the app could not check your access to this pull request.";
export const REASON_MODAL_DRIFT_UNREADABLE =
  "Couldn't tell the drift — the ticket could not be read.";
export const REASON_MODAL_NO_DRIFT = 'No requirement drift detected.';
export const REASON_MODAL_NO_ACCESS =
  "Couldn't do that — this pull request may not be read by you.";
export const REASON_MODAL_DRAFT_CHANGED =
  'Nothing was done — the draft changed before it was confirmed.';
export const REASON_MODAL_NO_DRAFT =
  'Nothing was done — there is no draft to confirm.';
export const REASON_MODAL_NOT_CONFIRMED =
  'Nothing was done — the Lead has not confirmed the decision yet.';
export const REASON_MODAL_PRESS_FAILED =
  "Couldn't reach the app — nothing was changed.";
export const REASON_MODAL_HEADLINE_READING = 'What would you like to do with this pull request?';
export const REASON_MODAL_HEADLINE_DRAFT =
  'Here is the draft. Read it, change it, or confirm it.';
export const REASON_MODAL_HEADLINE_DONE = 'The decision was carried out.';

/**
 * The headline of the modal, per stage.
 *
 * @param stage the stage the modal is in
 * @returns the sentence the modal opens with
 */
export function leadModalHeadline(stage: LeadModalStage): string {
  if (stage === 'draft') return REASON_MODAL_HEADLINE_DRAFT;
  if (stage === 'done') return REASON_MODAL_HEADLINE_DONE;
  return REASON_MODAL_HEADLINE_READING;
}

/**
 * Whether a value is a record.
 *
 * @param value the value to check
 * @returns whether the value is an object that may be read field by field
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
