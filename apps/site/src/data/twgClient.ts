/**
 * The Teamwork Graph boundary of Pranata.
 *
 * Teamwork Graph is the richest source of Jira context this app can reach,
 * and it answers as the **person who is looking**: `requestTeamworkGraph`
 * exists on `asUser()` only, and a trigger has no person to answer as. This
 * client therefore may not be reached from a trigger — the guard in
 * `src/data/twgClient.test.ts` reads the sources of the modules and fails
 * when one of them imports it.
 *
 * The rules of this module:
 *
 * - **Nothing throws.** Every way a read can fail is a value: a failure with
 *   a code, a status and a sentence a person reads. A thrown error at a
 *   boundary is a stack trace in a panel.
 * - **The graph runs as the user, always.** The Jira REST fallback runs as
 *   the caller says, because a caller that runs in a surface where there is
 *   a person may ask for the user, and a caller that runs where there is
 *   none may ask for the app.
 * - **Untrusted text never reaches the query.** The account id and the team
 *   id are validated first, and then handed to the graph as GraphQL
 *   **variables**: only validated text is ever written into a query.
 * - **The answer is checked, not believed.** A 200 that carries a non-empty
 *   `errors` array, or no `data` object, is a failure — not an empty list.
 * - **Jira REST is the fallback.** A denial, a GraphQL error, an unreadable
 *   body or a call that never arrived all send the read to Jira REST, and
 *   the answer then names where it came from.
 * - **A failure is never an empty list.** "There is none" and "it could not
 *   be read" are two different things, and the caller has to tell them
 *   apart.
 * - **Every read is bounded.** At most 25 entries, the most a curated field
 *   takes, on both sides of the fallback.
 */

import api, { route } from '@forge/api';
import type { APIResponse, Route } from '@forge/api';

import { failureOfStatus, isRecord, readArray, readNumber, readRecord, readString } from '../../../../src/api/http';
import type { ApiFailureCode } from '../../../../src/api/http';
import type { Degradation } from '../../../../src/core/types';

/**
 * How many entries one read may return.
 *
 * The curated fields of the graph take 25 entries at most, so a read that
 * asks for more is asking for something the graph does not give. The bound
 * is the same on both sides of the fallback: a fallback that answered more
 * than the graph would have is a list that was cut short, and the read says
 * so rather than pretending the list is the whole truth.
 */
export const MAX_ENTRIES = 25;

/**
 * The operation the assigned-work-items read runs under.
 *
 * Every operation this app runs under the graph carries the `pranata_`
 * prefix, so that the answers of the platform can be told apart from the
 * answers of anything else that runs there.
 */
export const ASSIGNED_WORK_ITEMS_OPERATION = 'pranata_assignedWorkItems';

/**
 * The operation the team-members read runs under.
 *
 * The prefix is the same rule as for the work items: the name of the
 * operation is part of the contract of the app, and not a detail of a call.
 */
export const TEAM_MEMBERS_OPERATION = 'pranata_teamMembers';

/**
 * The curated root field that holds the work items a user is assigned.
 *
 * It is a curated field of the graph and not a direct object fetch: the live
 * schema has no `jiraWorkItem` at the root of a query, which was measured on
 * 2026-11-30.
 */
const ASSIGNED_WORK_ITEMS_FIELD = 'atlassianUserAssignedJiraWorkItems';

/**
 * The curated root field that holds the members of a team.
 *
 * The catalogue says only that it holds "the users belonging to the team".
 */
const TEAM_MEMBERS_FIELD = 'atlassianTeamMembers';

/** Where a value came from. */
export type TwgSource =
  /** The Teamwork Graph answered. */
  | 'teamwork-graph'
  /** The graph did not answer, and Jira REST answered instead. */
  | 'jira-rest';

/** How a call runs: as the person who is looking, or as the app itself. */
export type TwgRunner =
  /** As the user — the only runner the Teamwork Graph knows. */
  | 'user'
  /** As the app — what a trigger may use, and what a trigger must use. */
  | 'app';

/** Why a read of the graph, or of its fallback, did not produce a value. */
export interface TwgFailure {
  /**
   * What happened, in a shape a caller can branch on.
   *
   * The vocabulary is the one of `src/api/http.ts`, so a caller that reads
   * Jira elsewhere in the app reads this the same way.
   */
  code: ApiFailureCode;
  /** The status the platform answered with, when it answered at all. */
  status: number | null;
  /** The sentence a person reads, naming what happened. */
  reason: string;
}

