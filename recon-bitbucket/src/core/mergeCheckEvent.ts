import { isRecord } from './guards';

/** The payload `bitbucket:mergeCheck` documents: workspace, repository, pull request and trigger. */
export interface MergeCheckInvocation {
  workspaceUuid: string;
  repositoryUuid: string;
  pullRequestId: number;
  triggerType: string;
  /** False when a field the documentation describes is missing; the probe reports that. */
  shapeMatchesDocs: boolean;
}

const NUMERIC_ID = /^\d+$/;

/**
 * Reads the merge check payload defensively. It never throws, because Bitbucket
 * treats an exception inside a check as a failed check.
 */
export function parseMergeCheckEvent(event: unknown): MergeCheckInvocation | undefined {
  if (!isRecord(event)) return undefined;
  const { workspace, repository, pullrequest, trigger } = event;
  if (!isRecord(workspace) || !isRecord(repository) || !isRecord(pullrequest) || !isRecord(trigger)) {
    return undefined;
  }
  const workspaceUuid = readUuid(workspace.uuid);
  const repositoryUuid = readUuid(repository.uuid);
  const pullRequestId = readId(pullrequest.id);
  if (workspaceUuid === undefined || repositoryUuid === undefined || pullRequestId === undefined) {
    return undefined;
  }
  return {
    workspaceUuid,
    repositoryUuid,
    pullRequestId,
    triggerType: typeof trigger.type === 'string' ? trigger.type : '(missing)',
    shapeMatchesDocs: typeof trigger.type === 'string',
  };
}

function readUuid(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function readId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && NUMERIC_ID.test(value)) return Number(value);
  return undefined;
}

/** Bitbucket wraps UUIDs in curly braces; Forge storage rejects that form. */
export function isWrappedUuid(uuid: string): boolean {
  return uuid.startsWith('{') && uuid.endsWith('}');
}
