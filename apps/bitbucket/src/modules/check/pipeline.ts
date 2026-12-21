/**
 * The Check pipeline.
 *
 * This is the orchestrator of the module: it reads what the check needs, runs
 * the deterministic checks and the heuristics, and writes down what it found.
 * Every rule that decides something lives in `src/core/`; this file fetches,
 * calls and writes, and nothing else.
 *
 * The order of the pipeline is the one the use cases fix:
 *
 * 1. **The deterministic pass.** The changes, the commits and the tree are
 *    read, the diff is filtered, and the checks that need no model run. They
 *    run whatever else happens: a model that is busy, a ticket that could not
 *    be read and a site without a decision page do not stop them.
 * 2. **The context and the model.** The ticket is read, the decisions behind
 *    it are read, the context is sliced and digested, and the model is asked
 *    only when the cache has no answer and the burst of pushes does not hold
 *    the run back.
 * 3. **The gate.** The verdict is read, and the state is written when — and
 *    only when — the verdict says something.
 *
 * What is written is a **transition**: the store skips a write that would
 * say the same thing as the one it already holds, so a check that found
 * nothing new costs nothing.
 *
 * What is **said** is one line per run: the pull request, the state the run
 * reached — or the fact that it reached none — the checks that could not
 * tell and why, and whether the audit answered from the cache. A run that
 * decides nothing writes no state, and the line is the only trace of it.
 */

import {
  listRepositoryPaths,
  readPullRequest,
  readPullRequestCommits,
  readPullRequestDiff,
  readPullRequestDiffstat,
  resolveRepository,
} from '../../api/bitbucket';
import type { DiffstatFile, RepositoryRef } from '../../api/bitbucket';
import {
  ACCEPTANCE_CRITERIA_FIELDS,
  findConfluencePageInRemoteLinks,
  pickAcceptanceCriteriaField,
  readJiraComments,
  readJiraIssue,
  readJiraRemoteLinks,
} from '../../api/jira';
import type { JiraIssueRead, JiraRemoteLink } from '../../api/jira';
import type { JiraCommentPayload } from '../../../../../src/core/contextSlice';
import type { ApiResult } from '../../../../../src/api/http';
import { readConfluencePage } from '../../api/confluence';
import { canonicalJson, contextDigest, diffHash } from '../../../../../src/core/diffHash';
import { criteriaDigest, parsePrBrief } from '../../../../../src/core/pranataBrief';
import type { PrBrief } from '../../../../../src/core/pranataBrief';
import { filterCleanDiff } from '../../../../../src/core/filterCleanDiff';
import type { FilteredFile } from '../../../../../src/core/filterCleanDiff';
import { decisionKeywords } from '../../../../../src/core/decisionKeywords';
import { issueKeyIn } from '../../../../../src/core/issueKey';
import { estimateTokens, packContext } from '../../../../../src/core/contextPacker';
import type { PackerFile, PackedContext } from '../../../../../src/core/contextPacker';
import { normalizePath } from '../../../../../src/core/pathOrder';
import { sliceExternalContext, slicedContextText } from '../../../../../src/core/contextSlice';
import type { SlicedComment } from '../../../../../src/core/contextSlice';
import { classifyChangedFile, evaluateTestEvidence } from '../../../../../src/core/testEvidence';
import { evaluateMixedIntent } from '../../../../../src/core/mixedIntentHeuristic';
import { toCheckResult, toHeuristicResult } from '../../../../../src/core/checkResults';
import {
  deterministicOutcome,
  verdictBlocks,
  verdictDegradations,
  verdictFindings,
  verdictOutcome,
} from '../../../../../src/core/checkVerdict';
import { addressOf } from '../../../../../src/core/address';
import { rankByRisk } from '../../../../../src/core/riskRank';
import type { BugHistoryEntry, RankedFile } from '../../../../../src/core/riskRank';
import type {
  CheckResult,
  CheckVerdict,
  ChangedFile,
  Degradation,
  HeuristicResult,
  PullRequestStatus,
  PrRef,
  RepositoryAddress,
} from '../../../../../src/core/types';
import { auditDiff, readCachedAudit } from '../../../../../src/llm/audit';
import type { LlmOutcome } from '../../../../../src/llm/client';
import { auditDiffRoom, auditUserMessageBudget, buildAuditPrompt } from '../../../../../src/llm/prompts';
import type { AuditPromptInput, BuiltPrompt, WrittenRule } from '../../../../../src/llm/prompts';
import { cachedAuditParser } from '../../../../../src/llm/schemas';
import type { PrAudit } from '../../../../../src/llm/schemas';
import {
  claimLlmRun,
  completeLlmRun,
  savePrDiffstat,
  savePrFiles,
  savePrState,
  saveRepositoryAddress,
  upsertOpenPr,
  writeBriefAtOpen,
} from '../../../../../src/data/kvsStore';
import type { LlmClaim, WriteScope } from '../../../../../src/data/kvsStore';
import { readBugHistory } from '../../../../../src/data/ownershipRepo';
import { toAuditResult } from './audit';
import { writeClearance } from './clearance';
import { traceLine } from './trace';
import type { AuditAnswer, CheckTrace, TraceDegradation } from './trace';
import {
  REASON_MODEL_UNREACHABLE,
  REASON_NO_CHANGED_FILES,
  REASON_OUT_OF_BUDGET,
} from '../../../../../src/llm/reasons';
import {
  REASON_ANSWER_NOT_CACHED,
  REASON_BUG_HISTORY_UNREADABLE,
  REASON_CHANGES_UNREADABLE,
  REASON_COMMENTS_UNREADABLE,
  REASON_CRITERIA_UNREADABLE,
  REASON_DECISION_PAGE_UNREADABLE,
  REASON_LINKS_UNREADABLE,
  REASON_MODEL_HELD,
  REASON_NO_BRIEF,
  REASON_NO_TICKET,
  REASON_PR_UNREADABLE,
  REASON_REPOSITORY_UNREADABLE,
  REASON_STORE_UNREADABLE,
  REASON_TICKET_UNREADABLE,
} from './reasons';

/** What the pipeline needs to run one check. */
export interface CheckRunInput {
  /** The repository the pull request lives in. */
  repository: RepositoryRef;
  /** The pull request itself. */
  pr: PrRef;
  /** The scope the writes happen under. */
  scope: WriteScope;
  /** The moment to judge from, in epoch milliseconds. Defaults to now. */
  now?: number;
  /** The fields the acceptance criteria may live in. */
  criteriaFields?: readonly string[];
  /**
   * Whether a person asked for this run by hand.
   *
   * A manual run ignores the **cooldown** of the burst of pushes, because the
   * person asking is waiting for a fresh answer. It does not ignore the
   * cache of the audit: a diff that was already answered is answered, and the
   * model is not asked for it again.
   */
  bypassCooldown?: boolean | undefined;
}

/** What the pipeline concluded. */
export interface CheckRunResult {
  /**
   * Where the pull request stands.
   *
   * `null` when the check could not conclude: nothing was decided, so
   * nothing was written, and the state the pull request had is still the
   * state it has.
   */
  status: PullRequestStatus | null;
  /** The verdict the check reached. */
  verdict: CheckVerdict;
  /** Whether the state was written. */
  written: boolean;
  /** The reasons the check could not give a full answer. */
  degradations: Degradation[];
}

