/**
 * The bug panel of the Trace module.
 *
 * This module answers two questions about a bug in Jira: **who likely owns
 * it**, and **which pull request it came from**.
 *
 * - **The modules.** The bug names the files it is about, and the files
 *   name the modules around them — `src/core` and the like. The scope is
 *   read by the helper of the attribution, so there is one path parser and
 *   not two.
 * - **The candidates.** The candidates are the **assignees of the Jira
 *   issues that mention those modules**: the people who carry the issues
 *   about the module the bug names. The search is a phrase search over the
 *   text of Jira, and it runs as the person who is looking. The modules are
 *   bounded to three, and the searches of the modules are independent of one
 *   another, so they are asked at once.
 * - **The owner.** The candidate who carries the most of those issues is
 *   the likely owner. The ranking is deterministic — most mentions, then
 *   the most recent mention, then the account id — so the same issues
 *   always name the same person.
 * - **The triage.** The three best candidates are kept, and the workload of
 *   each of them is read from the Teamwork Graph **in parallel**: the
 *   triage is about capacity, and a person who already carries more work
 *   than the panel recommends adding to is not the one the bug goes to.
 * - **The attribution.** When this app traced the bug to a pull request, the
 *   panel says so: the attribution is a decision this app wrote into **its
 *   own** database, and the panel reads it back from there.
 *
 * **The panel reads no pull request of the other app.** The pull request
 * app of Pranata may not be read from here at all, and a panel that named a
 * pull request it has not seen would be claiming something it does not
 * know. The one pull request the panel names is the one this app traced the
 * bug to.
 *
 * **The rules are the core's (`src/core/bugTrace.ts`) and the sentences are
 * this module's (`./reasons.ts`).**
 *
 * **The failures are held here, and not by the resolver.** A Jira that said
 * no is an owner the app does not know, and a graph that said no is a
 * workload the app does not know — and neither of them is a crash of the
 * panel. The resolver holds no catch of its own, and neither does this
 * module's callers.
 *
 * **The graph runs as the person who is looking.** The Teamwork Graph only
 * ever runs as the user, and this module is only ever reached from a panel
 * a developer is looking at — never from a trigger.
 *
 * **This path calls no model at all.** There is no prompt here, no cache to
 * keep, and no credit is spent: every answer of this panel is read from
 * Jira, from the graph and from the database of this app.
 */

import {
  assignJiraIssue,
  readIssuesMentioningModule,
  readJiraIssue,
} from '../../api/jira';
import { isAccountNotReadable } from '../../api/permissions';
import type { JiraModuleMention } from '../../api/jira';
import {
  MAX_TRIAGE_CANDIDATES,
  OVERLOAD_THRESHOLD,
  activeCountOf,
  decideBugOwner,
  decideTriage,
  pullRequestNumberOf,
  rankOwnerCandidatesTop,
} from '../../../../../src/core/bugTrace';
import type {
  BugAssignAnswer,
  BugAttributionView,
  BugOwnerRead,
  BugOwnerDecision,
  BugTraceAnswer,
  BugTraceView,
  CandidateWorkload,
  OwnerCandidate,
  RankedOwner,
  TriageCandidateView,
  TriageRecommendation,
  WorkloadRead,
} from '../../../../../src/core/bugTrace';
import type { Degradation } from '../../../../../src/core/types';
import {
  readBugAttribution,
  readBugHistory,
  readOwnershipByPrKey,
  readOwnershipFilesByPrKey,
} from '../../../../../src/data/ownershipRepo';
import { readAssignedWorkItems } from '../../data/twgClient';
import { extractBugScope } from './attribution';
import {
  PANEL_BADGE_NO_OWNER,
  PANEL_BADGE_OWNER_NAMED,
  PANEL_BADGE_UNKNOWN,
  REASON_ATTRIBUTION_UNREADABLE,
  REASON_ISSUE_NOT_READABLE,
  REASON_ISSUE_UNREADABLE,
  REASON_MODULE_SEARCH_NOT_READABLE,
  REASON_MODULE_SEARCH_UNREADABLE,
  REASON_PANEL_NO_OWNER,
  REASON_PANEL_OWNER_NAMED,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_WORKLOAD_FROM_JIRA,
  REASON_WORKLOAD_UNREADABLE,
  assignRefusedSentence,
  assignUnavailableSentence,
  assignWithoutOwnerSentence,
  assignedSentence,
} from './reasons';

