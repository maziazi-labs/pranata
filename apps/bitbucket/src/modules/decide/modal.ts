/**
 * The Decide modal: what it reads, and what its buttons do.
 *
 * The modal is the surface a Lead acts from. It shows three things — the
 * reading guide, the drift of the ticket, and the things the check found —
 * and it carries the **two clicks** of a Lead decision:
 *
 * - **Propose** reads and writes nothing outside the modal. The proposal is
 *   a pure function (`proposeSplitOrFixPlan`), so a draft is a thing the
 *   Lead can read and change without any consequence.
 * - **Save the draft** is another proposal: the Lead's changes go through
 *   the same pure function, so the digest of the plan is the digest of what
 *   the Lead is about to confirm.
 * - **Confirm** is the only thing that writes outside the modal, and it
 *   goes through `confirmLeadDecision`, which refuses a plan that changed
 *   between the proposal and the confirmation.
 *
 * The rules that decide **what the modal shows** are pure and live in
 * `src/core/decideModal.ts`; this module holds the reads and the writes.
 *
 * **What the modal reads on open:**
 *
 * - the state the Check pipeline wrote (`readPrState`);
 * - the diff of the pull request, hashed the same way the pipeline hashes
 *   it, so that the reading guide of the cache is the guide of this pull
 *   request;
 * - the ticket of the pull request, for the drift.
 *
 * The guide is read from the **cache**: the modal never asks the model
 * (R3 — a read of the surface is not a place to spend a credit). A guide
 * that was never written is `unknown`, and says so (R9).
 *
 * The drift is what the ticket says about itself since the pull request was
 * opened. The app has **no snapshot** of the criteria at the moment the
 * pull request was opened, so the half of the drift that needs that
 * snapshot reports `unknown` — it is never guessed.
 */

import { pickAcceptanceCriteriaField, readJiraComments, readJiraIssue } from '../../api/jira';
import { readPullRequest, readPullRequestDiff, readPullRequestDiffstat } from '../../api/bitbucket';
import type { RepositoryRef } from '../../api/bitbucket';
import { ACCEPTANCE_CRITERIA_FIELDS, sliceExternalContext } from '../../../../../src/core/contextSlice';
import { diffHash } from '../../../../../src/core/diffHash';
import { dropReasonForPath, filterCleanDiff } from '../../../../../src/core/filterCleanDiff';
import { issueKeyIn } from '../../../../../src/core/issueKey';
import { parsePrBrief } from '../../../../../src/core/pranataBrief';
import type { PrBrief } from '../../../../../src/core/pranataBrief';
import type { PrRef, PullRequestStatus } from '../../../../../src/core/types';
import { leadModalHeadline } from '../../../../../src/core/decideModal';
import type {
  LeadModalDrift,
  LeadModalDraft,
  LeadModalGuideRead,
  LeadModalView,
} from '../../../../../src/core/decideModal';
import {
  REASON_MODAL_DRIFT_UNREADABLE,
  REASON_MODAL_DRAFT_CHANGED,
  REASON_MODAL_NO_DIFF,
  REASON_MODAL_NO_DRAFT,
  REASON_MODAL_NO_FILES,
  REASON_MODAL_NO_GUIDE,
  REASON_MODAL_NO_STATE,
  REASON_MODAL_STATE_UNREADABLE,
} from '../../../../../src/core/decideModal';
import {
  readBriefAtOpen,
  readGuideCache,
  readPrState,
  writeLastDiffHash,
} from '../../../../../src/data/kvsStore';
import type { WriteScope } from '../../../../../src/data/kvsStore';
import { readBugHistory } from '../../../../../src/data/ownershipRepo';
import type { BugHistoryEntry } from '../../../../../src/core/riskRank';
import { confirmLeadDecision, proposeSplitOrFixPlan } from './leadActions';
import type { LeadProposal } from './leadActions';
import { cachedReadingGuideParser, runReadingGuide } from './readingGuide';
import type { ReadingGuide } from './readingGuide';
import { detectRequirementDrift, driftedCriteria } from './requirementDrift';
import type { TicketComment } from './requirementDrift';

/**
 * The pull request the modal is about.
 */
export interface LeadModalTarget {
  /** The pull request itself. */
  pr: PrRef;
  /** The repository it is in. */
  repository: RepositoryRef;
}