/**
 * What one run of the pipeline concluded, and what it says about itself.
 */
interface CheckRun {
  /** What the run concluded. */
  result: CheckRunResult;
  /** What the run says about itself, in one line. */
  trace: CheckTrace;
}

/**
 * Runs the check of one pull request.
 *
 * @param input the pull request, the scope and the moment to judge from
 * @returns where the pull request stands, and what the check could not tell
 */
export async function runCheck(input: CheckRunInput): Promise<CheckRunResult> {
  // The clock of the run: the line carries how long the run took, and the
  // number is the one the app measured itself. The clock of the verdict
  // (`input.now`) is a different one — it is the moment the run judges from,
  // and a caller may name it — so the duration is measured here, at the two
  // ends of the run, and never derived from it.
  const startedAt = Date.now();
  const run = await runCheckOnce(input);
  const durationMs = Date.now() - startedAt;
  // One line per run: the pull request, the state the run reached — or the
  // fact that it reached none — the checks that could not tell and why, and
  // whether the audit answered from the cache or from the model.
  //
  // The line is the trace of the run, and it is written here, in the
  // pipeline, so that every caller leaves it: the trigger and the panel.
  // The agent of Rovo reads the answer and leaves no line: it never runs
  // the check. A run that decided nothing writes no state, and the state
  // store cannot tell it apart from a run that never happened.
  console.log(traceLine(run.trace, durationMs));
  return run.result;
}

/**
 * The check of one pull request, and the trace it leaves.
 *
 * @param input the pull request, the scope and the moment to judge from
 * @returns what the run concluded, and what it says about itself
 */
