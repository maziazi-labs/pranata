import { isRecord, parseIssueKey, readSiteId } from '../core';
import { queryWorkItem } from './twg';

/** Rovo relays whatever the function returns to the agent, so both actions return a JSON string. */
export const actionPing = async (): Promise<string> =>
  JSON.stringify({ ok: true, pong: true, at: new Date().toISOString() });

/**
 * The Teamwork Graph probe called from a Rovo action, where a permission
 * error has been reported. It exists so that the exact error text is on record.
 * Rovo passes the declared inputs by name in the first argument.
 */
export const actionTwg = async (payload: unknown, context: unknown = {}): Promise<string> => {
  const issueKey = isRecord(payload) ? payload.issueKey : undefined;
  const result = await queryWorkItem(issueKey, readSiteId(context), undefined);
  return JSON.stringify({ ...result, issueKey: parseIssueKey(issueKey) ?? null });
};
