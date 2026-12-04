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
import { contextDigest, diffHash } from '../../../../../src/core/diffHash';
import { filterCleanDiff } from '../../../../../src/core/filterCleanDiff';
import type { FilteredFile } from '../../../../../src/core/filterCleanDiff';
import { decisionKeywords } from '../../../../../src/core/decisionKeywords';
import { issueKeyIn } from '../../../../../src/core/issueKey';
import { estimateTokens, packContext } from '../../../../../src/core/contextPacker';
import type { PackerFile, PackedContext } from '../../../../../src/core/contextPacker';
import { normalizePath } from '../../../../../src/core/pathOrder';
import { sliceExternalContext, slicedContextText } from '../../../../../src/core/contextSlice';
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
import { rankByRisk } from '../../../../../src/core/riskRank';
import type { BugHistoryEntry, RankedFile } from '../../../../../src/core/riskRank';
import type {
  CheckResult,
  CheckVerdict,
  Degradation,
  HeuristicResult,
  PullRequestStatus,
  PrRef,
} from '../../../../../src/core/types';
import { auditDiff, readCachedAudit } from '../../../../../src/llm/client';
import type { LlmOutcome } from '../../../../../src/llm/client';
import { auditDiffRoom, auditUserMessageBudget, buildAuditPrompt } from '../../../../../src/llm/prompts';
import type { AuditPromptInput, BuiltPrompt, WrittenRule } from '../../../../../src/llm/prompts';
import { cachedAuditParser } from '../../../../../src/llm/schemas';
import type { PrAudit } from '../../../../../src/llm/schemas';
import {
  claimLlmRun,
  completeLlmRun,
  savePrFiles,
  savePrState,
  upsertOpenPr,
} from '../../../../../src/data/kvsStore';
import type { LlmClaim, WriteScope } from '../../../../../src/data/kvsStore';
import { readBugHistory } from '../../../../../src/data/ownershipRepo';
import { toAuditResult } from './audit';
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
 * Runs the check of one pull request.
 *
 * @param input the pull request, the scope and the moment to judge from
 * @returns where the pull request stands, and what the check could not tell
 */
