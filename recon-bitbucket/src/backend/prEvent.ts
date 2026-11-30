import { kvs } from '@forge/kvs';
import { LAST_PR_EVENT_KEY } from './keys';

/**
 * The one field every Bitbucket handler must read first. The rest of the
 * payload is kept untyped because recording its real shape is the point.
 */
export interface BitbucketPullRequestEvent {
  selfGenerated?: boolean;
  [key: string]: unknown;
}

/**
 * Stores the newest pull request event so its real shape can be recorded.
 * One key is overwritten; nothing accumulates.
 */
export const capturePrEvent = async (event: BitbucketPullRequestEvent): Promise<void> => {
  if (event.selfGenerated) return;
  await kvs.set(LAST_PR_EVENT_KEY, { receivedAt: new Date().toISOString(), payload: event });
};
