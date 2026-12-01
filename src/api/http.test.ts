import { describe, expect, it } from 'vitest';

import type { APIResponse } from '@forge/api';

import {
  failureOfStatus,
  isPathName,
  isRecord,
  readArray,
  readJson,
  readNumber,
  readRecord,
  readString,
  readText,
  safeSegment,
} from './http';

/**
 * A response of the shape the platform answers with.
 *
 * @param status the status to answer with
 * @param body the body to answer with
 * @param broken whether the body cannot be fetched
 * @returns the response
 */
function response(status: number, body: string, broken = false): APIResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => {
      if (broken) throw new Error('the body could not be fetched');
      return body;
    },
    headers: { get: () => null },
  } as unknown as APIResponse;
}

describe('the boundary reader', () => {
  it('reads a body of text', async () => {
    const answer = await readText(async () => response(200, 'plain words'));

    expect(answer).toEqual({ ok: true, value: 'plain words', status: 200 });
  });

  it('says the call never arrived when the call throws', async () => {
    const answer = await readText(async () => {
      throw new Error('the network is gone');
    });

    expect(answer).toEqual({ ok: false, failure: { code: 'unreachable', status: null } });
  });

  it('says the answer was there and unreadable when the body cannot be fetched', async () => {
    const answer = await readText(async () => response(200, 'words', true));

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('reads a body of JSON', async () => {
    const answer = await readJson(async () => response(200, '{"a":1}'));

    expect(answer).toEqual({ ok: true, value: { a: 1 }, status: 200 });
  });

  it('says a body that is not JSON cannot be read, and keeps the status', async () => {
    const answer = await readJson(async () => response(200, 'not json at all'));

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a body the guard will not have, and keeps the status', async () => {
    const answer = await readJson(async () => response(200, '{}'), (value) => {
      return typeof value === 'object' && value !== null && 'values' in value;
    });

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('carries the failure of the status of the answer', async () => {
    const answer = await readText(async () => response(403, 'no'));

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });
});

describe('what a status says', () => {
  it('says there is no such thing for 404', () => {
    expect(failureOfStatus(404)).toEqual({ code: 'not_found', status: 404 });
  });

  it('says the app may not read this for 403', () => {
    expect(failureOfStatus(403)).toEqual({ code: 'forbidden', status: 403 });
  });

  it('says the app may not read this for 401', () => {
    expect(failureOfStatus(401)).toEqual({ code: 'forbidden', status: 401 });
  });

  it('says the request was refused for 400', () => {
    expect(failureOfStatus(400)).toEqual({ code: 'refused', status: 400 });
  });

  it('says the request was refused for 422', () => {
    expect(failureOfStatus(422)).toEqual({ code: 'refused', status: 422 });
  });

  it('says the platform had a bad day for 500', () => {
    expect(failureOfStatus(500)).toEqual({ code: 'server', status: 500 });
  });

  it('says the answer did not arrive for anything else', () => {
    expect(failureOfStatus(418)).toEqual({ code: 'unreachable', status: 418 });
  });
});

describe('the readers of a body', () => {
  it('knows a record from a list', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('words')).toBe(false);
  });

  it('reads a string only when it is one', () => {
    expect(readString('words')).toBe('words');
    expect(readString(7)).toBeNull();
  });

  it('reads a number only when it is one', () => {
    expect(readNumber(7)).toBe(7);
    expect(readNumber(Number.NaN)).toBeNull();
    expect(readNumber('7')).toBeNull();
  });

  it('reads a record only when it is one', () => {
    expect(readRecord({ a: 1 })).toEqual({ a: 1 });
    expect(readRecord([1])).toBeNull();
  });

  it('reads a list, and says so when the value is not one', () => {
    expect(readArray([1, 2])).toEqual([1, 2]);
    expect(readArray({ a: 1 })).toBeNull();
  });

});

describe('a segment of a path', () => {
  it('takes a plain word', () => {
    expect(safeSegment('repo-uuid-1')).toBe('repo-uuid-1');
    expect(safeSegment('a_b.c~d-e')).toBe('a_b.c~d-e');
  });

  it('refuses a segment that would change the path', () => {
    expect(safeSegment('../other')).toBeNull();
    expect(safeSegment('a/b')).toBeNull();
    expect(safeSegment('')).toBeNull();
  });

  it('refuses a segment that walks up the path', () => {
    expect(safeSegment('..')).toBeNull();
    expect(safeSegment('a..b')).toBeNull();
  });

  it('refuses a segment that is too long', () => {
    expect(safeSegment('a'.repeat(129))).toBeNull();
  });
});

describe('a name the platform reported', () => {
  it('takes a name that can go into a path', () => {
    expect(isPathName('src')).toBe(true);
    expect(isPathName('my folder')).toBe(true);
    expect(isPathName('@scope')).toBe(true);
  });

  it('refuses a name that walks up the path or ends it', () => {
    expect(isPathName('..')).toBe(false);
    expect(isPathName('a..b')).toBe(false);
    expect(isPathName('a/b')).toBe(false);
    expect(isPathName('a?b')).toBe(false);
    expect(isPathName('a#b')).toBe(false);
    expect(isPathName('')).toBe(false);
  });
});