async function runCheckOnce(input: CheckRunInput): Promise<CheckRun> {
  const now = input.now ?? Date.now();
  const prId = input.pr.prId;
  const criteriaFields = input.criteriaFields ?? ACCEPTANCE_CRITERIA_FIELDS;

  // The degradations the run carries **on its own**: the things that
  // happened outside the verdict — a store that refused a write — and the
  // things the audit had no slot for. The verdict keeps one slot per
  // contributor, and a run that had more to say than one slot could hold
  // would lose the rest of it.
  const ownDegradations: Degradation[] = [];

  // The repository first: every other read is addressed to it. The spelling
  // of its path is resolved once here, and the reads below carry it.
  const repository = await resolveRepository(input.repository);
  if (!repository.ok) {
    // The repository could not be addressed, so the pull request cannot be
    // read. The index of the open pull requests is written all the same: it
    // says that the pull request is open, and that is true whatever the
    // check finds or fails to find.
    await noteOpenPr(input, prId, now, addressOf(input.repository), ownDegradations);
    return undecided(input.pr, REASON_REPOSITORY_UNREADABLE, ownDegradations);
  }
  const ref = repository.value;

  // The address of the repository is remembered: the platform answers a
  // repository under its workspace and its slug and never under the
  // repository alone, and a caller that comes later — a tool of the model,
  // a panel that asks — holds the uuid of the repository and nothing else.
  await rememberAddress(input.scope, ref.uuid, addressOf(ref), ownDegradations);

  // The index of the open pull requests is written **first**, and on every
  // event: it says that the pull request is open, and that is true whatever
  // the check finds or fails to find. The Watch module reads it, and a
  // pull request the check could not read is still an open pull request.
  // Only an event may write it: a panel that renders is not an event.
  //
  // The entry carries the address the platform answered with — the
  // workspace and the slug of the repository — because a watcher that runs
  // later holds the uuid of the repository and nothing else, and the
  // platform answers a repository under its workspace and its slug and never
  // under the repository alone.
  await noteOpenPr(input, prId, now, addressOf(ref), ownDegradations);

  const pr: PrRef = { repoUuid: ref.uuid, prId };

  // The pull request: its title names the ticket, and its head commit is the
  // commit everything else is read at.
  const summary = await readPullRequest(ref, prId);
  if (!summary.ok) {
    return undecided(pr, REASON_PR_UNREADABLE, ownDegradations);
  }
  const pull = summary.value;

  // The ticket the pull request is about. The title names it, and the branch
  // and the description are read when the title does not.
  const issueKey = issueKeyIn(pull.title, pull.sourceBranch, pull.description);

  // The brief the description may carry: the contract the site app compiled
  // and a person pasted into the pull request. It is read before the batch
  // below, because it decides what the batch has to read at all.
  const brief = parsePrBrief(pull.description);
  if (brief === null) {
    // The description the platform handed over carries no brief, and the run
    // may say so — "the description carries no Pranata Brief" — without
    // saying what that text looks like. A reader of the log has to be able to
    // see what the app read: a description that carries no brief is either a
    // description without one or a text this reader cannot see, and only the
    // text tells the two apart.
    console.warn(
      `pranata: the description of ${pr.repoUuid}#${pr.prId} carries no brief: ${shapeOfDescription(pull.description)}`,
    );
  }

  // Every read that does not depend on another — the changes, the commits,
  // the tree, the ticket, its comments and its links — in **one** batch.
  // The Confluence page is not in it: the page is named by the links, so it
  // can only be read once the links have answered.
  //
  // A brief in the description makes the ticket, its comments and its links
  // unnecessary: the brief **is** the contract, and this app may not read
  // the ticket at all — the platform does not let one app hold a pull
  // request scope and a site scope at the same time. Asking for a read that
  // cannot succeed costs a round trip and says nothing, so it is not made.
  const [diffstat, diff, commits, tree, issue, comments, links] = await Promise.all([
    readPullRequestDiffstat(ref, prId),
    readPullRequestDiff(ref, prId),
    readPullRequestCommits(ref, prId),
    listRepositoryPaths(ref, pull.headCommit),
    issueKey === null || brief !== null ? null : readJiraIssue(issueKey, criteriaFields),
    issueKey === null || brief !== null ? null : readJiraComments(issueKey),
    issueKey === null || brief !== null ? null : readJiraRemoteLinks(issueKey),
  ]);

  if (!diffstat.ok) {
    // Without the list of the changed files nothing can be said about the
    // pull request, and a check that cannot say anything holds nothing.
    return undecided(pr, REASON_CHANGES_UNREADABLE, ownDegradations);
  }

  const changedFiles = diffstat.value.files;
  const changesAreWhole = diffstat.value.complete;

  // The list of the changed files is written down: the reading guide is
  // built out of it when there is no cached guide, and the risk order it
  // gives is the order the model would have been given.
  await rememberDiffstat(input.scope, pr.repoUuid, prId, changedFiles, ownDegradations);

  // The brief the description carried is kept as it read when the pull
  // request was opened: the drift of the requirements is the difference
  // between the brief of the description now and the brief of then.
  if (brief !== null) {
    await rememberBriefAtOpen(input.scope, pr.repoUuid, prId, brief, ownDegradations);
  }

  // The deterministic pass. It runs whatever the model does, and it is the
  // only thing that may hold a pull request.
  const checks: CheckResult[] = [];
  if (!changesAreWhole) {
    // The list of the changed files is a part of the whole, so a file it does
    // not hold may be the test of a source file that was read. The check
    // cannot conclude, and it says so instead of failing.
    checks.push({
      check: 'test-evidence',
      outcome: 'unknown',
      findings: [],
      degraded: { status: 'unknown', reason: REASON_CHANGES_UNREADABLE },
    });
  } else {
    // The tree of the repository is what tells whether a changed source file
    // has a test beside it. A listing that could not be read is named here,
    // with the code and the status of the failure: the degradation says that
    // the check could not tell, and this says why it could not. The sentence
    // of the degradation is the same for every cause, and a reader of the log
    // needs to know which cause it was.
    if (!tree.ok) {
      console.warn(
        `pranata: the tree of ${pr.repoUuid} could not be listed: ${tree.failure.code} (status ${tree.failure.status ?? 'none'})`,
      );
    } else if (!tree.value.complete) {
      console.warn(
        `pranata: the tree of ${pr.repoUuid} was read in part: ${tree.value.unreadDirectories.join(', ')}`,
      );
    }
    const repositoryTestFiles =
      tree.ok && tree.value.complete
        ? tree.value.paths.filter((path) => classifyChangedFile(path) === 'test')
        : undefined;
    checks.push(
      toCheckResult(
        evaluateTestEvidence({
          changedFiles: changedFiles.map((file) => file.path),
          repositoryTestFiles,
        }),
      ),
    );
  }

  const heuristics: HeuristicResult[] = [
    toHeuristicResult(
      evaluateMixedIntent({
        // The commits are a part of the list when the platform could not
        // deliver the whole list: a title that was not read may carry the
        // second intent of the pull request. The heuristic is given no titles
        // at all in that case, so that it says it could not tell instead of
        // telling from a part of the list — the same rule the two
        // neighbouring listings follow.
        commitTitles:
          commits.ok && commits.value.complete
            ? commits.value.commits.map((commit) => commit.title)
            : undefined,
        changedFiles: changedFiles.map((file) => file.path),
      }),
    ),
  ];

  // The audit: the ticket, the decisions behind it, and the model.
  // A diff the filter could not read is a diff that could not be read: the
  // model is not asked about an empty one, and the empty diff is not the
  // hash the cache is keyed by either.
  const filtered = diff.ok ? filterCleanDiff(diff.value) : null;
  const changesAreEmpty =
    filtered !== null && !filtered.unsupported && filtered.diff.trim() === '';
  const filteredDiff =
    filtered === null || filtered.unsupported || filtered.diff.trim() === ''
      ? null
      : { diff: filtered.diff, files: filtered.fileBlocks };

  // The files the model is asked about are the files of the **filtered**
  // diff: a lockfile, a generated file, a vendored file or a binary asset is
  // not in the diff, so it is not a changed file the model may be told about,
  // and a finding that names one is not grounded.
  //
  // The diffstat the model is given is the diffstat of the platform without
  // those files, so that the list of the changed files the model reads is the
  // same list everywhere in the message.
  const droppedPaths = new Set(
    (filtered?.dropped ?? []).map((file) => normalizePath(file.path)),
  );
  const auditedFiles = filtered === null ? [] : filtered.files;
  const auditedDiffstat = changedFiles.filter(
    (file) => !droppedPaths.has(normalizePath(file.path)),
  );

  const audit = await runAudit({
    pr,
    scope: input.scope,
    now,
    issueKey,
    brief,
    criteriaFields,
    issue,
    comments,
    links,
    changesAreWhole,
    changesAreEmpty,
    changedFiles: auditedFiles,
    diffstat: auditedDiffstat,
    filteredDiff,
    prCreatedAt: pull.createdOn,
    bypassCooldown: input.bypassCooldown,
  });
  heuristics.push(audit.result);
  ownDegradations.push(...audit.degradations);

  const verdict: CheckVerdict = { pr, checks, heuristics };

  // The gate. A deterministic failure holds the pull request; a check that
  // answered and found nothing clears it; anything else decided nothing, and
  // nothing is written. A check that could not answer is never a pass, and it
  // never blocks.
  //
  // The third case is the one a hold would otherwise outlive: the
  // **deterministic** checks answered and passed, and only an **advisory**
  // one could not tell. The run decided what it could and could not decide
  // everything, so it is neither a pass nor a hold — and it says so, rather
  // than leaving the state of the last run that held the pull request behind
  // as if it were still true. A run whose **deterministic** checks could not
  // answer writes nothing at all: a check that could not tell may never lift
  // a hold (R9).
  const blocks = verdictBlocks(verdict);
  const outcome = verdictOutcome(verdict);
  const deterministic = deterministicOutcome(verdict);
  const status: PullRequestStatus | null = blocks
    ? 'NEEDS_FIX'
    : outcome === 'pass'
      ? 'READY_FOR_LEAD'
      : deterministic === 'pass'
        ? 'CHECKED_WITH_GAPS'
        : null;

  let written = false;
  if (status !== null) {
    const failures = verdictFindings(verdict).filter((finding) => finding.blocking);
    // The store says whether it wrote: a write that would say what the store
    // already says is skipped, and the result says that nothing was written.
    try {
      const state = await savePrState(input.scope, pr.repoUuid, prId, {
        status,
        commitSha: pull.headCommit,
        decidedAt: new Date(now).toISOString(),
        failures: failures.map((finding) => finding.message),
        ...addressOf(ref),
      });
      written = state.written;
    } catch {
      // The store refused the write. The check reached its verdict, and the
      // verdict is not in the store: the run says so, and the state the pull
      // request had is still the state it has.
      ownDegradations.push(storeUnreadable());
    }
  }

  // The clearance of the pull request: the one comment that says where the
  // work stands, and the native tasks that carry what holds it.
  //
  // It is written **only** on a transition. A run that wrote the state the
  // pull request already had wrote nothing, and a comment that says the same
  // thing again is noise.
  //
  // Nothing here can change the verdict: the state is written before, and a
  // clearance that could not be written costs a person the reading and
  // nothing else. A **render** never reaches this — the panel resolver reads
  // and writes nothing — but the paths that write the state and the clearance
  // do: the event that woke the app and the button of the panel write the
  // state of the pull request, and the clearance follows it. The agent of
  // Rovo writes nothing.
  //
  // The contract of the pull request is the one the audit read. When the
  // audit never reached one — the changes could not be read, the ticket is
  // nowhere to be found — the brief in the description still carries one,
  // and the scorecard shows its criteria unticked rather than not at all.
  if (written && status !== null) {
    const blockers = verdictFindings(verdict).filter((finding) => finding.blocking);
    const criteria = audit.contract?.criteria ?? brief?.acceptanceCriteria ?? [];
    const rules =
      audit.contract?.rules ??
      (brief?.rules ?? []).map((rule) => ({ title: rule.title, rule: rule.text }));
    const history = audit.contract?.history ?? (brief === null ? [] : bugHistoryOfBrief(brief));
    await writeClearance(ref, prId, {
      status,
      blockers: blockers.map((finding) => ({
        message: finding.message,
        files: finding.changedFiles,
      })),
      criteria,
      coverage: audit.coverage,
      rules,
      bugHistory: history.map((entry) => ({
        path: entry.path,
        bugCount: entry.bugCount,
      })),
      degradations: [...verdictDegradations(verdict), ...ownDegradations].map(
        (degradation) => degradation.reason,
      ),
    });
  }

  if (changesAreWhole) {
    // The changed paths are what the Watch module reads, and they are worth
    // knowing even when the check held nothing.
    try {
      await savePrFiles(
        input.scope,
        pr.repoUuid,
        prId,
        changedFiles.map((file) => file.path),
      );
    } catch {
      // The store refused the write: the Watch module does not learn what the
      // pull request changed, and the run says that the app could not write
      // down what it remembers.
      ownDegradations.push(storeUnreadable());
    }
  }

  // The degradations are the ones of the whole verdict: a deterministic check
  // that could not answer says so as well, and the audit's own degradation
  // is in its heuristic. The run's own degradations are added to them: they
  // are what the run could not do, and they are said out loud all the same.
  const result: CheckRunResult = {
    status,
    verdict,
    written,
    degradations: [...verdictDegradations(verdict), ...ownDegradations],
  };
  return { result, trace: traceOf(verdict, status, ownDegradations, audit.answer) };
}

