import { describe, expect, it } from 'vitest';

import {
  firstMcpString,
  firstMcpValue,
  mcpInvalidInput,
  mcpJson,
  mcpMessage,
  mcpRecord,
  readMcpRequest,
} from './mcpTool';
import type { McpRequestEnvelope, McpRequestVocabulary } from './mcpTool';

/**
 * The contract of the MCP tools of both apps.
 *
 * The tests here are about the shape of the contract: how a request is read
 * tolerantly, what a failure looks like, and what the envelope of an answer
 * is. The words of the two apps are their own, so the tests here use the
 * words of one app and the shape of both.
 */

/** The sentences of an app, in the words of the app that reads pull requests. */
const VOCABULARY: McpRequestVocabulary = {
  noTarget: {
    message: "Couldn't check this one — the request did not name a pull request.",
    expected: 'repoUuid (string) and prId (integer) name the pull request.',
  },
  badDetailLevel: {
    message: "Couldn't check this one — detailLevel must be 'compact' or 'full'.",
    expected: "detailLevel is 'compact' or 'full'.",
  },
};

/**
 * The target of a request: the pull request it names.
 *
 * @param envelope the request as it was read
 * @returns the target, or `null` when the request names none
 */
function readTarget(
  envelope: McpRequestEnvelope,
): { readonly repoUuid: string; readonly prId: number } | null {
  const repoUuid = envelope.payload?.['repoUuid'] ?? envelope.root['repoUuid'];
  const prId = envelope.payload?.['prId'] ?? envelope.root['prId'];
  if (typeof repoUuid !== 'string' || typeof prId !== 'number') return null;
  return { repoUuid, prId };
}

describe('reading the request of a tool', () => {
  it('reads the target the request names', () => {
    const read = readMcpRequest({ repoUuid: 'repo-1', prId: 45 }, VOCABULARY, readTarget);

    expect(read.ok).toBe(true);
    expect(read.ok && read.request.repoUuid).toBe('repo-1');
    expect(read.ok && read.request.prId).toBe(45);
  });

  it('reads the target out of the payload', () => {
    const read = readMcpRequest(
      { payload: { repoUuid: 'repo-1', prId: 45 } },
      VOCABULARY,
      readTarget,
    );

    expect(read.ok && read.request.prId).toBe(45);
  });

  it('reads a request that arrived as a JSON string', () => {
    const read = readMcpRequest(JSON.stringify({ repoUuid: 'repo-1', prId: 45 }), VOCABULARY, readTarget);

    expect(read.ok && read.request.repoUuid).toBe('repo-1');
  });

  it('says that the request named no target when it names none', () => {
    const read = readMcpRequest({}, VOCABULARY, readTarget);

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
    expect(!read.ok && read.error.message).toBe(VOCABULARY.noTarget.message);
    expect(!read.ok && read.error.expected).toBe(VOCABULARY.noTarget.expected);
  });

  it('says that the request named no target when the payload is not a request', () => {
    const read = readMcpRequest('not a request', VOCABULARY, readTarget);

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
  });

  it('says that the detail level is not one of the two when it is not', () => {
    const read = readMcpRequest(
      { repoUuid: 'repo-1', prId: 45, detailLevel: 'deep' },
      VOCABULARY,
      readTarget,
    );

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
    expect(!read.ok && read.error.message).toBe(VOCABULARY.badDetailLevel.message);
    expect(!read.ok && read.error.expected).toBe(VOCABULARY.badDetailLevel.expected);
  });

  it('says that the detail level is not one of the two when it is null', () => {
    const read = readMcpRequest(
      { repoUuid: 'repo-1', prId: 45, detailLevel: null },
      VOCABULARY,
      readTarget,
    );

    expect(read.ok).toBe(false);
    expect(!read.ok && read.error.code).toBe('invalid_input');
    expect(!read.ok && read.error.message).toBe(VOCABULARY.badDetailLevel.message);
  });

  it('gives the compact answer when the request names no level', () => {
    const read = readMcpRequest({ repoUuid: 'repo-1', prId: 45 }, VOCABULARY, readTarget);

    expect(read.ok && read.request.detailLevel).toBe('compact');
  });

  it('gives the full answer when the request asks for it', () => {
    const read = readMcpRequest(
      { repoUuid: 'repo-1', prId: 45, detailLevel: 'full' },
      VOCABULARY,
      readTarget,
    );

    expect(read.ok && read.request.detailLevel).toBe('full');
  });

  it('reads the level out of the payload before the one at the root', () => {
    const read = readMcpRequest(
      { repoUuid: 'repo-1', prId: 45, detailLevel: 'full', payload: { detailLevel: 'compact' } },
      VOCABULARY,
      readTarget,
    );

    expect(read.ok && read.request.detailLevel).toBe('compact');
  });
});

describe('the record of a request', () => {
  it('reads an object as a record', () => {
    expect(mcpRecord({ a: 1 })).toEqual({ a: 1 });
  });

  it('reads a JSON string of an object as a record', () => {
    expect(mcpRecord('{"a":1}')).toEqual({ a: 1 });
  });

  it('says that a list is not a record', () => {
    expect(mcpRecord([1, 2])).toBeNull();
  });

  it('says that a number is not a record', () => {
    expect(mcpRecord(7)).toBeNull();
  });

  it('says that nothing is not a record', () => {
    expect(mcpRecord(null)).toBeNull();
  });

  it('says that text that is not JSON is not a record', () => {
    expect(mcpRecord('not a request')).toBeNull();
  });
});

describe('the first value that is there', () => {
  it('takes the first value that is there', () => {
    expect(firstMcpValue(undefined, 'second', 'third')).toBe('second');
  });

  it('takes a value that is there over one that is not', () => {
    expect(firstMcpValue(null, 'second')).toBe('second');
  });

  it('says that no value is there when none is', () => {
    expect(firstMcpValue(undefined, null)).toBeUndefined();
  });

  it('takes the first text that is there', () => {
    expect(firstMcpString(undefined, '  ', 'second')).toBe('second');
  });

  it('says that no text is there when none is', () => {
    expect(firstMcpString(undefined, 7, '  ')).toBeNull();
  });
});

describe('the failure of a request', () => {
  it('is an invalid input with a code, a sentence and a format', () => {
    const failure = mcpInvalidInput('the sentence', 'the format');

    expect(failure).toEqual({ code: 'invalid_input', message: 'the sentence', expected: 'the format' });
  });
});

describe('the message of what was thrown', () => {
  it('takes the message of an error', () => {
    expect(mcpMessage(new Error('the store fell over'))).toBe('the store fell over');
  });

  it('takes the text of a string', () => {
    expect(mcpMessage('the store fell over')).toBe('the store fell over');
  });

  it('says that there was no message when there was none', () => {
    expect(mcpMessage(7)).toBe('the failure was not a message');
  });
});

describe('the envelope of an answer', () => {
  it('carries the answer and the tool that gave it', () => {
    const json = mcpJson({ ok: true, tool: 'get-pr-clearance', data: { outcome: 'pass' } });

    expect(JSON.parse(json)).toEqual({
      ok: true,
      tool: 'get-pr-clearance',
      data: { outcome: 'pass' },
    });
  });

  it('carries the failure and the tool that failed', () => {
    const json = mcpJson({
      ok: false,
      tool: 'get-pr-clearance',
      error: { code: 'invalid_input', message: 'the sentence', expected: 'the format' },
    });

    expect(JSON.parse(json)).toEqual({
      ok: false,
      tool: 'get-pr-clearance',
      error: { code: 'invalid_input', message: 'the sentence', expected: 'the format' },
    });
  });
});
