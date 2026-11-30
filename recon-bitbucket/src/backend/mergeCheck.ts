import { kvs } from '@forge/kvs';
import {
  DEFAULT_MERGE_CHECK_CONFIG,
  isWrappedUuid,
  parseMergeCheckConfig,
  parseMergeCheckEvent,
  safeStringify,
  toErrorInfo,
  topLevelKeys,
} from '../core';
import { MERGE_CHECK_CONFIG_KEY } from './keys';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The recon merge check. It reads one KVS key and may sleep; it makes no
 * REST, SQL or LLM call. It blocks only while it is configured to, so the
 * same check can show both a failing result and a passing one.
 */
export const mergeCheck = async (event: unknown): Promise<{ success: boolean; message: string }> => {
  const startedAt = Date.now();
  const invocation = parseMergeCheckEvent(event);

  // Bitbucket treats an exception inside a check as a failed check, so every
  // problem below is reported in the message instead of thrown.
  let config = DEFAULT_MERGE_CHECK_CONFIG;
  let configNote = '';
  try {
    config = parseMergeCheckConfig(await kvs.get(MERGE_CHECK_CONFIG_KEY));
  } catch (error) {
    configNote = `config unavailable (${toErrorInfo(error).message}); not blocking`;
  }
  const configured = `configured: block=${config.block} delayMs=${config.delayMs}`;

  if (config.delayMs > 0) {
    await sleep(config.delayMs);
  }

  const elapsedMs = Date.now() - startedAt;
  if (invocation === undefined) {
    return {
      success: true,
      message: [
        `Pranata recon: payload does not match the documented shape (keys=${safeStringify(topLevelKeys(event))}).`,
        configured,
        configNote,
        'Not blocking.',
      ]
        .filter((part) => part !== '')
        .join(' '),
    };
  }

  const message = [
    `Pranata recon: trigger=${invocation.triggerType}`,
    `pr=${invocation.pullRequestId}`,
    `repositoryUuidWrapped=${isWrappedUuid(invocation.repositoryUuid)}`,
    configured,
    `elapsedMs=${elapsedMs}`,
    configNote,
  ]
    .filter((part) => part !== '')
    .join(' ');
  console.log(message);
  return { success: !config.block, message };
};