/** What a read of the graph, or of its fallback, produced. */
export interface TwgOutcome<T> {
  /**
   * Whether a value was produced.
   *
   * A failure is never a value: `ok` is false and `value` is `null` when
   * nothing could be read.
   */
  ok: boolean;
  /** The value, or `null` when there is none. */
  value: T | null;
  /**
   * Where the value came from.
   *
   * `null` when there is no value at all — nothing was read, so nothing
   * came from anywhere. The source is the indicator of the degradation: a
   * value that came from Jira REST says so, and the caller may say that the
   * graph was not available.
   */
  source: TwgSource | null;
  /** Why there is no value, or `null` when there is one. */
  failure: TwgFailure | null;
  /**
   * Whether every entry of the value could be read.
   *
   * A list that is a part of one is not the whole list: an entry that could
   * not be read was left out, and an entry that was never asked for may
   * still be there. A caller that got a part of a list may not say that
   * there is none.
   */
  complete: boolean;
  /** What did not happen, in the vocabulary of the degradations. */
  degradations: Degradation[];
}

/** One Jira work item that is assigned to a person. */
export interface WorkloadItem {
  /** The key of the work item, such as `PROJ-114`. */
  key: string;
  /** What the work item is about. */
  summary: string;
  /** The address of the work item, when the answer carried one. */
  webUrl: string | null;
}

/** One member of a team. */
export interface TeamMember {
  /** The account id of the member — how Jira names the person. */
  accountId: string;
  /** The name the person is shown under. */
  displayName: string;
}

/** What the assigned-work-items read needs. */
export interface AssignedWorkItemsInput {
  /** The person whose workload is read, as an Atlassian account id. */
  accountId: string;
  /** How the Jira REST fallback runs when the graph does not answer. */
  fallbackRunner: TwgRunner;
  /** How many entries the read asks for. Bounded at 25. */
  first?: number | undefined;
}

/** What the team-members read needs. */
export interface TeamMembersInput {
  /** The id the graph names the team by — the object id of the team. */
  teamId: string;
  /** The name Jira names the group by — the fallback needs it. */
  teamName: string;
  /** How the Jira REST fallback runs when the graph does not answer. */
  fallbackRunner: TwgRunner;
}

/**
 * The graph's answer, or the reason there is none.
 *
 * A graph that answered 200 with a non-empty `errors` array did not answer:
 * the answer is a failure, and the reason names the first error the graph
 * gave.
 */
type GraphAnswer =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; failure: TwgFailure };

/**
 * A connection of the graph, read as a list of entries.
 *
 * The connection is a Relay connection: `edges { node { … } }` and a
 * `pageInfo`. The `pageInfo` says whether there is more, and a list that
 * knows there is more is a part of a list.
 */
type GraphConnection =
  | { ok: true; edges: unknown[]; hasNextPage: boolean }
  | { ok: false; failure: TwgFailure };

/**
 * Reads the work items assigned to a person.
 *
 * The graph is asked first, and Jira REST is asked when the graph does not
 * answer. The answer names where it came from, so a caller may say that the
 * graph was not available rather than that the person has no work.
 *
 * An empty list is an answer: the person has nothing assigned. A failure is
 * not an empty list, and the two are never confused here.
 *
 * @param input the person to read, and how the fallback runs
 * @returns the work items, or the reason there are none
 */