/**
 * What the modal knows about the pull request.
 *
 * These are the facts the view is built from. They are read once, and the
 * view is built from them, so that every stage of the modal shows the same
 * things about the same pull request.
 */
interface LeadModalFacts {
  /** Where the pull request stands, when the app knows. */
  status: PullRequestStatus | null;
  /** The things the check found. */
  failures: string[];
  /** The reading guide, or the reason there is none. */
  guide: LeadModalGuideRead;
  /** The drift of the ticket. */
  drift: LeadModalDrift;
  /** The commit the pull request is at. */
  commitSha: string | null;
  /** The ticket the pull request is about, when one was found. */
  issueKey: string | null;
  /** The sentence that says what the modal could not read. */
  unreadable: string | null;
  /** The brief the description of the pull request carries, when it carries one. */
  brief: PrBrief | null;
  /** The diff of the pull request, as the platform answered it. */
  diff: Awaited<ReturnType<typeof readPullRequestDiff>>;
}

/**
 * Reads what the modal shows.
 *
 * Nothing is written: the modal that opens reads, and only the confirmation
 * writes.
 *
 * @param target the pull request the modal is about
 * @returns what the modal shows
 */
export async function readLeadModal(target: LeadModalTarget): Promise<LeadModalView> {
  const facts = await readFacts(target);
  return viewOf(facts, { stage: 'reading' });
}

/**
 * Writes the reading guide of the pull request, and shows it.
 *
 * The guide is the one output of this app that costs a credit, so it is
 * written **only** when a person asks for it: the modal never asks the
 * model on its own, and the press of the button is what asks.
 *
 * The guide is written under the hash of the **filtered** diff — the same
 * hash the check writes under, so that the guide of the cache is the guide
 * of this pull request — and the hash is written down as the last diff of
 * the pull request, so that a caller that asks for the guide later knows
 * which diff it is the guide of.
 *
 * @param target the pull request the guide is about
 * @param scope the scope the writes happen under
 * @param now the moment the guide is written at
 * @returns what the modal shows
 */
export async function generateReadingGuide(
  target: LeadModalTarget,
  scope: WriteScope,
  now: number = Date.now(),
): Promise<LeadModalView> {
  const facts = await readFacts(target);
  const written = await writeGuideOf(target, facts, scope, now);

  const guide = written.guide;
  return viewOf(
    {
      ...facts,
      guide:
        guide === null
          ? facts.guide
          : {
              kind: 'known',
              entries: guide.entries.map((entry) => ({
                path: entry.path,
                lookFor: entry.lookFor,
                question: entry.question,
              })),
              summary: guide.summary,
            },
    },
    { stage: 'reading', sentence: written.reason },
  );
}

/**
 * Runs the reading guide of the pull request and keeps it.
 *
 * The run reads what the guide is built from: the diff of the pull request,
 * the files it changed with their churn, the history of the bugs in those
 * files, and the criteria of the brief — the contract the diff is read
 * against.
 *
 * @param target the pull request the guide is about
 * @param facts what the modal knows about the pull request
 * @param scope the scope the writes happen under
 * @param now the moment the guide is written at
 * @returns the guide, or the reason there is none
 */