export async function runCheck(input: CheckRunInput): Promise<CheckRunResult> {
  const now = input.now ?? Date.now();
  const prId = input.pr.prId;
  const criteriaFields = input.criteriaFields ?? ACCEPTANCE_CRITERIA_FIELDS;

  // The degradations the run carries **on its own**: the things that
  // happened outside the verdict — a store that refused a write — and the
  // things the audit had no slot for. The verdict keeps one slot per
  // contributor, and a run that had more to say than one slot could hold
  // would lose the rest of it.
  const ownDegradations: Degradation[] = [];

  // The index of the open pull requests is written **first**, and on every
  // event: it says that the pull request is open, and that is true whatever
  // the check finds or fails to find. The Watch module reads it, and a
  // pull request the check could not read is still an open pull request.
  // Only an event may write it: a panel that renders is not an event.
  if (input.scope.kind === 'event') {
    // The uuid is unwrapped once, at the boundary of the handler, so the
    // index and the state are written under the same spelling of the
    // repository.
    try {
      await upsertOpenPr(input.scope, input.pr.repoUuid, prId, now);
    } catch {
      // The store refused the write. The pull request is open whatever the
      // store says, and the run says that the app could not write down what
      // it remembers: a refused store is `unknown`, never a pass.
      ownDegradations.push(storeUnreadable());
    }
  }

  // The repository first: every other read is addressed to it. The spelling
  // of its path is resolved once here, and the reads below carry it.
  const repository = await resolveRepository(input.repository);
  if (!repository.ok) {
    return undecided(input.pr, REASON_REPOSITORY_UNREADABLE, ownDegradations);
  }
  const ref = repository.value;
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

  // Every read that does not depend on another — the changes, the commits,
  // the tree, the ticket, its comments and its links — in **one** batch.
  // The Confluence page is not in it: the page is named by the links, so it
  // can only be read once the links have answered.
  const [diffstat, diff, commits, tree, issue, comments, links] = await Promise.all([
    readPullRequestDiffstat(ref, prId),
    readPullRequestDiff(ref, prId),
    readPullRequestCommits(ref, prId),
    listRepositoryPaths(ref, pull.headCommit),
    issueKey === null ? null : readJiraIssue(issueKey, criteriaFields),
    issueKey === null ? null : readJiraComments(issueKey),
    issueKey === null ? null : readJiraRemoteLinks(issueKey),
  ]);

  if (!diffstat.ok) {
    // Without the list of the changed files nothing can be said about the
    // pull request, and a check that cannot say anything holds nothing.
    return undecided(pr, REASON_CHANGES_UNREADABLE, ownDegradations);
  }

  const changedFiles = diffstat.value.files;
  const changesAreWhole = diffstat.value.complete;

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
        commitTitles: commits.ok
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
      });
      written = state.written;
    } catch {
      // The store refused the write. The check reached its verdict, and the
      // verdict is not in the store: the run says so, and the state the pull
      // request had is still the state it has.
      ownDegradations.push(storeUnreadable());
    }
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
  return {
    status,
    verdict,
    written,
    degradations: [...verdictDegradations(verdict), ...ownDegradations],
  };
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
  if (issueKey === null) {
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
  const issue = input.issue;
  if (issue === null || !issue.ok) {
    return unknownAudit(REASON_TICKET_UNREADABLE);
  }

  // The context the model is asked about has to be **known**. A read that
  // failed, or that came back in part, is a context this app does not know:
  // the model is not asked about it, because the answer would be cached under
  // the digest of a context that is only half there — and the next run would
  // read that answer back as if it were whole. A ticket whose comments could
  // not be read is not a ticket without comments.
  const comments = input.comments;
  if (comments === null || !comments.ok || !comments.value.complete) {
    return unknownAudit(REASON_COMMENTS_UNREADABLE);
  }
  const links = input.links;
  if (links === null || !links.ok || !links.value.complete) {
    return unknownAudit(REASON_LINKS_UNREADABLE);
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
    return unknownAudit(REASON_CRITERIA_UNREADABLE);
  }

  const hash = diffHash(input.filteredDiff.diff);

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
    return unknownAudit(REASON_DECISION_PAGE_UNREADABLE);
  }
  const pageId = pageAnswer.pageId;
  const [page, historyAnswer] = await Promise.all([
    pageId === null ? Promise.resolve(null) : readConfluencePage(pageId),
    // The history is a ranking input and not a check: a history that could
    // not be read leaves the ranking without it, and the ranking is not a
    // check that may fail. It is still said out loud: a run that ranked the
    // files without the history is a run that did not do all it could.
    readBugHistory(input.changedFiles)
      .then((entries) => ({ entries, readable: true }))
      .catch(() => ({ entries: [] as BugHistoryEntry[], readable: false })),
  ]);
  if (page !== null && !page.ok) {
    return unknownAudit(REASON_DECISION_PAGE_UNREADABLE);
  }
  const history = historyAnswer.entries;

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
  const criteria = slice.acceptanceCriteria;
  const writtenRules: WrittenRule[] = slice.confluenceSections.map((section) => ({
    title: section.heading,
    rule: section.body,
  }));

  // The cache is keyed by the diff and the context together, so the digest of
  // the context is computed here, from the slice.
  const digest = contextDigest(slicedContextText(slice));

  const ranked = rankByRisk(
    {
      diffstat: input.diffstat,
      bugHistory: history,
      now: new Date(input.now).toISOString(),
    },
    { criteria },
  );

  const promptInput: AuditPromptInput = {
    issueKey,
    acceptanceCriteria: criteria,
    writtenRules,
    comments: slice.comments,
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
    return unknownAudit(REASON_OUT_OF_BUDGET);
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
    return unknownAudit(REASON_STORE_UNREADABLE);
  }

  if (!claim.allowed && claim.reason !== 'already-audited') {
    // The claim was refused: the burst of pushes holds the run back, or the
    // store could not be read. The run is not spent, and the check says which
    // of the two it was.
    if (claim.reason === 'held') return unknownAudit(REASON_MODEL_HELD);
    return unknownAudit(REASON_STORE_UNREADABLE);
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
      return unknownAudit(REASON_MODEL_UNREACHABLE);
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
    return unknownAudit(answer.reason);
  }

  const result = toAuditResult(answer.value, issueKey);
  const degradations: Degradation[] = [];
  if (!historyAnswer.readable) {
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
  return { result, degradations };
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
 * @param reason the sentence a person reads
 * @returns the contribution of an audit that could not be given
 */
function unknownAudit(reason: string): AuditRun {
  return {
    result: {
      heuristic: 'context-audit',
      outcome: 'unknown',
      findings: [],
      degraded: { status: 'unknown', reason },
    },
    degradations: [],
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
 * The check that could not be given.
 *
 * @param pr the pull request the check was about
 * @param reason the sentence a person reads
 * @param own the degradations the run carries on its own
 * @returns a run that decided nothing and wrote nothing
 */
function undecided(pr: PrRef, reason: string, own: Degradation[] = []): CheckRunResult {
  return {
    status: null,
    verdict: { pr, checks: [], heuristics: [] },
    written: false,
    degradations: [{ status: 'unknown', reason }, ...own],
  };
}
