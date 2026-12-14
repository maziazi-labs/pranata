/**
 * The answers of the Bug Trace panel that the page can show.
 *
 * The page shows what the server sent and nothing else, so the answer has to
 * be **read before it is shown**: an answer that is not one the page knows
 * how to read is not shown at all, and the page says that it could not read
 * what the app remembers. A page that renders half of an answer is worse
 * than a page that says it could not read one.
 *
 * The guards live here and not in the page, so that the page holds no rule
 * of its own: the page decides what to draw, and this file decides what it
 * may draw.
 */

import type {
  BugAssignAnswer,
  BugAssignResult,
  BugAttributionView,
  BugOwnerState,
  BugTraceAnswer,
  BugTraceView,
  LikelyOwner,
  RankedOwner,
  TriageCandidateView,
  TriageReason,
  TriageRecommendation,
  WorkloadView,
} from '../../../../src/core/bugTrace';
import type { Degradation } from '../../../../src/core/types';

/** The states the panel can be in. */
const STATES: readonly string[] = ['named', 'none', 'unknown'];

/** The results an assignment can have. */
const RESULTS: readonly string[] = ['assigned', 'refused', 'unavailable'];

/** The sources an attribution can have come from. */
const ATTRIBUTION_SOURCES: readonly string[] = ['model', 'fallback'];

/** The reasons the triage can recommend a person for. */
const TRIAGE_REASONS: readonly string[] = ['top-candidate', 'balanced', 'no-other-known'];

/**
 * A record, when the value is one.
 *
 * @param value the value to read
 * @returns the record, or `null` when the value is not one
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * A text, when the value is one.
 *
 * @param value the value to read
 * @returns the text, or `null` when the value is not one
 */
function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * The likely owner the panel shows, when the answer carries one.
 *
 * @param value the value to read
 * @returns the owner, or `null` when the value is not one
 */
function ownerOf(value: unknown): LikelyOwner | null {
  const record = recordOf(value);
  if (record === null) return null;
  const accountId = textOf(record['accountId']);
  if (accountId === null) return null;

  const carried = record['displayName'];
  if (carried === null || carried === undefined) return { accountId, displayName: null };
  const displayName = textOf(carried);
  if (displayName === null) return null;

  return { accountId, displayName };
}

/**
 * The modules the panel shows, when the answer carries them.
 *
 * @param value the value to read
 * @returns the modules, or `null` when the value is not a list of modules
 */
function modulesOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const modules: string[] = [];
  for (const entry of value) {
    const module = textOf(entry);
    if (module === null) return null;
    modules.push(module);
  }
  return modules;
}

/**
 * The workload the panel shows, when the answer carries one.
 *
 * @param value the value to read
 * @returns the workload, or `null` when the value is not one
 */
function workloadOf(value: unknown): WorkloadView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const source = record['source'];
  if (source !== 'teamwork-graph' && source !== 'jira-rest') return null;
  const items = record['items'];
  if (!Array.isArray(items)) return null;

  const read = items.map((item) => {
    const entry = recordOf(item);
    if (entry === null) return null;
    const key = textOf(entry['key']);
    const summary = textOf(entry['summary']);
    if (key === null || summary === null) return null;
    return { key, summary, webUrl: textOf(entry['webUrl']) };
  });
  if (read.some((item) => item === null)) return null;

  return {
    items: read as { key: string; summary: string; webUrl: string | null }[],
    source,
    complete: record['complete'] === true,
  };
}

/**
 * The view the panel shows, when the answer carries one.
 *
 * @param value the value to read
 * @returns the view, or `null` when the value is not one
 */
function viewOf(value: unknown): BugTraceView | null {
  const record = recordOf(value);
  if (record === null) return null;

  const state = record['state'];
  if (typeof state !== 'string' || !STATES.includes(state)) return null;
  const badge = textOf(record['badge']);
  const headline = textOf(record['headline']);
  const issueKey = textOf(record['issueKey']);
  if (badge === null || headline === null || issueKey === null) return null;

  const owner = record['owner'];
  if (owner !== null && owner !== undefined && ownerOf(owner) === null) return null;

  const modules = modulesOf(record['modules']);
  if (modules === null) return null;

  const workload = record['workload'];
  if (workload !== null && workload !== undefined && workloadOf(workload) === null) return null;

  const attribution = record['attribution'];
  if (
    attribution !== null &&
    attribution !== undefined &&
    attributionOf(attribution) === null
  ) {
    return null;
  }

  const candidates = candidatesOf(record['candidates']);
  if (candidates === null) return null;

  const recommendation = record['recommendation'];
  if (
    recommendation !== null &&
    recommendation !== undefined &&
    recommendationOf(recommendation) === null
  ) {
    return null;
  }

  return {
    state: state as BugOwnerState,
    badge,
    headline,
    owner: owner === null || owner === undefined ? null : ownerOf(owner),
    modules,
    workload: workload === null || workload === undefined ? null : workloadOf(workload),
    attribution: attribution === null || attribution === undefined ? null : attributionOf(attribution),
    candidates,
    recommendation:
      recommendation === null || recommendation === undefined
        ? null
        : recommendationOf(recommendation),
    assignable: record['assignable'] === true,
    issueKey,
  };
}

/**
 * The candidate of the triage, when the answer carries one.
 *
 * @param value the value to read
 * @returns the candidate, or `null` when the value is not one
 */