/** How many characters of a description the line about it shows. */
const SHOWN_CHARACTERS = 80;

/**
 * The shape of a description that carries no brief.
 *
 * The run says that the description carries no brief, and the person who
 * wrote the description sees a text the app cannot read. The log says what
 * that text looks like: how many characters it has, how many lines it has
 * when it is split on a newline, how many of those lines are headings and
 * items, whether it carries markup, and how it begins.
 *
 * The beginning is shown with **everything that is not printable ASCII
 * escaped**: a zero-width space, a non-breaking space and a newline are
 * invisible in a terminal — and in the box of the person who wrote the
 * description — and the line has to show them, or it cannot answer the
 * question it is asked. The escaping keeps the line one line as well.
 *
 * The bound is on the text that is **shown**, not on the characters of the
 * source: an escaped character is six characters long, and a description of
 * invisible characters would otherwise fill the log with a line of six times
 * the bound. A character that does not fit is not shown, and an escape is
 * never cut in half — a half escape would say something the text does not.
 *
 * @param description the description the run read
 * @returns the shape of it, as one line
 */
function shapeOfDescription(description: string): string {
  const lines = description.split('\n');
  const headings = lines.filter((line) => /^##\s+/.test(line)).length;
  const items = lines.filter((line) => /^-\s+/.test(line)).length;
  const markup = /<[a-z][^>]*>/i.test(description) ? 'yes' : 'no';
  let beginning = '';
  for (const character of description.slice(0, SHOWN_CHARACTERS)) {
    const piece = /[^\x20-\x7e]/.test(character)
      ? '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')
      : character;
    if (beginning.length + piece.length > SHOWN_CHARACTERS) break;
    beginning += piece;
  }
  return `${description.length} characters in ${lines.length} lines, headings: ${headings}, items: ${items}, markup: ${markup}; it begins: "${beginning}"`;
}

/**
 * The trace of a run that reached a verdict.
 *
 * The checks that could not tell are named by the verdict itself: a check
 * and a heuristic each carry one degradation, and the name of the one that
 * degraded is the name of the check. The degradations the run carries on
 * its own belong to no check, and they are said as the run's own.
 *
 * @param verdict the verdict the run reached
 * @param status the state the run reached, or `null` when it reached none
 * @param own the degradations the run carries on its own
 * @param answer where the answer of the audit came from
 * @returns what the run says about itself
 */
function traceOf(
  verdict: CheckVerdict,
  status: PullRequestStatus | null,
  own: Degradation[],
  answer: AuditAnswer,
): CheckTrace {
  const degraded: TraceDegradation[] = [
    ...verdict.checks.flatMap((check) =>
      check.degraded === null ? [] : [{ name: check.check, reason: check.degraded.reason }],
    ),
    ...verdict.heuristics.flatMap((heuristic) =>
      heuristic.degraded === null ? [] : [{ name: heuristic.heuristic, reason: heuristic.degraded.reason }],
    ),
    ...own.map((degradation) => ({ name: null, reason: degradation.reason })),
  ];
  return { pr: verdict.pr, status, degraded, answer };
}

/**
 * The audit of one pull request, and what it could not tell.
 */
interface AuditRun {
  /** The audit as a contribution to the verdict. */
  result: HeuristicResult;
  /**
   * What the run could not tell, outside the one slot of the audit.
   *
   * The audit carries one degradation, and it is the one that matters most:
   * what the model could not tell. A run that could not do something else as
   * well says it here, so that it is not lost.
   */
  degradations: Degradation[];
  /**
   * Where the answer of the audit came from.
   *
   * The cache is checked before every call to the model, and the run says
   * which of the two happened: an answer that was already in the cache
   * spends nothing, and a run that asked the model spends a credit the app
   * cannot count.
   */
  answer: AuditAnswer;
  /**
   * What the model answered about the criteria, when it answered.
   *
   * It is `null` when the audit did not answer, and the scorecard then shows
   * the criteria without saying which of them the diff covers: a criterion
   * that was not judged is not a criterion the diff failed to cover.
   */
  coverage: AuditCoverage | null;
  /**
   * The contract the diff was audited against, when there was one.
   *
   * The scorecard shows what the diff was checked against: the criteria, the
   * decisions that were written down behind them, and the files that carried
   * bugs before. It is `null` when the audit never reached a contract, and
   * the scorecard then shows none of them.
   */
  contract: AuditContractSummary | null;
}

/**
 * The contract the diff was audited against, in the shape the scorecard
 * shows it in.
 */
export interface AuditContractSummary {
  /** The acceptance criteria. */
  criteria: string[];
  /** The decisions that were written down behind them. */
  rules: { title: string; rule: string }[];
  /** The files that carried bugs before. */
  history: BugHistoryEntry[];
}

/**
 * What the model answered about the acceptance criteria.
 */
export interface AuditCoverage {
  /** The criteria the diff addresses. */
  covered: string[];
  /** The criteria the diff does not address, and why. */
  uncovered: { criterion: string; reason: string }[];
}