async function writeGuideOf(
  target: LeadModalTarget,
  facts: LeadModalFacts,
  scope: WriteScope,
  now: number,
): Promise<{ guide: ReadingGuide | null; reason: string | null }> {
  const diff = facts.diff;
  if (!diff.ok) {
    return { guide: null, reason: REASON_MODAL_NO_DIFF };
  }
  const filtered = filterCleanDiff(diff.value);
  if (filtered.unsupported) {
    // The diff is in a format this app does not read: the changes are
    // unknown, and the sentence says so.
    return { guide: null, reason: REASON_MODAL_NO_DIFF };
  }
  if (filtered.diff.trim() === '') {
    return { guide: null, reason: REASON_MODAL_NO_GUIDE };
  }

  const hash = diffHash(filtered.diff);
  const diffstat = await readPullRequestDiffstat(target.repository, target.pr.prId);
  if (!diffstat.ok) {
    return { guide: null, reason: REASON_MODAL_NO_FILES };
  }

  // The files the guide may name are the files the **filtered** diff holds:
  // a lockfile or a generated file is not a file a reviewer may be told to
  // read, and the ranking is about the same files. The path rule is the one
  // the tool of the model applies too, so that one pull request has one
  // reading order.
  const dropped = new Set(filtered.dropped.map((file) => file.path));
  const changed = diffstat.value.files.filter(
    (file) => !dropped.has(file.path) && dropReasonForPath(file.path) === undefined,
  );

  const history = await readHistoryOf(changed.map((file) => file.path));
  const brief = facts.brief;

  const result = await runReadingGuide({
    diffHash: hash,
    files: filtered.fileBlocks,
    diffstat: changed,
    bugHistory: history,
    criteria: brief === null ? [] : brief.acceptanceCriteria,
    // The pages that hold the decisions behind the ticket are the ones the
    // brief names: this app may not read Confluence at all.
    documents: brief === null ? [] : brief.rules.map((rule) => rule.title),
    now,
    scope,
  });

  if (result.guide === null) {
    return { guide: null, reason: result.degradations[0]?.reason ?? REASON_MODAL_NO_GUIDE };
  }

  // The hash of the diff is written down: it is the key the guide is cached
  // under, and a caller that asks for the guide of this pull request later
  // needs to know which diff the guide is the guide of.
  await writeLastDiffHash(scope, target.pr.repoUuid, target.pr.prId, hash);

  return { guide: result.guide, reason: null };
}

/**
 * Reads the history of the bugs in the files of a pull request.
 *
 * The history is a database of this app: a database that could not be read
 * is a history that is not known, and the guide is then ranked by the churn
 * alone — it is never a history of nothing.
 *
 * @param paths the paths of the changed files
 * @returns the history of the bugs in them
 */
async function readHistoryOf(paths: readonly string[]): Promise<BugHistoryEntry[]> {
  try {
    return await readBugHistory(paths);
  } catch {
    return [];
  }
}

/**
 * Proposes a Lead decision and shows the draft.
 *
 * The proposal is **pure**: it reads nothing and writes nothing, so the
 * Lead may read the draft, change it and come back to it as often as they
 * like.
 *
 * @param input what the Lead wants to do, and about what
 * @returns what the modal shows, with the draft in it
 */
export async function proposeLeadAction(input: LeadProposalInput): Promise<LeadModalView> {
  const facts = await readFacts(input.target);
  const proposal = proposalOf(input, facts);
  return viewOf(facts, { stage: 'draft', draft: draftOf(proposal) });
}

/**
 * Carries a Lead decision out.
 *
 * The plan is built **again** on the server, from the fields the Lead sent,
 * and the digest of that plan is compared with the digest the Lead read:
 * a draft that changed under the Lead is refused, and nothing is carried
 * out.
 *
 * @param input what the Lead confirmed
 * @returns what the modal shows, with the outcome in it
 */