/**
 * How many modules of a bug are looked for.
 *
 * The bug may name many files, and every module of them is another search.
 * The bound keeps the read of one panel bounded, and the modules are taken
 * in the order the report names them.
 */
const MAX_MODULE_PREFIXES = 3;

/**
 * How many files of a pull request are named by the card of the attribution.
 */
const MAX_ATTRIBUTION_FILES = 10;

/**
 * What the panel read about the owner of a bug, and the modules it read.
 */
interface OwnerLookup {
  /** What the read of the owner found. */
  read: BugOwnerRead;
  /** The modules the bug named, as far as they were looked for. */
  modules: string[];
  /** The candidates of the triage, best first. */
  candidates: RankedOwner[];
  /** The files the bug names, as the report spells them. */
  paths: string[];
}

/**
 * Reads what the panel shows about a bug.
 *
 * The reads are made in the order they depend on each other: the bug names
 * the modules, the modules name the candidates, and the candidates name the
 * workloads. The searches of the modules do not depend on one another, so
 * they are asked at once — and the workloads of the candidates do not depend
 * on one another either, so they are asked at once as well.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the panel shows, and what it could not tell
 */
export async function readBugTrace(issueKey: string): Promise<BugTraceAnswer> {
  const owner = await readOwner(issueKey);
  const loads = await readWorkloads(owner.candidates);
  const triage = decideTriage(loads);

  // The attribution is read out of the database of this app, and it does
  // not depend on the owner: a bug that was traced carries its trace
  // whether or not an owner could be named for it.
  const attribution = await readAttribution(issueKey, owner.paths);

  const decision = decideBugOwner(owner.read);

  return {
    view: viewOf(issueKey, decision, owner, loads, triage, attribution),
    degradations: degradationsOf(owner, loads, attribution),
  };
}

/**
 * Assigns a bug to the person the panel recommends.
 *
 * The assignment is made **as the person who is looking**, through the Jira
 * client, and the answer says what happened: the assignment was made, Jira
 * refused it, or Jira could not be reached.
 *
 * The person the bug is given to is the one the **recommendation** names,
 * and not necessarily the likely owner: a likely owner that already carries
 * more than the threshold is not given one more bug, and the panel says so
 * before the button is pressed.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the assignment did
 */
export async function assignBugToAuthor(issueKey: string): Promise<BugAssignAnswer> {
  const owner = await readOwner(issueKey);
  if (owner.read.kind !== 'found') {
    // There is nobody to assign the bug to — and Jira never refused
    // anything.
    return {
      result: 'refused',
      sentence: assignWithoutOwnerSentence(issueKey),
      issueKey,
    };
  }

  const loads = await readWorkloads(owner.candidates);
  const recommended = decideTriage(loads).recommended;
  if (recommended === null) {
    return {
      result: 'refused',
      sentence: assignWithoutOwnerSentence(issueKey),
      issueKey,
    };
  }

  const written = await assignJiraIssue(issueKey, recommended.accountId);
  if (!written.ok) {
    console.warn(`pranata: ${issueKey} could not be assigned: ${written.failure.code}`);
    return {
      result: written.failure.code === 'unreachable' ? 'unavailable' : 'refused',
      sentence:
        written.failure.code === 'unreachable'
          ? assignUnavailableSentence(issueKey)
          : assignRefusedSentence(issueKey),
      issueKey,
    };
  }

  return {
    result: 'assigned',
    sentence: assignedSentence(issueKey, recommended.displayName),
    issueKey,
  };
}

/**
 * Reads the likely owner of a bug.
 *
 * The bug is read first: its own text names the modules, and the modules
 * name the candidates. A bug that could not be read is an owner the app
 * does not know. A module search that could not be read is one as well: the
 * app may not name an owner while it does not know whether the owner it
 * found is the owner that carries the most.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the read found, and the modules it looked for
 */