/** What the audit needs to know. */
interface AuditInput {
  /** The pull request the audit is about. */
  pr: PrRef;
  /** The scope the writes happen under. */
  scope: WriteScope;
  /** The moment to judge from, in epoch milliseconds. */
  now: number;
  /** The ticket the pull request is about, when it is about one. */
  issueKey: string | null;
  /**
   * The brief the description of the pull request carries, when it carries one.
   *
   * The brief is the contract the site app compiled and a person pasted into
   * the description. It is the criteria the diff is audited against, and it
   * is what this app reads when it may not read the ticket.
   */
  brief: PrBrief | null;
  /** The fields the acceptance criteria may live in. */
  criteriaFields: readonly string[];
  /** The ticket, as it was read. */
  issue: ApiResult<JiraIssueRead> | null;
  /** The comments of the ticket, as they were read. */
  comments: ApiResult<{ comments: JiraCommentPayload[]; complete: boolean }> | null;
  /** The links of the ticket, as they were read. */
  links: ApiResult<{ links: JiraRemoteLink[]; complete: boolean }> | null;
  /** Whether the list of the changed files is the whole list. */
  changesAreWhole: boolean;
  /** Whether the diff was read and holds nothing. */
  changesAreEmpty: boolean;
  /**
   * The paths the model is asked about: the files of the filtered diff.
   *
   * They are the files whose diff the model reads, so they are the files a
   * finding may be about, and the files the grounding gate accepts.
   */
  changedFiles: readonly string[];
  /** The files the pull request changed, with their churn, without the ones the filter dropped. */
  diffstat: DiffstatFile[];
  /** The filtered diff, when the diff could be read. */
  filteredDiff: { diff: string; files: FilteredFile[] } | null;
  /** When the pull request was created, when the platform said. */
  prCreatedAt: string | null;
  /**
   * Whether a person asked for this run by hand.
   *
   * It is passed to the claim, and to nothing else: the cooldown of the
   * burst of pushes is the one thing a manual run ignores.
   */
  bypassCooldown?: boolean | undefined;
}

/**
 * The contract the diff of a pull request is audited against.
 */
interface AuditContract {
  /** The acceptance criteria. */
  criteria: string[];
  /** The decisions that were written down behind them. */
  writtenRules: WrittenRule[];
  /** What the ticket says is out of scope. */
  outOfScope: string[];
  /** The comments of the ticket that were added after the pull request. */
  comments: SlicedComment[];
  /**
   * The digest the answer of the audit is cached under.
   *
   * With a brief it is the digest of the contract of the brief — the
   * criteria, the decisions written down behind them and what the ticket
   * says is out of scope — so the key of the cache is
   * `audit:{diffHash}:{contextDigest}`: the same diff audited against a
   * different contract is a different question, and it is answered again.
   */
  digest: string;
  /** The ticket the prompt names. */
  issueKey: string;
  /** The history of the bugs, when it could be read. */
  history: BugHistoryEntry[];
  /** Whether the history of the bugs could be read. */
  historyReadable: boolean;
}

/**
 * The contract, or the reason there is none.
 */
type ContractSubject =
  /** The contract was read. */
  | { kind: 'contract'; contract: AuditContract }
  /** The contract could not be read. */
  | { kind: 'unreadable'; reason: string }
  /** The check did not apply. */
  | { kind: 'skipped'; reason: string };

/**
 * The contract the brief in the description carries.
 *
 * The brief holds the acceptance criteria, the architecture rules the
 * site app read from the ticket and from the pages behind it, and what the
 * ticket says is out of scope. The comments are not in it — the brief is the
 * contract, not the conversation — and the history of the bugs is still read,
 * because it ranks the files and says nothing about the contract. The brief
 * may carry a history of its own, and that one is read as well.
 *
 * @param input what the audit needs to know
 * @param brief the brief the description carries
 * @returns the contract the brief carries
 */
async function contractOfBrief(input: AuditInput, brief: PrBrief): Promise<ContractSubject> {
  const history = await readHistoryOf(input.changedFiles);
  const criteria = brief.acceptanceCriteria;
  const outOfScope = brief.outOfScope;
  return {
    kind: 'contract',
    contract: {
      criteria,
      writtenRules: brief.rules.map((rule) => ({ title: rule.title, rule: rule.text })),
      outOfScope,
      comments: [],
      // The digest of the **whole** contract of the brief: the criteria, the
      // decisions that were written down behind them and what the ticket says
      // is out of scope. The digest of the criteria alone would answer a
      // question that has changed underneath it — a rule that was rewritten in
      // Confluence, or a line that was added to what is out of scope, would be
      // served from the cache of the answer to the older question.
      digest: briefDigest(criteria, brief.rules, outOfScope),
      issueKey: brief.issueKey ?? input.issueKey ?? 'the ticket',
      // The history of the bugs of the files the brief names and the history
      // this app could read are **one** history: the same file that was
      // blamed before is blamed before, and the ranking counts the bugs of
      // both, so a file that carried bugs in the site app is ranked as a file
      // that carried bugs here.
      history: [...bugHistoryOfBrief(brief), ...history.entries],
      historyReadable: history.readable,
    },
  };
}

/**
 * The digest of the contract a brief carries.
 *
 * The contract is the criteria, the decisions that were written down behind
 * them and what the ticket says is out of scope. All three are part of the
 * question the model is asked, so all three are part of the key its answer
 * is cached under.
 *
 * @param criteria the acceptance criteria
 * @param rules the decisions that were written down
 * @param outOfScope what the ticket says is out of scope
 * @returns the digest of the contract
 */
function briefDigest(
  criteria: readonly string[],
  rules: readonly { title: string; text: string }[],
  outOfScope: readonly string[],
): string {
  return contextDigest(canonicalJson({ criteria, rules, outOfScope }));
}

/**
 * The history of the bugs that the brief carries, when it carries one.
 *
 * The section of the historical bug risk is a hint: a brief that carries no
 * such section is read as it always was, and a brief that carries one adds
 * to what the database knows. Only the entries that name a file and count a
 * bug are kept, because a weight over nothing weighs nothing.
 *
 * @param brief the brief the description carries
 * @returns the entries of the history the brief carries
 */
function bugHistoryOfBrief(brief: PrBrief): BugHistoryEntry[] {
  const carried = Array.isArray(brief.bugHistory) ? brief.bugHistory : [];
  return carried.filter(
    (entry) =>
      typeof entry.path === 'string' &&
      entry.path.length > 0 &&
      Number.isFinite(entry.bugCount) &&
      entry.bugCount > 0,
  );
}

/**
 * The contract the ticket of the pull request carries.
 *
 * This is the path of an app that may read the ticket. It is not the path
 * of this app — the platform does not let one app hold a pull request scope
 * and a site scope at the same time — so every read of the ticket ends in
 * `forbidden`, and the run says that the criteria are nowhere to be found.
 *
 * @param input what the audit needs to know
 * @returns the contract of the ticket, or the reason there is none
 */