export async function confirmLeadAction(input: LeadConfirmInput): Promise<LeadModalView> {
  const facts = await readFacts(input.target);
  const proposal = proposalOf(input, facts);

  if (input.proposalId === null) {
    // There is no draft the Lead read, so there is nothing to confirm: the
    // two clicks of the decision have to be two clicks.
    return viewOf(facts, {
      stage: 'reading',
      sentence: REASON_MODAL_NO_DRAFT,
    });
  }

  if (input.proposalId !== proposal.id) {
    // The draft the Lead read is not the draft the server would carry out.
    // Nothing is written, and the Lead is told why.
    return viewOf(facts, {
      stage: 'reading',
      sentence: REASON_MODAL_DRAFT_CHANGED,
    });
  }

  const result = await confirmLeadDecision({
    proposal,
    confirmed: input.confirmed,
    repository: input.target.repository,
    scope: input.scope,
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  return viewOf(facts, {
    stage: result.outcome === 'unknown' ? 'reading' : 'done',
    sentence: sentenceOf(result.steps),
  });
}

/**
 * What a proposal needs to know.
 */
export interface LeadProposalInput {
  /** The pull request the decision is about. */
  target: LeadModalTarget;
  /** Which of the two decisions the Lead wants. */
  intent: 'split' | 'fix';
  /**
   * The lines the Lead wrote in the draft.
   *
   * `null` means that the Lead did not touch the draft: the lines of the
   * draft are then the ones the app knows — the drift of the ticket for a
   * split, the findings of the check for a send back.
   */
  lines: readonly string[] | null;
  /** The owner the Lead named in the draft. */
  owner: string | null;
}

/**
 * What a confirmation needs to know.
 */
export interface LeadConfirmInput extends LeadProposalInput {
  /** The digest of the draft the Lead read. */
  proposalId: string | null;
  /** Whether the Lead confirmed. */
  confirmed: boolean;
  /** The scope the write happens under. */
  scope: WriteScope;
  /** The moment the decision is carried out at. */
  now?: number;
}

/**
 * Reads the facts the view is built from.
 *
 * The reads that do not depend on each other run together; the ticket is
 * read after the pull request, because the pull request names the ticket.
 *
 * @param target the pull request the modal is about
 * @returns the facts
 */
async function readFacts(target: LeadModalTarget): Promise<LeadModalFacts> {
  const [pull, state, diff] = await Promise.all([
    readPullRequest(target.repository, target.pr.prId),
    readPrState(target.pr.repoUuid, target.pr.prId),
    readPullRequestDiff(target.repository, target.pr.prId),
  ]);

  const facts: LeadModalFacts = {
    status: null,
    failures: [],
    guide: { kind: 'unknown', reason: REASON_MODAL_NO_GUIDE },
    drift: { notices: [], reason: null, criteria: [], read: false },
    commitSha: null,
    issueKey: null,
    unreadable: null,
    brief: null,
    diff,
  };

  if (state.kind === 'found') {
    facts.status = state.state.status;
    facts.failures = state.state.failures;
    facts.commitSha = state.state.commitSha;
  } else if (state.kind === 'missing') {
    facts.unreadable = REASON_MODAL_NO_STATE;
  } else {
    facts.unreadable = REASON_MODAL_STATE_UNREADABLE;
  }

  if (pull.ok) {
    facts.commitSha = facts.commitSha ?? pull.value.headCommit;
    facts.issueKey = issueKeyIn(
      pull.value.title,
      pull.value.sourceBranch,
      pull.value.description,
    );
    // The brief in the description is the contract the site app compiled and
    // a person pasted: it is the criteria the diff is read against, and it
    // is the only place this app may read the requirements from — it may not
    // read the ticket at all.
    facts.brief = parsePrBrief(pull.value.description);
  }

  facts.guide = await readGuideOf(diff);

  facts.drift = await readDriftOf(target, pull.ok ? pull.value : null, facts);

  return facts;
}

/**
 * Reads the reading guide of the pull request from the cache.
 *
 * The key is the hash of the **filtered** diff, hashed the way the Check
 * pipeline hashes it: the guide of the cache is the guide of this pull
 * request, or it is no guide at all.
 *
 * @param diff the diff of the pull request, as the platform answered it
 * @returns the guide, or the reason there is none
 */
async function readGuideOf(
  diff: Awaited<ReturnType<typeof readPullRequestDiff>>,
): Promise<LeadModalGuideRead> {
  if (!diff.ok) {
    return { kind: 'unknown', reason: REASON_MODAL_NO_GUIDE };
  }
  const hash = diffHash(filterCleanDiff(diff.value).diff);
  const cached = await readGuideCache(hash, cachedReadingGuideParser);
  if (cached.kind !== 'hit') {
    return { kind: 'unknown', reason: REASON_MODAL_NO_GUIDE };
  }
  return {
    kind: 'known',
    entries: cached.value.guide.entries.map((entry) => ({
      path: entry.path,
      lookFor: entry.lookFor,
      question: entry.question,
    })),
    summary: cached.value.guide.summary,
  };
}

/**
 * Reads the drift of the ticket of the pull request.
 *
 * The **brief** in the description is the path this app has: the criteria of
 * the ticket are in the brief, and the snapshot of the check tells what they
 * read when the pull request was opened — so a brief that was refreshed
 * after the open is a drift the panel can show.
 *
 * Without a brief the app falls back to the ticket itself — and this app may
 * not read Jira at all, so that path says that it could not tell.
 *
 * A pull request about no ticket has no drift, and that is not a failure:
 * there is nothing to have drifted.
 *
 * @param target the pull request the modal is about
 * @param pull the pull request, when it could be read
 * @param facts the facts read so far
 * @returns the drift, and what could not be told about it
 */
async function readDriftOf(
  target: LeadModalTarget,
  pull: { createdOn: string | null; title: string } | null,
  facts: LeadModalFacts,
): Promise<LeadModalDrift> {
  if (facts.brief !== null) {
    return await readDriftOfBrief(target, pull, facts, facts.brief);
  }

  const issueKey = facts.issueKey;
  if (pull === null || issueKey === null) {
    return { notices: [], reason: null, criteria: [], read: false };
  }

  const [issue, comments] = await Promise.all([
    readJiraIssue(issueKey, ACCEPTANCE_CRITERIA_FIELDS),
    readJiraComments(issueKey),
  ]);

  if (!issue.ok) {
    return {
      notices: [],
      reason: REASON_MODAL_DRIFT_UNREADABLE,
      criteria: [],
      read: false,
    };
  }

  const field = pickAcceptanceCriteriaField(issue.value.issue, ACCEPTANCE_CRITERIA_FIELDS);
  const criteria =
    field === null
      ? []
      : sliceExternalContext(
          { jiraIssue: issue.value.issue },
          { acceptanceCriteriaField: field },
        ).acceptanceCriteria;

  const ticketComments: TicketComment[] = comments.ok
    ? comments.value.comments.map((comment) => ({
        author: comment.author?.displayName ?? comment.authorAccountId ?? '',
        body: comment.body ?? '',
        createdAt: comment.created ?? null,
      }))
    : [];

  const result = detectRequirementDrift({
    issueKey,
    prCreatedAt: pull.createdOn,
    criteria:
      field === null
        ? null
        : {
            current: criteria,
            // The app has no snapshot of the criteria at the moment the
            // pull request was opened, and it does not guess one: the half
            // of the drift that needs it says that it is unknown.
            atOpen: null,
            changedAt: changedAtOf(issue.value.issue),
          },
    comments: ticketComments,
  });

  return {
    notices: result.notices.map((notice) => ({
      kind: notice.kind,
      summary: notice.summary,
    })),
    reason: result.degraded[0]?.reason ?? null,
    criteria: [],
    read: result.degraded.length === 0,
  };
}

/**
 * Reads the drift the brief of the description shows.
 *
 * The drift of the brief is measured against the **snapshot** the check took
 * when the pull request was opened: the criteria as they read then, and the
 * digest that tells one brief from another. A brief that was refreshed after
 * the open carries a different digest — and the criteria it holds now that
 * the snapshot does not hold are the criteria that drifted.
 *
 * The detector is the one that decides: the criteria the split is built of
 * are the ones it found to have drifted, and the view says no more and no
 * less than it concluded.
 *
 * @param target the pull request the modal is about
 * @param pull the pull request, when it could be read
 * @param facts the facts read so far
 * @param brief the brief the description carries
 * @returns the drift, and what could not be told about it
 */
async function readDriftOfBrief(
  target: LeadModalTarget,
  pull: { createdOn: string | null; title: string } | null,
  facts: LeadModalFacts,
  brief: PrBrief,
): Promise<LeadModalDrift> {
  const snapshot = await readBriefAtOpen(target.pr.repoUuid, target.pr.prId);
  const atOpen = snapshot.kind === 'found' ? snapshot.brief.criteria : null;
  const issueKey = brief.issueKey ?? facts.issueKey ?? 'the ticket';

  const result = detectRequirementDrift({
    issueKey,
    prCreatedAt: pull?.createdOn ?? null,
    criteria: {
      current: brief.acceptanceCriteria,
      atOpen,
      // The moment the brief was compiled is the moment its criteria were
      // written: it is the ground the criteria drift is placed against. A
      // brief that carries no moment of its compilation has no such ground,
      // and the moment of the snapshot is the moment of **another** brief —
      // so the drift is unknown, and the modal says that it could not tell.
      changedAt: brief.compiledAt,
    },
    comments: [],
  });

  // The criteria the split is built of are the ones the **detector** found
  // to have drifted: the detector is what decides that the criteria changed
  // after the pull request was opened, and a list that was worked out from
  // the texts alone would fill the split with a drift the modal says
  // nothing about.
  const drifted =
    atOpen !== null && result.notices.some((notice) => notice.kind === 'criteria-changed')
      ? driftedCriteria(brief.acceptanceCriteria, atOpen)
      : [];

  return {
    notices: result.notices.map((notice) => ({
      kind: notice.kind,
      summary: notice.summary,
    })),
    reason: result.degraded[0]?.reason ?? null,
    criteria: drifted,
    read: result.degraded.length === 0,
  };
}

/**
 * The moment the ticket was last changed, as the site said it.
 *
 * @param issue the ticket, as the platform answered it
 * @returns the moment, or `null` when the site did not say it
 */
function changedAtOf(issue: unknown): string | null {
  if (typeof issue !== 'object' || issue === null) return null;
  const fields = (issue as { fields?: unknown }).fields;
  if (typeof fields !== 'object' || fields === null) return null;
  const value = (fields as Record<string, unknown>).updated;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Builds the proposal of a Lead decision.
 *
 * The plan is built from the fields the Lead sent and from what the app
 * knows: the ticket, the things the check found, and the commit.
 *
 * The lines of the plan are the **lines of the draft**, and where they come
 * from is decided here and not in the page: a Lead that did not touch the
 * draft gets the lines the app knows — the drift of the ticket for a split,
 * the findings of the check for a send back — and a Lead that did touch
 * them gets exactly what they wrote.
 *
 * @param input what the Lead wants to do
 * @param facts what the app knows
 * @returns the proposal
 */
function proposalOf(input: LeadProposalInput, facts: LeadModalFacts): LeadProposal {
  const lines = input.lines;
  const split = input.intent === 'split';
  return proposeSplitOrFixPlan({
    pr: input.target.pr,
    commitSha: facts.commitSha ?? '',
    intent: input.intent,
    issueKey: facts.issueKey,
    uncoveredCriteria: split ? (lines ?? driftLinesOf(facts)) : [],
    // The drift is not handed to the plan a second time: the modal has
    // already put its sentences into the lines of the draft, and a line
    // that is in the plan twice would be posted twice.
    drift: [],
    failures: split ? facts.failures : (lines ?? facts.failures),
    suggestedOwner: input.owner,
  });
}

/**
 * The lines of a split the app knows: the drift of the ticket.
 *
 * The **criteria that drifted** come first: they are the acceptance
 * criteria the follow-up has to carry, and a sentence about them is not a
 * criterion. The sentences of the notices come after them, for the drift
 * that is not of criteria.
 *
 * @param facts what the app knows
 * @returns the lines, one per line of the draft
 */
function driftLinesOf(facts: LeadModalFacts): string[] {
  if (facts.drift.criteria.length > 0) return facts.drift.criteria;
  return facts.drift.notices.map((notice) => notice.summary);
}

/**
 * The draft of a proposal, as the modal shows it.
 *
 * @param proposal the proposal
 * @returns the draft
 */
function draftOf(proposal: LeadProposal): LeadModalDraft {
  const plan = proposal.plan;
  return {
    intent: plan.intent,
    title: plan.split?.title ?? null,
    lines: plan.split?.acceptanceCriteria ?? plan.fix?.findings ?? [],
    suggestedOwner: plan.split?.suggestedOwner ?? null,
    comment: plan.comment,
    proposalId: proposal.id,
  };
}

/**
 * Builds the view the page renders.
 *
 * @param facts what the app knows
 * @param extras the stage of the modal, and what it says
 * @returns the view
 */
function viewOf(
  facts: LeadModalFacts,
  extras: { stage: LeadModalView['stage']; draft?: LeadModalDraft; sentence?: string | null },
): LeadModalView {
  return {
    stage: extras.stage,
    status: facts.status,
    headline: leadModalHeadline(extras.stage),
    guide: facts.guide,
    drift: facts.drift,
    failures: facts.failures,
    draft: extras.draft ?? null,
    sentence: extras.sentence ?? facts.unreadable,
  };
}

/**
 * The sentence of the outcome of a decision.
 *
 * A decision that was carried out says nothing; a decision that was not
 * says why, in the words of the module that refused it.
 *
 * @param steps the steps that were tried
 * @returns the sentence, or `null` when every step landed
 */
function sentenceOf(steps: readonly { ok: boolean; reason: string | null }[]): string | null {
  for (const step of steps) {
    if (!step.ok && step.reason !== null) return step.reason;
  }
  return null;
}