async function readOwner(issueKey: string): Promise<OwnerLookup> {
  const bug = await readJiraIssue(issueKey);
  if (!bug.ok) {
    console.warn(`pranata: ${issueKey} could not be read: ${bug.failure.code}`);
    // The read runs as the person who is looking, so a refusal is a ticket
    // this account may not read — and the panel says that, rather than that
    // the bug could not be read at all. A bug that is not there and a bug
    // that may not be read look the same from the outside, and both are
    // told the same way.
    const reason = isAccountNotReadable(bug.failure)
      ? REASON_ISSUE_NOT_READABLE
      : REASON_ISSUE_UNREADABLE;
    return { read: { kind: 'unavailable', reason }, modules: [], candidates: [], paths: [] };
  }

  const fields = bug.value.issue.fields ?? {};
  const text = [fields.summary ?? '', fields.description ?? ''].join('\n');
  const scope = extractBugScope(text);
  const modules = scope.modulePrefixes.slice(0, MAX_MODULE_PREFIXES);

  if (modules.length === 0) {
    // The bug names no module, so there is nothing to look for: the reads
    // worked and there is nobody to name.
    return { read: { kind: 'none' }, modules: [], candidates: [], paths: scope.paths };
  }

  const searches = await Promise.all(
    // The bug itself is left out of the search: it names the module and it
    // is assigned to whoever reported it, so counting it would make the
    // reporter the likely owner of their own bug.
    modules.map((module) => readIssuesMentioningModule(module, issueKey)),
  );

  const mentions: JiraModuleMention[] = [];
  for (const [index, search] of searches.entries()) {
    if (!search.ok) {
      const module = modules[index] ?? '';
      console.warn(
        `pranata: the issues that mention ${module} could not be read: ${search.failure.code}`,
      );
      return {
        // The search is made as the person who is looking, so a refusal is
        // about that account — and the panel says that, rather than that the
        // issues could not be read at all.
        read: {
          kind: 'unavailable',
          reason: isAccountNotReadable(search.failure)
            ? REASON_MODULE_SEARCH_NOT_READABLE
            : REASON_MODULE_SEARCH_UNREADABLE,
        },
        modules,
        candidates: [],
        paths: scope.paths,
      };
    }
    mentions.push(...search.value);
  }

  const candidates = rankOwnerCandidatesTop(candidatesOf(mentions), MAX_TRIAGE_CANDIDATES);
  const best = candidates[0];
  if (best === undefined) {
    // The reads worked and no issue that names the module is assigned to
    // anybody.
    return { read: { kind: 'none' }, modules, candidates: [], paths: scope.paths };
  }

  return {
    read: { kind: 'found', owner: { accountId: best.accountId, displayName: best.displayName } },
    modules,
    candidates,
    paths: scope.paths,
  };
}

/**
 * The candidates the mentions name.
 *
 * One person is one candidate, however many of the matching issues are
 * assigned to them: the mentions are counted, and the moment of the most
 * recent of them is kept.
 *
 * @param mentions the issues that mention the modules
 * @returns the candidates, one per person
 */
function candidatesOf(mentions: readonly JiraModuleMention[]): OwnerCandidate[] {
  const candidates = new Map<string, OwnerCandidate>();

  for (const mention of mentions) {
    const known = candidates.get(mention.accountId);
    if (known === undefined) {
      candidates.set(mention.accountId, {
        accountId: mention.accountId,
        displayName: mention.displayName,
        mentions: 1,
        latest: mention.updated,
      });
      continue;
    }

    known.mentions += 1;
    if (laterThan(mention.updated, known.latest)) known.latest = mention.updated;
    if (known.displayName === null && mention.displayName !== null) {
      known.displayName = mention.displayName;
    }
  }

  return [...candidates.values()];
}

/**
 * Whether one moment is later than another.
 *
 * A moment the platform did not write in a shape this can read is never
 * later than a moment that is known.
 *
 * @param candidate the moment to judge
 * @param known the moment to beat
 * @returns whether the candidate is later
 */
function laterThan(candidate: string, known: string): boolean {
  const candidateTime = Date.parse(candidate);
  const knownTime = Date.parse(known);
  if (Number.isNaN(candidateTime)) return false;
  if (Number.isNaN(knownTime)) return true;
  return candidateTime > knownTime;
}

/**
 * Reads the workload of every candidate of the triage.
 *
 * The graph is asked first and the Jira REST fallback answers for it when
 * the graph does not — and the answer says which of the two it came from.
 * The workloads do not depend on one another, so they are asked at once.
 *
 * @param candidates the candidates of the triage, best first
 * @returns what was read for each of them
 */