async function contractOfTicket(input: AuditInput): Promise<ContractSubject> {
  const issueKey = input.issueKey;
  if (issueKey === null) {
    return { kind: 'unreadable', reason: REASON_NO_TICKET };
  }
  const issue = input.issue;
  if (issue === null || !issue.ok) {
    // This app may not read Jira at all. The criteria then come from the
    // brief in the description, and there is none — so the run says that,
    // instead of saying that a ticket could not be read.
    const forbidden = issue !== null && !issue.ok && issue.failure.code === 'forbidden';
    return {
      kind: 'unreadable',
      reason: forbidden ? REASON_NO_BRIEF : REASON_TICKET_UNREADABLE,
    };
  }

  // The context the model is asked about has to be **known**. A read that
  // failed, or that came back in part, is a context this app does not know:
  // the model is not asked about it, because the answer would be cached under
  // the digest of a context that is only half there — and the next run would
  // read that answer back as if it were whole. A ticket whose comments could
  // not be read is not a ticket without comments.
  const comments = input.comments;
  if (comments === null || !comments.ok || !comments.value.complete) {
    return { kind: 'unreadable', reason: REASON_COMMENTS_UNREADABLE };
  }
  const links = input.links;
  if (links === null || !links.ok || !links.value.complete) {
    return { kind: 'unreadable', reason: REASON_LINKS_UNREADABLE };
  }

  // The criteria of the ticket. A field the site refused to answer for may
  // have carried them, so a ticket whose criteria could not be read is not a
  // ticket without criteria.
  const criteriaField = pickAcceptanceCriteriaField(
    issue.value.issue,
    input.criteriaFields,
  );
  if (
    criteriaField === null &&
    (issue.value.refusedCriteriaFields.length > 0 ||
      issue.value.unreadableCriteriaFields.length > 0)
  ) {
    return { kind: 'unreadable', reason: REASON_CRITERIA_UNREADABLE };
  }

  // The page of the decisions the ticket links to, and the history of the
  // bugs: the two reads the first batch made possible. They do not depend on
  // each other, so they are read together. A ticket that names no page is not
  // a failure: there are no written decisions to check against, and the
  // criteria of the ticket are still checked.
  //
  // A page that is **not known** is a different thing: the links are a part of
  // one, or the site of the ticket could not be named, and this app may not
  // say that the ticket links to no page. A decision page that is not known
  // is a decision page that could not be read.
  const pageAnswer = findConfluencePageInRemoteLinks(
    links.value.links,
    issue.value.siteHost,
    links.value.complete,
  );
  if (!pageAnswer.known) {
    return { kind: 'unreadable', reason: REASON_DECISION_PAGE_UNREADABLE };
  }
  const pageId = pageAnswer.pageId;
  const [page, history] = await Promise.all([
    pageId === null ? Promise.resolve(null) : readConfluencePage(pageId),
    readHistoryOf(input.changedFiles),
  ]);
  if (page !== null && !page.ok) {
    // The page is named and it could not be read. This app holds no
    // Confluence scope — the platform does not let one app hold a pull
    // request scope and a site scope at the same time — so the drift from
    // the written decisions **did not apply** here: there is nothing to
    // drift from. The check did not apply, which is not the same as a check
    // that could not be performed, and the run says which of the two it is.
    return { kind: 'skipped', reason: REASON_DECISION_PAGE_UNREADABLE };
  }

  // The words a section of the page is matched against: the words of the
  // page's own title, the words of the ticket's summary and the key of the
  // ticket. A section that speaks about the work is the section that is read.
  const keywords = decisionKeywords([
    page === null ? null : page.value.title,
    issue.value.issue.fields?.summary,
    issueKey,
  ]);

  const slice = sliceExternalContext(
    {
      jiraIssue: issue.value.issue,
      jiraComments: comments.value.comments,
      confluencePage: page === null ? null : page.value,
      prCreatedAt: input.prCreatedAt,
      confluenceKeywords: keywords,
    },
    criteriaField === null ? undefined : { acceptanceCriteriaField: criteriaField },
  );

  return {
    kind: 'contract',
    contract: {
      criteria: slice.acceptanceCriteria,
      writtenRules: slice.confluenceSections.map((section) => ({
        title: section.heading,
        rule: section.body,
      })),
      // The ticket itself names no out-of-scope items: the brief is where
      // they are written down.
      outOfScope: [],
      comments: slice.comments,
      // The cache is keyed by the diff and the context together, so the digest
      // of the context is computed here, from the slice.
      digest: contextDigest(slicedContextText(slice)),
      issueKey,
      history: history.entries,
      historyReadable: history.readable,
    },
  };
}

/**
 * The history of the bugs of the files a pull request changed.
 *
 * The history is a ranking input and not a check: a history that could not be
 * read leaves the ranking without it, and the ranking is not a check that may
 * fail. It is still said out loud: a run that ranked the files without the
 * history is a run that did not do all it could.
 *
 * @param changedFiles the files the pull request changed
 * @returns the entries of the history, and whether it could be read
 */
async function readHistoryOf(
  changedFiles: readonly string[],
): Promise<{ entries: BugHistoryEntry[]; readable: boolean }> {
  return readBugHistory(changedFiles)
    .then((entries) => ({ entries, readable: true }))
    .catch(() => ({ entries: [] as BugHistoryEntry[], readable: false }));
}

/**
 * Runs the audit: the ticket, the decisions behind it, and the model.
 *
 * The model is asked only when there is something to ask about: a diff that
 * could not be read, a ticket that could not be read and a burst of pushes
 * that holds the run back all answer `unknown` with the reason a person
 * reads, and none of them spends a credit.
 *
 * @param input what the audit needs to know
 * @returns the audit as a contribution to the verdict, and what it could not tell
 */
