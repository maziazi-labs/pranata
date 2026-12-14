/**
 * The bug panel of the Trace module.
 *
 * This module answers one question about a bug in Jira: **who likely owns
 * it.**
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
 * - **The workload.** The work items the owner is carrying, read from the
 *   Teamwork Graph with the Jira REST fallback the client already carries.
 * - **The assignment.** The one click that gives the bug to that owner,
 *   made as the person who pressed it.
 *
 * **The panel names no pull request.** The pull request that caused a bug
 * lives in the **other** app of Pranata — the one that reads Bitbucket — and
 * this app may not read Bitbucket at all. A panel that named a pull request
 * it cannot see would be claiming something it does not know.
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
 * Jira and from the graph.
 */

import {
  assignJiraIssue,
  readIssuesMentioningModule,
  readJiraIssue,
} from '../../api/jira';
import { isAccountNotReadable } from '../../api/permissions';
import type { JiraModuleMention } from '../../api/jira';
import { decideBugOwner, rankOwnerCandidates } from '../../../../../src/core/bugTrace';
import type {
  BugAssignAnswer,
  BugOwnerRead,
  BugOwnerDecision,
  BugTraceAnswer,
  BugTraceView,
  OwnerCandidate,
  WorkloadRead,
} from '../../../../../src/core/bugTrace';
import type { Degradation } from '../../../../../src/core/types';
import { readAssignedWorkItems } from '../../data/twgClient';
import { extractBugScope } from './attribution';
import {
  PANEL_BADGE_NO_OWNER,
  PANEL_BADGE_OWNER_NAMED,
  PANEL_BADGE_UNKNOWN,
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
 * What the panel read about the owner of a bug, and the modules it read.
 */
interface OwnerLookup {
  /** What the read of the owner found. */
  read: BugOwnerRead;
  /** The modules the bug named, as far as they were looked for. */
  modules: string[];
}

/**
 * Reads what the panel shows about a bug.
 *
 * The reads are made in the order they depend on each other: the bug names
 * the modules, the modules name the candidates, and the owner names the
 * workload. The searches of the modules do not depend on one another, so
 * they are asked at once.
 *
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @returns what the panel shows, and what it could not tell
 */
export async function readBugTrace(issueKey: string): Promise<BugTraceAnswer> {
  const owner = await readOwner(issueKey);
  const workload =
    owner.read.kind === 'found' ? await readWorkload(owner.read.owner.accountId) : null;

  const decision = decideBugOwner(owner.read);

  return {
    view: viewOf(issueKey, decision, owner, workload),
    degradations: degradationsOf(owner, workload),
  };
}

/**
 * Assigns a bug to its likely owner.
 *
 * The assignment is made **as the person who is looking**, through the Jira
 * client, and the answer says what happened: the assignment was made, Jira
 * refused it, or Jira could not be reached.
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

  const written = await assignJiraIssue(issueKey, owner.read.owner.accountId);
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
    sentence: assignedSentence(issueKey, owner.read.owner.displayName),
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
    return { read: { kind: 'unavailable', reason }, modules: [] };
  }

  const fields = bug.value.issue.fields ?? {};
  const text = [fields.summary ?? '', fields.description ?? ''].join('\n');
  const scope = extractBugScope(text);
  const modules = scope.modulePrefixes.slice(0, MAX_MODULE_PREFIXES);

  if (modules.length === 0) {
    // The bug names no module, so there is nothing to look for: the reads
    // worked and there is nobody to name.
    return { read: { kind: 'none' }, modules: [] };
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
      };
    }
    mentions.push(...search.value);
  }

  const owner = rankOwnerCandidates(candidatesOf(mentions));
  if (owner === null) {
    // The reads worked and no issue that names the module is assigned to
    // anybody.
    return { read: { kind: 'none' }, modules };
  }

  return { read: { kind: 'found', owner }, modules };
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
 * Reads the workload of the likely owner.
 *
 * The graph is asked first and the Jira REST fallback answers for it when
 * the graph does not — and the answer says which of the two it came from.
 *
 * @param accountId the Atlassian account id of the owner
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
 * What the panel could not tell.
 *
 * @param owner what the read of the owner found
 * @param workload what the read of the workload found, or `null` when there
 *   is no owner to read it for
 * @returns the sentences that name what was missing
 */
function degradationsOf(owner: OwnerLookup, workload: WorkloadRead | null): Degradation[] {
  const degradations: Degradation[] = [];

  if (owner.read.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: owner.read.reason });
  }
  if (workload !== null && workload.kind === 'unavailable') {
    degradations.push({ status: 'unknown', reason: REASON_WORKLOAD_UNREADABLE });
  }
  if (workload !== null && workload.kind === 'found' && workload.source === 'jira-rest') {
    degradations.push({ status: 'unknown', reason: REASON_WORKLOAD_FROM_JIRA });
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
 * @param issueKey the key of the bug, such as `PROJ-114`
 * @param decision what the panel concluded
 * @param owner what the read of the owner found
 * @param workload what the read of the workload found, or `null` when there
 *   is no owner to read it for
 * @returns what the panel shows
 */
function viewOf(
  issueKey: string,
  decision: BugOwnerDecision,
  owner: OwnerLookup,
  workload: WorkloadRead | null,
): BugTraceView {
  return {
    state: decision.state,
    badge: badgeOf(decision),
    headline: headlineOf(decision),
    owner: owner.read.kind === 'found' ? owner.read.owner : null,
    modules: owner.modules,
    workload:
      workload !== null && workload.kind === 'found'
        ? { items: workload.items, source: workload.source, complete: workload.complete }
        : null,
    assignable: decision.assignable,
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