async function readWorkloads(candidates: readonly RankedOwner[]): Promise<CandidateWorkload[]> {
  return await Promise.all(
    candidates.map(async (owner) => ({
      owner,
      workload: await readWorkload(owner.accountId),
    })),
  );
}

/**
 * Reads the workload of one candidate.
 *
 * @param accountId the Atlassian account id of the candidate
 * @returns what the read found
 */
async function readWorkload(accountId: string): Promise<WorkloadRead> {
  const outcome = await readAssignedWorkItems({ accountId });
  if (!outcome.ok || outcome.value === null) {
    console.warn(
      `pranata: the workload could not be read: ${outcome.failure?.code ?? 'unknown'}`,
    );
    return { kind: 'unavailable', reason: outcome.failure?.reason ?? REASON_WORKLOAD_UNREADABLE };
  }

  return {
    kind: 'found',
    items: outcome.value,
    source: outcome.source === 'teamwork-graph' ? 'teamwork-graph' : 'jira-rest',
    complete: outcome.complete,
  };
}

/**
 * What the attribution of the bug holds.
 */
interface AttributionLookup {
  /** The pull request the bug was attributed to, when there is one. */
  view: BugAttributionView | null;
  /** Whether the attribution could be read at all. */
  readable: boolean;
}

/**
 * Reads the attribution of a bug out of the database of this app.
 *
 * The attribution is a decision this app made when the bug was created, and
 * it was written into this app's own database: the panel reads it back from
 * there. A bug that was never traced has no attribution, and the panel
 * shows the owner without a card of a pull request.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @param paths the files the bug names
 * @returns the attribution, and whether it could be read
 */
async function readAttribution(
  issueKey: string,
  paths: readonly string[],
): Promise<AttributionLookup> {
  let record;
  try {
    record = await readBugAttribution(issueKey);
  } catch (error) {
    console.warn(
      `pranata: the attribution of ${issueKey} could not be read: ${messageOf(error)}`,
    );
    return { view: null, readable: false };
  }

  if (record === null) {
    // The bug was never traced to a pull request. That is not a failure: the
    // panel shows the owner, and no card of a pull request.
    return { view: null, readable: true };
  }

  return {
    view: {
      prKey: record.prKey,
      prNumber: pullRequestNumberOf(record.prKey),
      occurredAt: record.occurredAt,
      source: record.source,
      summary: await readSummaryOf(record.prKey),
      files: await readFilesOf(record.prKey),
      priorBugCount: await readPriorBugCount(paths),
    },
    readable: true,
  };
}

/**
 * The files one pull request changed.
 *
 * The files are the ones this app wrote down when the trail of the pull
 * request was carried into the ticket. A pull request whose files this app
 * does not know has no file to name, and the card says nothing about them.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns the paths of the files
 */
async function readFilesOf(prKey: string): Promise<string[]> {
  try {
    return await readOwnershipFilesByPrKey(prKey, MAX_ATTRIBUTION_FILES);
  } catch (error) {
    console.warn(`pranata: the files of ${prKey} could not be read: ${messageOf(error)}`);
    return [];
  }
}

/**
 * What one pull request was about.
 *
 * @param prKey the pull request, as `{repoUuid}:{prId}`
 * @returns the title of the pull request, when this app knows it
 */
async function readSummaryOf(prKey: string): Promise<string | null> {
  try {
    const ownership = await readOwnershipByPrKey(prKey);
    if (ownership === null) return null;
    const summary = ownership.summary.trim();
    return summary.length === 0 ? null : summary;
  } catch (error) {
    console.warn(`pranata: the summary of ${prKey} could not be read: ${messageOf(error)}`);
    return null;
  }
}

/**
 * How many bugs the files of the bug had already carried.
 *
 * The number is the **highest** count of the files, not the sum of them: one
 * bug that touched two files is written in two rows, and a sum would count
 * it twice.
 *
 * A history that could not be read, and a history that holds no row for the
 * files, are both `null`: the app read no count at all.
 *
 * @param paths the files the bug names
 * @returns the number of bugs the files had carried, or `null` when it is not known
 */
async function readPriorBugCount(paths: readonly string[]): Promise<number | null> {
  if (paths.length === 0) return null;
  try {
    const entries = await readBugHistory(paths);
    if (entries.length === 0) return null;
    let highest = 0;
    for (const entry of entries) {
      if (entry.bugCount > highest) highest = entry.bugCount;
    }
    return highest;
  } catch (error) {
    console.warn(`pranata: the bug history could not be read: ${messageOf(error)}`);
    return null;
  }
}