export async function readAssignedWorkItems(
  input: AssignedWorkItemsInput,
): Promise<TwgOutcome<WorkloadItem[]>> {
  const accountId = safeAccountId(input.accountId);
  if (accountId === null) {
    return failed<WorkloadItem[]>(
      'refused',
      null,
      'The account id is not one this client will ask the graph about.',
    );
  }
  const first = boundedCount(input.first);

  const graph = await readGraph(
    assignedWorkItemsQuery(first),
    { userId: `ari:cloud:identity::user/${accountId}` },
    ASSIGNED_WORK_ITEMS_OPERATION,
  );

  let graphFailure: TwgFailure;
  if (graph.ok) {
    const connection = readConnection(graph.data, ASSIGNED_WORK_ITEMS_FIELD);
    if (connection.ok) {
      const items: WorkloadItem[] = [];
      let dropped = 0;
      for (const edge of connection.edges) {
        const item = readWorkloadItem(edge);
        if (item === null) {
          // An entry that cannot be read is an entry that is not known to be
          // there: it is left out, and the list says that it is a part of
          // one.
          dropped += 1;
          continue;
        }
        items.push(item);
      }
      return {
        ok: true,
        value: items,
        source: 'teamwork-graph',
        failure: null,
        complete: dropped === 0 && !connection.hasNextPage,
        degradations: listDegradations(dropped, connection.hasNextPage),
      };
    }
    graphFailure = connection.failure;
  } else {
    graphFailure = graph.failure;
  }

  const fallback = await readWorkloadFromJira(input.fallbackRunner, accountId, first);
  if (fallback.ok) {
    return {
      ok: true,
      value: fallback.value,
      source: 'jira-rest',
      failure: null,
      complete: fallback.complete,
      degradations: [
        {
          status: 'unknown',
          reason: `${graphFailure.reason} The workload comes from Jira REST instead.`,
        },
      ],
    };
  }

  return failed<WorkloadItem[]>(
    fallback.failure.code,
    fallback.failure.status,
    `${graphFailure.reason} ${fallback.failure.reason}`,
  );
}

/**
 * Reads the members of a team.
 *
 * The graph is asked first, and Jira REST is asked when the graph does not
 * answer. The team name is what Jira names the group by, so it is needed
 * even when the graph answers.
 *
 * @param input the team to read, and how the fallback runs
 * @returns the members, or the reason there are none
 */
export async function readTeamMembers(input: TeamMembersInput): Promise<TwgOutcome<TeamMember[]>> {
  const teamId = safeTeamId(input.teamId);
  if (teamId === null) {
    return failed<TeamMember[]>(
      'refused',
      null,
      'The team id is not one this client will ask the graph about.',
    );
  }
  const teamName = safeTeamName(input.teamName);
  if (teamName === null) {
    return failed<TeamMember[]>(
      'refused',
      null,
      'The team name is not one this client will ask Jira about.',
    );
  }
  const first = MAX_ENTRIES;

  const graph = await readGraph(
    teamMembersQuery(first),
    { teamAri: `ari:cloud:identity::team/${teamId}` },
    TEAM_MEMBERS_OPERATION,
  );

  let graphFailure: TwgFailure;
  if (graph.ok) {
    const connection = readConnection(graph.data, TEAM_MEMBERS_FIELD);
    if (connection.ok) {
      const members: TeamMember[] = [];
      let dropped = 0;
      for (const edge of connection.edges) {
        const member = readTeamMember(edge);
        if (member === null) {
          dropped += 1;
          continue;
        }
        members.push(member);
      }
      return {
        ok: true,
        value: members,
        source: 'teamwork-graph',
        failure: null,
        complete: dropped === 0 && !connection.hasNextPage,
        degradations: listDegradations(dropped, connection.hasNextPage),
      };
    }
    graphFailure = connection.failure;
  } else {
    graphFailure = graph.failure;
  }

  const fallback = await readMembersFromJira(input.fallbackRunner, teamName, first);
  if (fallback.ok) {
    return {
      ok: true,
      value: fallback.value,
      source: 'jira-rest',
      failure: null,
      complete: fallback.complete,
      degradations: [
        {
          status: 'unknown',
          reason: `${graphFailure.reason} The members come from Jira REST instead.`,
        },
      ],
    };
  }

  return failed<TeamMember[]>(
    fallback.failure.code,
    fallback.failure.status,
    `${graphFailure.reason} ${fallback.failure.reason}`,
  );
}

/**
 * The query that reads the work items assigned to a person.
 *
 * The account id travels as a **variable**, so the text of the query is the
 * same for every person and nothing untrusted is ever written into it. The
 * node is read as a `JiraWorkItem`, which is the type the measured query
 * answers with, and it carries the fields this client needs.
 *
 * @param first how many entries the query asks for
 * @returns the query, ready to be sent
 */