async function runAudit(input: AuditInput): Promise<AuditRun> {
  const issueKey = input.issueKey;
  if (issueKey === null && input.brief === null) {
    return unknownAudit(REASON_NO_TICKET);
  }
  if (input.changesAreEmpty) {
    // The changes were read and there is nothing in them: a pull request
    // that only touches a lockfile changed no file there is anything to
    // check about. That is not a diff that could not be read — it is a pull
    // request with no changed file to check.
    return unknownAudit(REASON_NO_CHANGED_FILES);
  }
  if (input.filteredDiff === null) {
    // The diff is what the model reads, and the hash of it is what the cache
    // is keyed by. Without it there is nothing to ask about.
    return unknownAudit(REASON_CHANGES_UNREADABLE);
  }
  if (!input.changesAreWhole) {
    // The list of the changed files is a part of the whole, so the model
    // would be asked about a pull request that is not this one: the file it
    // does not see may be the one that answers the criterion. The audit
    // cannot conclude, and it says so instead of asking.
    return unknownAudit(REASON_CHANGES_UNREADABLE);
  }
  if (input.diffstat.length === 0) {
    // The platform says the pull request changed no file, and the diff says
    // otherwise: the changes could not be read.
    return unknownAudit(REASON_CHANGES_UNREADABLE);
  }
  // The contract the diff is audited against: the acceptance criteria, the
  // decisions written down behind them, the comments of the ticket, and the
  // digest the answer is cached under.
  //
  // The brief in the description **is** that contract when there is one. This
  // app may not read the ticket at all — the platform does not let one app
  // hold a pull request scope and a site scope at the same time — so the
  // bridge is what carries the criteria from the app that may read them.
  // Without a brief, the contract is read from the ticket itself.
  const subject =
    input.brief !== null
      ? await contractOfBrief(input, input.brief)
      : await contractOfTicket(input);
  if (subject.kind === 'unreadable') {
    return unknownAudit(subject.reason);
  }
  if (subject.kind === 'skipped') {
    return skippedAudit(subject.reason);
  }
  const contract = subject.contract;
  const criteria = contract.criteria;
  const writtenRules = contract.writtenRules;
  const digest = contract.digest;
  const history = contract.history;

  // The contract in the shape the scorecard shows it in. It is read before
  // the model is asked, so a run whose model could not be reached still knows
  // what the question was.
  const summary: AuditContractSummary = {
    criteria: contract.criteria,
    rules: contract.writtenRules.map((rule) => ({ title: rule.title, rule: rule.rule })),
    history: contract.history,
  };

  const hash = diffHash(input.filteredDiff.diff);

  const ranked = rankByRisk(
    {
      diffstat: input.diffstat,
      bugHistory: history,
      now: new Date(input.now).toISOString(),
    },
    { criteria },
  );

  const promptInput: AuditPromptInput = {
    issueKey: contract.issueKey,
    acceptanceCriteria: criteria,
    outOfScope: contract.outOfScope,
    writtenRules,
    comments: contract.comments,
    changedFiles: [...input.changedFiles],
    packedDiff: '',
    packedNote: null,
  };

  // The diff is packed into the room that is left in the budget of the call.
  // The files are the files of the filtered diff: the path of a file is read
  // once, by the filter, and the file the packer writes is the file the
  // prompt names.
  const { prompt, fits } = packAuditPrompt({
    promptInput,
    files: input.filteredDiff.files,
    diffstat: input.diffstat,
    ranked,
  });
  if (!fits) {
    // A message that does not fit the budget of one call is not sent: the
    // check says why, and it spends nothing.
    return unknownAudit(REASON_OUT_OF_BUDGET, summary);
  }

  // The claim: the burst of pushes must not spend a credit on every push.
  // The check the cached answer is read with is the one the real read of the
  // cache uses, and the clock is the one the run judges from, so that
  // "already audited" means what it says: the answer is in the cache, and
  // the model is not asked for it.
  let claim: LlmClaim;
  try {
    claim = await claimLlmRun(input.scope, {
      repoUuid: input.pr.repoUuid,
      prId: input.pr.prId,
      now: input.now,
      diffHash: hash,
      contextDigest: digest,
      parseCachedAnswer: cachedAuditParser,
      bypass: input.bypassCooldown === true,
    });
  } catch {
    // The store refused the write. The run does not know what it remembers,
    // and it will not spend a credit as if it did: the claim is released by
    // the store that took it, and the check says the store could not be
    // read.
    return unknownAudit(REASON_STORE_UNREADABLE, summary);
  }

  if (!claim.allowed && claim.reason !== 'already-audited') {
    // The claim was refused: the burst of pushes holds the run back, or the
    // store could not be read. The run is not spent, and the check says which
    // of the two it was.
    if (claim.reason === 'held') return unknownAudit(REASON_MODEL_HELD, summary);
    return unknownAudit(REASON_STORE_UNREADABLE, summary);
  }

  let answer: LlmOutcome<PrAudit>;
  if (claim.claimId === null) {
    // The claim says the pull request was already audited, and this run took
    // no claim. A run that asks the model always holds a claim, so this one
    // may not ask: it reads the cache, with the clock the claim used, and
    // answers from it or says why there is no answer.
    const cached = await readCachedAudit({
      diffHash: hash,
      contextDigest: digest,
      now: input.now,
    });
    if (cached.kind === 'answered') {
      answer = {
        kind: 'answered',
        value: cached.value,
        model: null,
        fromCache: true,
        cached: true,
        grounding: null,
      };
    } else {
      // The answer the claim saw is not there any more, or the cache could
      // not be read: there is nothing to answer from, and the model may not
      // be asked for one.
      return unknownAudit(
        cached.kind === 'unreadable' ? cached.reason : REASON_ANSWER_NOT_CACHED,
        summary,
      );
    }
  } else {
    try {
      answer = await auditDiff({
        diffHash: hash,
        contextDigest: digest,
        changedFiles: [...input.changedFiles],
        prompt,
        scope: input.scope,
        now: input.now,
      });
    } catch {
      // The reasoning layer answers with a reason for every way a run can end,
      // and it does not throw. A throw is a failure of the layer itself, and
      // the check says so instead of crashing the handler.
      return unknownAudit(REASON_MODEL_UNREACHABLE, summary);
    } finally {
      // The claim is released only when this run took it, and the token of
      // the claim says whose it is: a run that answered from the cache took
      // no claim, and a run that releases a claim of another one would let a
      // second run start while the first one is still asking the model.
      //
      // It is released here, and not after the answer: a run that fails
      // releases it too, or the pull request would stay locked out of the
      // model until the claim goes cold.
      await completeLlmRun(input.scope, input.pr.repoUuid, input.pr.prId, claim.claimId);
    }
  }

  if (answer.kind !== 'answered') {
    // The reasoning layer has a sentence for every way a run can end, and it
    // is the one a person reads.
    return unknownAudit(answer.reason, summary);
  }

  const result = toAuditResult(answer.value, contract.issueKey);
  const degradations: Degradation[] = [];
  if (!contract.historyReadable) {
    // The answer stands, and the run says what it could not do: the files
    // were ranked without the history of the bugs.
    //
    // The degradation is the run's own when the audit already carries one:
    // the audit has a single slot, and what the model could not tell takes
    // it. A run that ranked the files by half of what it could read says so
    // all the same.
    if (result.degraded === null) {
      result.degraded = { status: 'skipped', reason: REASON_BUG_HISTORY_UNREADABLE };
    } else {
      degradations.push({ status: 'skipped', reason: REASON_BUG_HISTORY_UNREADABLE });
    }
  }
  // The answer came from the cache when it was already in it, and from the
  // model when it was not: the run says which of the two it was, so that a
  // cache hit and a cache miss do not look the same in the log.
  return {
    result,
    degradations,
    answer: answer.fromCache ? 'from-cache' : 'from-model',
    coverage: {
      covered: answer.value.coveredCriteria.map((entry) => entry.criterion),
      uncovered: answer.value.uncoveredCriteria.map((entry) => ({
        criterion: entry.criterion,
        reason: entry.reason,
      })),
    },
    contract: summary,
  };
}

/** How many times the diff is packed again when the message does not fit. */
const MAX_PACK_ROUNDS = 5;

/**
 * The tokens that are left over on every round of the packing.
 *
 * The packer counts the lines it hands out and the headers it writes, and the
 * text it makes is a few tokens longer than its own count. The room that is
 * measured is therefore given a little more than the overflow asks for, so
 * that the message that is sent is under the budget and not on it.
 */
const PACK_MARGIN_TOKENS = 4;

/**
 * Packs the diff into the prompt, and the prompt into the budget of the call.
 *
 * The room for the diff is measured before the diff is packed, and the packer
 * fills it. What the packer adds on top of the diff — the note about what it
 * left out — is part of the message and was not in the room, so the message is
 * measured as it is sent and the diff is packed again into what is left. The
 * packing is repeated, because a smaller room may bring a note that is longer
 * than the one before it.
 *
 * @param input the sections of the prompt, the files of the diff and the ranking
 * @returns the prompt, and what the packer made of the diff
 */