/**
 * What the panel could not tell.
 *
 * @param owner what the read of the owner found
 * @param loads what was read for each of the candidates
 * @param attribution what the read of the attribution found
 * @returns the sentences that name what was missing
 */
function degradationsOf(
  owner: OwnerLookup,
  loads: readonly CandidateWorkload[],
  attribution: AttributionLookup,
): Degradation[] {
  const degradations: Degradation[] = [];

  if (owner.read.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: owner.read.reason });
  }
  const first = loads[0];
  if (first !== undefined && first.workload.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: REASON_WORKLOAD_UNREADABLE });
  }
  if (first !== undefined && first.workload.kind === 'found' && first.workload.source === 'jira-rest') {
    degradations.push({ status: 'unknown', reason: REASON_WORKLOAD_FROM_JIRA });
  }
  if (!attribution.readable) {
    degradations.push({ status: 'unknown', reason: REASON_ATTRIBUTION_UNREADABLE });
  }

  return degradations;
}

/**
 * What the panel shows.
 *
 * The rules are the core's, and the sentences are the module's: the badge
 * says what was found about the bug, and the headline says it in a
 * sentence a person reads.
 *
 * @param issueKey the key of the bug
 * @param decision what the panel concluded
 * @param owner what the read of the owner found
 * @param loads what was read for each of the candidates
 * @param triage what the triage concluded
 * @param attribution what the read of the attribution found
 * @returns what the panel shows
 */
function viewOf(
  issueKey: string,
  decision: BugOwnerDecision,
  owner: OwnerLookup,
  loads: readonly CandidateWorkload[],
  triage: ReturnType<typeof decideTriage>,
  attribution: AttributionLookup,
): BugTraceView {
  const candidates: TriageCandidateView[] = loads.map((load) => {
    const count = activeCountOf(load.workload);
    return {
      owner: load.owner,
      workload:
        load.workload.kind === 'found'
          ? { items: load.workload.items, source: load.workload.source, complete: load.workload.complete }
          : null,
      activeCount: count,
      overloaded: count !== null && count >= OVERLOAD_THRESHOLD,
    };
  });

  const recommendation: TriageRecommendation | null =
    triage.recommended === null
      ? null
      : {
          owner: triage.recommended,
          reason: triage.reason,
          activeCount: triage.activeCount,
        };

  const first = loads[0];

  return {
    state: decision.state,
    badge: badgeOf(decision),
    headline: headlineOf(decision),
    owner: owner.read.kind === 'found' ? owner.read.owner : null,
    modules: owner.modules,
    workload:
      first !== undefined && first.workload.kind === 'found'
        ? {
            items: first.workload.items,
            source: first.workload.source,
            complete: first.workload.complete,
          }
        : null,
    attribution: attribution.view,
    candidates,
    recommendation,
    assignable: decision.assignable && recommendation !== null,
    issueKey,
  };
}

/**
 * The badge that says what the panel found about the bug.
 *
 * @param decision what the panel concluded
 * @returns the badge
 */
function badgeOf(decision: BugOwnerDecision): string {
  switch (decision.state) {
    case 'named':
      return PANEL_BADGE_OWNER_NAMED;
    case 'none':
      return PANEL_BADGE_NO_OWNER;
    case 'unknown':
      return PANEL_BADGE_UNKNOWN;
    default:
      return assertNever(decision.state);
  }
}

/**
 * The sentence that says what the panel found about the bug.
 *
 * @param decision what the panel concluded
 * @returns the headline
 */
function headlineOf(decision: BugOwnerDecision): string {
  switch (decision.state) {
    case 'named':
      return REASON_PANEL_OWNER_NAMED;
    case 'none':
      return REASON_PANEL_NO_OWNER;
    case 'unknown':
      return REASON_PANEL_STATE_UNREADABLE;
    default:
      return assertNever(decision.state);
  }
}

/**
 * The proof that a state without a rule is a mistake.
 *
 * @param value the state the switch did not name
 * @returns nothing — it never returns
 */
function assertNever(value: never): never {
  throw new Error(`pranata: the bug panel does not know the state ${String(value)}`);
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}