function rankedOwnerOf(value: unknown): RankedOwner | null {
  const record = recordOf(value);
  if (record === null) return null;
  const owner = ownerOf(value);
  if (owner === null) return null;
  const mentions = record['mentions'];
  if (typeof mentions !== 'number' || !Number.isInteger(mentions) || mentions < 0) return null;

  return { accountId: owner.accountId, displayName: owner.displayName, mentions };
}

/**
 * The candidates of the triage, when the answer carries them.
 *
 * @param value the value to read
 * @returns the candidates, or `null` when the value is not a list of them
 */
function candidatesOf(value: unknown): TriageCandidateView[] | null {
  if (!Array.isArray(value)) return null;
  const candidates: TriageCandidateView[] = [];
  for (const entry of value) {
    const record = recordOf(entry);
    if (record === null) return null;
    const owner = rankedOwnerOf(record['owner']);
    if (owner === null) return null;

    const workload = record['workload'];
    if (workload !== null && workload !== undefined && workloadOf(workload) === null) return null;

    const count = record['activeCount'];
    if (count !== null && count !== undefined && (typeof count !== 'number' || count < 0)) {
      return null;
    }

    candidates.push({
      owner,
      workload: workload === null || workload === undefined ? null : workloadOf(workload),
      activeCount: typeof count === 'number' ? count : null,
      overloaded: record['overloaded'] === true,
    });
  }
  return candidates;
}

/**
 * The recommendation of the triage, when the answer carries one.
 *
 * @param value the value to read
 * @returns the recommendation, or `null` when the value is not one
 */
function recommendationOf(value: unknown): TriageRecommendation | null {
  if (value === null || value === undefined) return null;
  const record = recordOf(value);
  if (record === null) return null;
  const owner = rankedOwnerOf(record['owner']);
  if (owner === null) return null;
  const reason = record['reason'];
  if (typeof reason !== 'string' || !TRIAGE_REASONS.includes(reason)) return null;

  const count = record['activeCount'];
  if (count !== null && count !== undefined && (typeof count !== 'number' || count < 0)) {
    return null;
  }

  return {
    owner,
    reason: reason as TriageReason,
    activeCount: typeof count === 'number' ? count : null,
  };
}

/**
 * The attribution of the bug, when the answer carries one.
 *
 * @param value the value to read
 * @returns the attribution, or `null` when the value is not one
 */
function attributionOf(value: unknown): BugAttributionView | null {
  if (value === null || value === undefined) return null;
  const record = recordOf(value);
  if (record === null) return null;

  const prKey = textOf(record['prKey']);
  const occurredAt = textOf(record['occurredAt']);
  if (prKey === null || occurredAt === null) return null;

  const number = record['prNumber'];
  if (number !== null && number !== undefined && textOf(number) === null) return null;

  const source = record['source'];
  if (
    source !== null &&
    source !== undefined &&
    (typeof source !== 'string' || !ATTRIBUTION_SOURCES.includes(source))
  ) {
    return null;
  }

  const summary = record['summary'];
  if (summary !== null && summary !== undefined && textOf(summary) === null) return null;

  const files = modulesOf(record['files']);
  if (files === null) return null;

  const prior = record['priorBugCount'];
  if (prior !== null && prior !== undefined && (typeof prior !== 'number' || prior < 0)) {
    return null;
  }

  return {
    prKey,
    prNumber: typeof number === 'string' ? number : null,
    occurredAt,
    source: source === 'model' || source === 'fallback' ? source : null,
    summary: typeof summary === 'string' ? summary : null,
    files,
    priorBugCount: typeof prior === 'number' ? prior : null,
  };
}

/**
 * The degradations the answer carries, when they are degradations.
 *
 * @param value the value to read
 * @returns the degradations, or `null` when the value is not one
 */
function degradationsOf(value: unknown): Degradation[] | null {
  if (!Array.isArray(value)) return null;
  const read = value.map((entry) => {
    const record = recordOf(entry);
    if (record === null) return null;
    const status = record['status'];
    if (status !== 'unknown' && status !== 'skipped') return null;
    const reason = textOf(record['reason']);
    if (reason === null) return null;
    return { status, reason };
  });
  if (read.some((entry) => entry === null)) return null;

  return read as Degradation[];
}

/**
 * The answer of the read of the panel, when the page can show it.
 *
 * @param response what the server sent
 * @returns the answer, or `null` when it is not one the page can show
 */
export function bugTraceAnswerOf(response: unknown): BugTraceAnswer | null {
  const record = recordOf(response);
  if (record === null) return null;
  const view = viewOf(record['view']);
  if (view === null) return null;
  const degradations = degradationsOf(record['degradations']);
  if (degradations === null) return null;

  return { view, degradations };
}

/**
 * The answer of the assignment, when the page can show it.
 *
 * @param response what the server sent
 * @returns the answer, or `null` when it is not one the page can show
 */
export function bugAssignAnswerOf(response: unknown): BugAssignAnswer | null {
  const record = recordOf(response);
  if (record === null) return null;
  const result = record['result'];
  if (typeof result !== 'string' || !RESULTS.includes(result)) return null;
  const sentence = textOf(record['sentence']);
  const issueKey = textOf(record['issueKey']);
  if (sentence === null || issueKey === null) return null;

  return { result: result as BugAssignResult, sentence, issueKey };
}
