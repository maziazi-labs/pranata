import { isRecord, topLevelKeys } from './guards';
import { isWrappedUuid } from './mergeCheckEvent';

/** The newest pull request event, as stored for inspection. */
export interface CapturedPrEvent {
  receivedAt: string;
  payload: Record<string, unknown>;
}

/** The facts the product's own trigger handlers depend on, read from a captured payload. */
export interface PrEventSummary {
  keys: string[];
  eventType: string | null;
  hasSelfGenerated: boolean;
  repositoryUuid: string | null;
  repositoryUuidWrapped: boolean | null;
  pullRequestId: number | null;
}

/** Reads what KVS returns; anything that is not a stored event reads as "nothing captured". */
export function parseCapturedPrEvent(value: unknown): CapturedPrEvent | null {
  if (!isRecord(value) || typeof value.receivedAt !== 'string' || !isRecord(value.payload)) {
    return null;
  }
  return { receivedAt: value.receivedAt, payload: value.payload };
}

/**
 * Says whether the real payload carries what the design assumes: a boolean
 * `selfGenerated` flag and a repository UUID wrapped in curly braces. A field
 * that is absent reads as null or false, never as an assumed value.
 */
export function summarizePrEventPayload(payload: Record<string, unknown>): PrEventSummary {
  const repository = isRecord(payload.repository) ? payload.repository : null;
  const pullrequest = isRecord(payload.pullrequest) ? payload.pullrequest : null;
  const repositoryUuid =
    repository !== null && typeof repository.uuid === 'string' ? repository.uuid : null;
  const rawPrId = pullrequest !== null ? pullrequest.id : undefined;
  return {
    keys: topLevelKeys(payload),
    eventType: typeof payload.eventType === 'string' ? payload.eventType : null,
    hasSelfGenerated: typeof payload.selfGenerated === 'boolean',
    repositoryUuid,
    repositoryUuidWrapped: repositoryUuid === null ? null : isWrappedUuid(repositoryUuid),
    pullRequestId: typeof rawPrId === 'number' && Number.isInteger(rawPrId) ? rawPrId : null,
  };
}