function assignedWorkItemsQuery(first: number): string {
  return `query ${ASSIGNED_WORK_ITEMS_OPERATION}($userId: ID!) { ${ASSIGNED_WORK_ITEMS_FIELD}(userId: $userId, first: ${first}) { edges { node { ... on JiraWorkItem { id key summary webUrl } } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * The query that reads the members of a team.
 *
 * The team id travels as a **variable**, so the text of the query is the
 * same for every team.
 *
 * The **fields of a member are not documented**: the catalogue says only
 * that the field holds "the users belonging to the team". The selection
 * below is therefore the closest guess the documentation allows, and the
 * answer is read tolerantly — a node that carries the fields somewhere
 * else is still read. A graph that refuses the selection has not answered,
 * so the Jira REST fallback runs and the read goes on.
 *
 * @param first how many entries the query asks for
 * @returns the query, ready to be sent
 */
function teamMembersQuery(first: number): string {
  return `query ${TEAM_MEMBERS_OPERATION}($teamAri: ID!) { ${TEAM_MEMBERS_FIELD}(teamAri: $teamAri, first: ${first}) { edges { node { accountId displayName } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Asks the graph a question.
 *
 * The graph runs as the user, always: `requestTeamworkGraph` exists on
 * `asUser()` and nowhere else.
 *
 * A 200 that carries a non-empty `errors` array is a **failure**, not an
 * answer — the graph answered, and what it answered was that it cannot do
 * this. The reason names the first error the graph gave, because that is
 * the one a person may act on.
 *
 * @param query the query to send
 * @param variables the values of the variables of the query
 * @param operationName the name the operation runs under
 * @returns the data of the answer, or the reason there is none
 */
async function readGraph(
  query: string,
  variables: Record<string, string>,
  operationName: string,
): Promise<GraphAnswer> {
  let response: APIResponse;
  try {
    response = await api.asUser().requestTeamworkGraph(query, variables, operationName);
  } catch {
    // The call never arrived. The platform said nothing, so there is no
    // status to report.
    return { ok: false, failure: { code: 'unreachable', status: null, reason: 'The Teamwork Graph did not answer.' } };
  }

  if (!response.ok) {
    const status = failureOfStatus(response.status);
    return {
      ok: false,
      failure: {
        code: status.code,
        status: status.status,
        reason: `The Teamwork Graph answered ${response.status}.`,
      },
    };
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'The Teamwork Graph answered with a body this client could not fetch.',
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'The Teamwork Graph answered with a body that is not JSON.',
      },
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'The Teamwork Graph answered with a body that is not an object.',
      },
    };
  }

  const errors = parsed['errors'];
  if (errors !== undefined && errors !== null) {
    const list = readArray(errors);
    if (list === null || list.length > 0) {
      const first = list === null ? undefined : list[0];
      const message = readString(readRecord(first)?.['message']);
      return {
        ok: false,
        failure: {
          code: 'refused',
          status: response.status,
          reason:
            message === null
              ? 'The Teamwork Graph answered with errors.'
              : `The Teamwork Graph answered with errors: ${message}`,
        },
      };
    }
  }

  const data = parsed['data'];
  if (!isRecord(data)) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'The Teamwork Graph answered without a data object.',
      },
    };
  }

  return { ok: true, data };
}

/**
 * Reads the connection of the graph that was asked for.
 *
 * A field that is not there, or that holds no list of entries, is not a
 * connection this client can read: the graph did not answer, and the read
 * goes on to the fallback.
 *
 * @param data the data of the answer
 * @param field the root field the query asked for
 * @returns the entries of the connection, or the reason there are none
 */
function readConnection(data: Record<string, unknown>, field: string): GraphConnection {
  const connection = readRecord(data[field]);
  if (connection === null) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: null,
        reason: 'The Teamwork Graph answered without the connection that was asked for.',
      },
    };
  }

  const edges = readArray(connection['edges']);
  if (edges === null) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: null,
        reason: 'The Teamwork Graph answered with a connection that carries no list of entries.',
      },
    };
  }

  const pageInfo = readRecord(connection['pageInfo']);
  return { ok: true, edges, hasNextPage: pageInfo?.['hasNextPage'] === true };
}

/**
 * Reads one work item out of an edge of the connection.
 *
 * The key and the summary are what a work item is; an edge that carries
 * neither is not known to be there, and it is left out.
 *
 * @param edge the entry of the connection
 * @returns the work item, or `null` when the edge cannot be read
 */