function packAuditPrompt(input: {
  promptInput: AuditPromptInput;
  files: PackerFile[];
  diffstat: DiffstatFile[];
  ranked: RankedFile[];
}): { prompt: BuiltPrompt; packed: PackedContext; fits: boolean } {
  const pack = (budget: number): { prompt: BuiltPrompt; packed: PackedContext } => {
    const packed = packContext({
      files: input.files,
      diffstat: input.diffstat,
      ranked: input.ranked,
      budget,
    });
    const prompt = buildAuditPrompt({
      ...input.promptInput,
      packedDiff: packed.text,
      packedNote: packed.note,
    });
    return { prompt, packed };
  };

  let budget = auditDiffRoom(input.promptInput);
  let result = pack(budget);
  for (let round = 0; round < MAX_PACK_ROUNDS; round += 1) {
    if (fitsInBudget(result.prompt)) break;
    const over = estimateTokens(result.prompt.user) - auditUserMessageBudget();
    budget = Math.max(0, budget - over - PACK_MARGIN_TOKENS);
    result = pack(budget);
  }

  return { prompt: result.prompt, packed: result.packed, fits: fitsInBudget(result.prompt) };
}

/**
 * Whether a message fits the budget of one call.
 *
 * The message is measured as it is sent: what the packer adds on top of the
 * diff is part of the message and was not in the room.
 *
 * @param prompt the message that would be sent
 * @returns whether the message fits
 */
function fitsInBudget(prompt: BuiltPrompt): boolean {
  return estimateTokens(prompt.user) <= auditUserMessageBudget();
}

/**
 * The audit that could not be given.
 *
 * The contract is carried when it was read: the run could not answer the
 * question, but it knows what the question was, and the scorecard shows the
 * criteria unticked rather than not at all.
 *
 * @param reason the sentence a person reads
 * @param contract the contract the diff was audited against, when it was read
 * @returns the contribution of an audit that could not be given
 */
function unknownAudit(reason: string, contract: AuditContractSummary | null = null): AuditRun {
  return {
    result: {
      heuristic: 'context-audit',
      outcome: 'unknown',
      findings: [],
      degraded: { status: 'unknown', reason },
    },
    degradations: [],
    answer: 'none',
    coverage: null,
    contract,
  };
}

/**
 * The audit that did not apply.
 *
 * The check did not apply — this app holds no Confluence scope, so there is
 * nothing to drift from — and the run says so: the degradation is
 * `skipped`, which is the state of a check that did not apply and not the
 * state of a check that could not be performed.
 *
 * The **outcome** of the audit stays `unknown`, and it has to: the audit
 * never ran, and a heuristic that never ran may not be read as one that
 * found nothing. `effectiveHeuristicOutcome` reads the disagreement the
 * conservative way and holds the verdict back from a pass, so the state this
 * writes is `CHECKED_WITH_GAPS` and the merge gate clears nothing. An
 * outcome of `clean` here would say that the audit answered — and the pull
 * request would be cleared by a check that never ran.
 *
 * @param reason the sentence a person reads
 * @returns the contribution of an audit that did not apply
 */
function skippedAudit(reason: string): AuditRun {
  return {
    result: {
      heuristic: 'context-audit',
      outcome: 'unknown',
      findings: [],
      degraded: { status: 'skipped', reason },
    },
    degradations: [],
    answer: 'none',
    coverage: null,
    contract: null,
  };
}

/**
 * The degradation of a store that could not be written to.
 *
 * A store that refuses a write is `unknown` and never a pass: the check
 * could not write down what it found, and a reader has to be told.
 *
 * @returns the degradation the run carries
 */
function storeUnreadable(): Degradation {
  return { status: 'unknown', reason: REASON_STORE_UNREADABLE };
}

/**
 * Remember where a repository lives, when the run may write.
 *
 * A store that refuses the write is a degradation the run carries: the app
 * could not write down what it knows, and a refused store is `unknown`,
 * never a pass.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the run read
 * @param address where the repository lives, as far as the app knows it
 * @param own the degradations the run carries on its own
 */
async function rememberAddress(
  scope: WriteScope,
  repoUuid: string,
  address: RepositoryAddress,
  own: Degradation[],
): Promise<void> {
  try {
    await saveRepositoryAddress(scope, repoUuid, address);
  } catch {
    own.push(storeUnreadable());
  }
}

/**
 * Write down the list of the changed files, when the run may write.
 *
 * The list is what the reading guide is ranked by, and the ranking is
 * deterministic: the guide the app builds without a model is built out of
 * this list. A store that refuses the write is a degradation the run
 * carries.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request is in
 * @param prId the pull request's number
 * @param files the files the pull request changed
 * @param own the degradations the run carries on its own
 */
async function rememberDiffstat(
  scope: WriteScope,
  repoUuid: string,
  prId: number,
  files: readonly ChangedFile[],
  own: Degradation[],
): Promise<void> {
  try {
    await savePrDiffstat(scope, repoUuid, prId, files);
  } catch {
    own.push(storeUnreadable());
  }
}

/**
 * Keep the brief the pull request was opened with, when the run may write.
 *
 * The snapshot is kept by the **first** check that found a brief: it is the
 * brief of the pull request at its open, and a later check does not get to
 * say what it was. A store that refuses the write is a degradation the run
 * carries.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request is in
 * @param prId the pull request's number
 * @param brief the brief the description carried
 * @param own the degradations the run carries on its own
 */
async function rememberBriefAtOpen(
  scope: WriteScope,
  repoUuid: string,
  prId: number,
  brief: PrBrief,
  own: Degradation[],
): Promise<void> {
  try {
    await writeBriefAtOpen(scope, repoUuid, prId, {
      digest: brief.digest ?? criteriaDigest(brief.acceptanceCriteria),
      criteria: [...brief.acceptanceCriteria],
      compiledAt: brief.compiledAt,
    });
  } catch {
    own.push(storeUnreadable());
  }
}

/**
 * Note that a pull request is open, when the run is an event.
 *
 * Only an event may write the index: a panel that renders is not an event.
 * A store that refuses the write is a degradation the run carries — a
 * refused store is `unknown`, never a pass.
 *
 * @param input the pull request, the scope and the moment to judge from
 * @param prId the pull request's number
 * @param now the moment the run judges from
 * @param address where the repository lives, as far as the app knows it
 * @param own the degradations the run carries on its own
 */
async function noteOpenPr(
  input: CheckRunInput,
  prId: number,
  now: number,
  address: RepositoryAddress,
  own: Degradation[],
): Promise<void> {
  if (input.scope.kind !== 'event') return;
  // The uuid is unwrapped once, at the boundary of the handler, so the
  // index and the state are written under the same spelling of the
  // repository.
  try {
    await upsertOpenPr(input.scope, input.pr.repoUuid, prId, now, address);
  } catch {
    // The store refused the write. The pull request is open whatever the
    // store says, and the run says that the app could not write down what
    // it remembers: a refused store is `unknown`, never a pass.
    own.push(storeUnreadable());
  }
}

/**
 * The check that could not be given.
 *
 * @param pr the pull request the check was about
 * @param reason the sentence a person reads
 * @param own the degradations the run carries on its own
 * @returns a run that decided nothing and wrote nothing
 */
function undecided(pr: PrRef, reason: string, own: Degradation[] = []): CheckRun {
  return {
    result: {
      status: null,
      verdict: { pr, checks: [], heuristics: [] },
      written: false,
      degradations: [{ status: 'unknown', reason }, ...own],
    },
    trace: {
      pr,
      status: null,
      degraded: [
        { name: null, reason },
        ...own.map((degradation) => ({ name: null, reason: degradation.reason })),
      ],
      answer: 'none',
    },
  };
}
