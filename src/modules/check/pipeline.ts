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
  findConfluencePageIdInRemoteLinks,
  pickAcceptanceCriteriaField,
  readJiraComments,
  readJiraIssue,
  readJiraRemoteLinks,
} from '../../api/jira';
import type { JiraIssueRead, JiraRemoteLink } from '../../api/jira';
import type { JiraCommentPayload } from '../../core/contextSlice';
import type { ApiResult } from '../../api/http';
import { readConfluencePage } from '../../api/confluence';
import { contextDigest, diffHash } from '../../core/diffHash';
import { filterCleanDiff } from '../../core/filterCleanDiff';
import { issueKeyIn } from '../../core/issueKey';
import { packContext } from '../../core/contextPacker';
import type { PackerFile } from '../../core/contextPacker';
import { sliceExternalContext, slicedContextText } from '../../core/contextSlice';
import { classifyChangedFile, evaluateTestEvidence } from '../../core/testEvidence';
import { evaluateMixedIntent } from '../../core/mixedIntentHeuristic';
import { toCheckResult, toHeuristicResult } from '../../core/checkResults';
import { verdictBlocks, verdictFindings, verdictOutcome } from '../../core/checkVerdict';
import { rankByRisk } from '../../core/riskRank';
import type { BugHistoryEntry } from '../../core/riskRank';
import { unwrapUuid } from '../../core/uuid';
import type {
  CheckResult,
  CheckVerdict,
  Degradation,
  HeuristicResult,
  PullRequestStatus,
  PrRef,
} from '../../core/types';
import { auditDiff } from '../../llm/client';
import { auditDiffRoom, buildAuditPrompt } from '../../llm/prompts';
import type { WrittenRule } from '../../llm/prompts';
import {
  claimLlmRun,
  completeLlmRun,
  savePrFiles,
  savePrState,
  upsertOpenPr,
} from '../../data/kvsStore';
import type { WriteScope } from '../../data/kvsStore';
import { readBugHistory } from '../../data/ownershipRepo';
import { toAuditResult } from './audit';
import { REASON_NO_CHANGED_FILES } from '../../llm/reasons';
import {
  REASON_CHANGES_UNREADABLE,
  REASON_DECISION_PAGE_UNREADABLE,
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

  // The repository first: every other read is addressed to it. The spelling
  // of its path is resolved once here, and the reads below carry it.
  const repository = await resolveRepository(input.repository);
  if (!repository.ok) {
    return undecided(input.pr, REASON_REPOSITORY_UNREADABLE);
  }
  const ref = repository.value;
  const repoUuid = unwrapUuid(ref.uuid);
  const pr: PrRef = { repoUuid, prId };

  // The pull request: its title names the ticket, and its head commit is the
  // commit everything else is read at.
  const summary = await readPullRequest(ref, prId);
  if (!summary.ok) {
    return undecided(pr, REASON_PR_UNREADABLE);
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
    return undecided(pr, REASON_CHANGES_UNREADABLE);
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
  const filtered = diff.ok ? filterCleanDiff(diff.value) : null;

  const audit = await runAudit({
    pr,
    scope: input.scope,
    now,
    issueKey,
    criteriaFields,
    issue,
    comments,
    links,
    changedFiles: changedFiles.map((file) => file.path),
    diffstat: changedFiles,
    filteredDiff: filtered === null ? null : { diff: filtered.diff },
  });
  heuristics.push(audit.result);

  const verdict: CheckVerdict = { pr, checks, heuristics };

  // The gate. A deterministic failure holds the pull request; a check that
  // answered and found nothing clears it; anything else decided nothing, and
  // nothing is written. A check that could not answer is never a pass, and it
  // never blocks.
  const blocks = verdictBlocks(verdict);
  const outcome = verdictOutcome(verdict);
  const status: PullRequestStatus | null = blocks
    ? 'NEEDS_FIX'
    : outcome === 'pass'
      ? 'READY_FOR_LEAD'
      : null;

  let written = false;
  if (status !== null) {
    const failures = verdictFindings(verdict).filter((finding) => finding.blocking);
    await savePrState(input.scope, repoUuid, prId, {
      status,
      commitSha: pull.headCommit,
      decidedAt: new Date(now).toISOString(),
      failures: failures.map((finding) => finding.message),
    });
    written = true;
  }

  if (changesAreWhole) {
    // The changed paths are what the Watch module reads, and they are worth
    // knowing even when the check held nothing.
    await savePrFiles(
      input.scope,
      repoUuid,
      prId,
      changedFiles.map((file) => file.path),
    );
  }

  if (input.scope.kind === 'event') {
    // The index of the open pull requests is the Watch module's; only an
    // event may write it, because a panel that renders is not an event.
    await upsertOpenPr(input.scope, repoUuid, prId, now);
  }

  return { status, verdict, written, degradations: audit.degradations };
}

/**
 * The audit of one pull request, and what it could not tell.
 */
interface AuditRun {
  /** The audit as a contribution to the verdict. */
  result: HeuristicResult;
  /** The reasons the audit could not give a full answer. */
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
  /** The paths the pull request changed. */
  changedFiles: readonly string[];
  /** The files the pull request changed, with their churn. */
  diffstat: DiffstatFile[];
  /** The filtered diff, when the diff could be read. */
  filteredDiff: { diff: string } | null;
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
  if (input.filteredDiff === null) {
    // The diff is what the model reads, and the hash of it is what the cache
    // is keyed by. Without it there is nothing to ask about.
    return unknownAudit(REASON_CHANGES_UNREADABLE);
  }
  if (input.changedFiles.length === 0) {
    return unknownAudit(REASON_NO_CHANGED_FILES);
  }
  const issue = input.issue;
  if (issue === null || !issue.ok) {
    return unknownAudit(REASON_TICKET_UNREADABLE);
  }

  const hash = diffHash(input.filteredDiff.diff);

  // The page of the decisions the ticket links to. A ticket that names no
  // page is not a failure: there are no written decisions to check against,
  // and the criteria of the ticket are still checked.
  let page = null;
  const links = input.links;
  if (links !== null && links.ok) {
    const pageId = findConfluencePageIdInRemoteLinks(links.value.links, issue.value.siteHost);
    if (pageId !== null) {
      const read = await readConfluencePage(pageId);
      if (!read.ok) {
        return unknownAudit(REASON_DECISION_PAGE_UNREADABLE);
      }
      page = read.value;
    }
  }

  const comments = input.comments;
  const criteriaField = pickAcceptanceCriteriaField(
    issue.value.issue,
    input.criteriaFields,
  );
  const slice = sliceExternalContext(
    {
      jiraIssue: issue.value.issue,
      jiraComments: comments !== null && comments.ok ? comments.value.comments : null,
      confluencePage: page,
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

  // The history of the bugs is what the ranking reads. It is a ranking
  // input and not a check: a history that could not be read leaves the
  // ranking without it, and the ranking is not a check that may fail.
  let history: BugHistoryEntry[];
  try {
    history = await readBugHistory(input.changedFiles);
  } catch {
    history = [];
  }

  const ranked = rankByRisk(
    {
      diffstat: input.diffstat,
      bugHistory: history,
      now: new Date(input.now).toISOString(),
    },
    { criteria },
  );

  const promptInput = {
    issueKey,
    acceptanceCriteria: criteria,
    writtenRules,
    changedFiles: [...input.changedFiles],
    packedDiff: '',
    packedNote: null,
  };

  // The diff is packed into the room that is left in the budget of the call.
  const packed = packContext({
    files: packerFiles(input.filteredDiff.diff),
    diffstat: input.diffstat,
    ranked,
    budget: auditDiffRoom(promptInput),
  });

  const prompt = buildAuditPrompt({
    ...promptInput,
    packedDiff: packed.text,
    packedNote: packed.note,
  });

  // The claim: the burst of pushes must not spend a credit on every push.
  const claim = await claimLlmRun(input.scope, {
    repoUuid: input.pr.repoUuid,
    prId: input.pr.prId,
    now: input.now,
    diffHash: hash,
    contextDigest: digest,
  });

  if (!claim.allowed && claim.reason !== 'already-audited') {
    // The claim was refused: the burst of pushes holds the run back, or the
    // store could not be read. The run is not spent, and the check says which
    // of the two it was.
    if (claim.reason === 'held') return unknownAudit(REASON_MODEL_HELD);
    return unknownAudit(REASON_STORE_UNREADABLE);
  }

  const answer = await auditDiff({
    diffHash: hash,
    contextDigest: digest,
    changedFiles: [...input.changedFiles],
    prompt,
    scope: input.scope,
  });

  if (claim.allowed) {
    // The claim is released only when this run took it. A run that answered
    // from the cache took no claim, and releasing one it does not hold would
    // let a second run start while the first one is still asking the model.
    await completeLlmRun(input.scope, input.pr.repoUuid, input.pr.prId);
  }

  if (answer.kind !== 'answered') {
    // The reasoning layer has a sentence for every way a run can end, and it
    // is the one a person reads.
    return unknownAudit(answer.reason);
  }

  return { result: toAuditResult(answer.value, issueKey), degradations: [] };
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
    degradations: [{ status: 'unknown', reason }],
  };
}

/**
 * The check that could not be given.
 *
 * @param pr the pull request the check was about
 * @param reason the sentence a person reads
 * @returns a run that decided nothing and wrote nothing
 */
function undecided(pr: PrRef, reason: string): CheckRunResult {
  return {
    status: null,
    verdict: { pr, checks: [], heuristics: [] },
    written: false,
    degradations: [{ status: 'unknown', reason }],
  };
}

/**
 * The files of the diff, with the lines of each one.
 *
 * The packer writes the header of a file itself, so only the content of the
 * diff is handed over.
 *
 * @param diff the filtered diff
 * @returns the files of the diff, with their lines
 */
function packerFiles(diff: string): PackerFile[] {
  const files: PackerFile[] = [];
  let path: string | null = null;
  let lines: string[] = [];

  const close = (): void => {
    if (path !== null) files.push({ path, lines });
    path = null;
    lines = [];
  };

  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header !== null) {
      close();
      path = header[2] ?? header[1] ?? null;
      continue;
    }
    if (path === null) continue;
    if (line.startsWith('--- ') || line.startsWith('+++ ')) continue;
    lines.push(line);
  }
  close();

  return files;
}