function readWorkloadItem(edge: unknown): WorkloadItem | null {
  const node = readRecord(readRecord(edge)?.['node']);
  if (node === null) return null;

  const key = readString(node['key']);
  const summary = readString(node['summary']);
  if (key === null || summary === null) return null;

  return { key, summary, webUrl: readString(node['webUrl']) };
}

/**
 * Reads one member out of an edge of the connection.
 *
 * The fields of a member are not documented, so the node is read in the two
 * places it may carry them: on the node itself, and on the user the node
 * may hold. The account id is what the member is; a name that is not
 * carried falls back to the account id, because a member without a name is
 * still a member.
 *
 * @param edge the entry of the connection
 * @returns the member, or `null` when the edge cannot be read
 */
function readTeamMember(edge: unknown): TeamMember | null {
  const node = readRecord(readRecord(edge)?.['node']);
  if (node === null) return null;

  const held = readRecord(node['user']) ?? node;
  const accountId = readString(held['accountId']) ?? readString(node['accountId']);
  if (accountId === null) return null;

  const displayName =
    readString(held['displayName']) ?? readString(node['displayName']) ?? accountId;
  return { accountId, displayName };
}

/**
 * Reads the workload of a person from Jira REST.
 *
 * The search is by assignee, and it asks for the key and the summary — the
 * two fields a work item needs. An issue without a readable key is left
 * out; an issue whose summary is not carried keeps an empty summary, because
 * the issue is there and only its summary is not known.
 *
 * @param runner how the call runs
 * @param accountId the person whose workload is read
 * @param first how many entries the read asks for
 * @returns the work items, or the reason there are none
 */
async function readWorkloadFromJira(
  runner: TwgRunner,
  accountId: string,
  first: number,
): Promise<{ ok: true; value: WorkloadItem[]; complete: boolean } | { ok: false; failure: TwgFailure }> {
  const query = new URLSearchParams({
    jql: `assignee="${accountId}" ORDER BY updated DESC`,
    fields: 'key,summary',
    maxResults: String(first),
  });
  const body = await readJiraJson(runner, route`/rest/api/3/search/jql?${query}`);
  if (!body.ok) return body;

  const issues = readArray(body.value['issues']);
  if (issues === null) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: null,
        reason: 'Jira REST answered the workload search without a list of issues.',
      },
    };
  }

  const items: WorkloadItem[] = [];
  let dropped = 0;
  for (const issue of issues.slice(0, first)) {
    const record = readRecord(issue);
    const key = readString(record?.['key']);
    if (key === null) {
      dropped += 1;
      continue;
    }
    const fields = readRecord(record?.['fields']);
    const summary = readString(fields?.['summary']) ?? '';
    items.push({ key, summary, webUrl: null });
  }

  return {
    ok: true,
    value: items,
    complete: dropped === 0 && issues.length < first,
  };
}

/**
 * Reads the members of a group from Jira REST.
 *
 * The group is asked for by name, and the members are asked for in the same
 * call. A member without a readable account id is left out; a member whose
 * name is not carried is shown under the account id.
 *
 * @param runner how the call runs
 * @param teamName the name Jira names the group by
 * @param first how many entries the read asks for
 * @returns the members, or the reason there are none
 */
async function readMembersFromJira(
  runner: TwgRunner,
  teamName: string,
  first: number,
): Promise<{ ok: true; value: TeamMember[]; complete: boolean } | { ok: false; failure: TwgFailure }> {
  const query = new URLSearchParams({ groupname: teamName, expand: 'members' });
  const body = await readJiraJson(runner, route`/rest/api/3/group?${query}`);
  if (!body.ok) return body;

  const members = readArray(body.value['members']);
  if (members === null) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: null,
        reason: 'Jira REST answered the group without a list of members.',
      },
    };
  }

  const read: TeamMember[] = [];
  let dropped = 0;
  for (const member of members.slice(0, first)) {
    const record = readRecord(member);
    const accountId = readString(record?.['accountId']);
    if (accountId === null) {
      dropped += 1;
      continue;
    }
    const displayName = readString(record?.['displayName']) ?? accountId;
    read.push({ accountId, displayName });
  }

  const total = readNumber(body.value['total']);
  const more = total !== null ? total > read.length : members.length >= first;
  return { ok: true, value: read, complete: dropped === 0 && !more };
}

/**
 * Reads a body of JSON from Jira REST.
 *
 * The call runs as the caller says — as the person who is looking, or as
 * the app — because the graph has only the one runner and the fallback may
 * be asked for by a surface where there is no person.
 *
 * @param runner how the call runs
 * @param path the path to call
 * @returns the body of the answer, or the reason there is none
 */
async function readJiraJson(
  runner: TwgRunner,
  path: Route,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; failure: TwgFailure }> {
  let response: APIResponse;
  try {
    response =
      runner === 'user'
        ? await api.asUser().requestJira(path)
        : await api.asApp().requestJira(path);
  } catch {
    return { ok: false, failure: { code: 'unreachable', status: null, reason: 'Jira REST did not answer.' } };
  }

  if (!response.ok) {
    const status = failureOfStatus(response.status);
    return {
      ok: false,
      failure: {
        code: status.code,
        status: status.status,
        reason: `Jira REST answered ${response.status}.`,
      },
    };
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'Jira REST answered with a body this client could not fetch.',
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'Jira REST answered with a body that is not JSON.',
      },
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      failure: {
        code: 'unreadable',
        status: response.status,
        reason: 'Jira REST answered with a body that is not an object.',
      },
    };
  }

  return { ok: true, value: parsed };
}

/**
 * The degradations of a list that is a part of one.
 *
 * @param dropped how many entries could not be read
 * @param hasNextPage whether the graph says there is more
 * @returns the degradations, or none when the list is the whole list
 */
function listDegradations(dropped: number, hasNextPage: boolean): Degradation[] {
  const degradations: Degradation[] = [];
  if (dropped > 0) {
    degradations.push({
      status: 'unknown',
      reason: `${dropped} of the entries could not be read and were left out.`,
    });
  }
  if (hasNextPage) {
    degradations.push({
      status: 'unknown',
      reason: 'The graph holds more entries than this read asked for.',
    });
  }
  return degradations;
}

/**
 * An outcome that carries a failure and no value.
 *
 * A failure is never an empty list: the value is `null`, and the caller can
 * tell "there is none" from "it could not be read".
 *
 * @param code what happened
 * @param status the status the platform answered with
 * @param reason the sentence a person reads
 * @returns the outcome
 */
function failed<T>(code: ApiFailureCode, status: number | null, reason: string): TwgOutcome<T> {
  return {
    ok: false,
    value: null,
    source: null,
    failure: { code, status, reason },
    complete: false,
    degradations: [],
  };
}

/**
 * How many entries a read asks for.
 *
 * The bound is the most a curated field takes, and a caller that asks for
 * more is asking for something the graph does not give.
 *
 * @param first what the caller asked for
 * @returns the number of entries the read asks for
 */
function boundedCount(first: number | undefined): number {
  if (first === undefined || !Number.isFinite(first)) return MAX_ENTRIES;
  const whole = Math.trunc(first);
  if (whole < 1) return 1;
  if (whole > MAX_ENTRIES) return MAX_ENTRIES;
  return whole;
}

/**
 * Whether a text is an account id this client will ask about.
 *
 * An account id has the shape `<digits>:<uuid>`. Anything else is refused
 * here, before the id is written into anything.
 *
 * @param value the text to check
 * @returns the account id, or `null` when it is not one
 */
function safeAccountId(value: string): string | null {
  return /^[0-9]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

/**
 * Whether a text is a team id this client will ask about.
 *
 * The id is the object id of the team, and it is one short token: it goes
 * into an ARI, and nothing else.
 *
 * @param value the text to check
 * @returns the team id, or `null` when it is not one
 */
function safeTeamId(value: string): string | null {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/**
 * Whether a text is a group name this client will ask Jira about.
 *
 * The name goes into a query, and the query is written by the platform, so
 * the name may be anything that is a name — but not a control character,
 * which no group is called.
 *
 * @param value the text to check
 * @returns the name, or `null` when it is not one
 */
function safeTeamName(value: string): string | null {
  if (value.length === 0 || value.length > 128) return null;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }
  return value;
}
