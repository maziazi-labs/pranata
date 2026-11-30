import { describe, expect, it } from 'vitest';
import { isWrappedUuid, parseMergeCheckEvent } from './mergeCheckEvent';

// The on-code-pushed example from the bitbucket:mergeCheck reference page.
const DOCUMENTED_PAYLOAD = {
  workspace: { uuid: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}' },
  repository: { uuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}' },
  pullrequest: { id: 123 },
  trigger: { type: 'on-code-pushed' },
};

describe('parseMergeCheckEvent', () => {
  it('reads the documented payload', () => {
    expect(parseMergeCheckEvent(DOCUMENTED_PAYLOAD)).toEqual({
      workspaceUuid: '{cc8e193d-7603-4dfd-8771-fcc8960aa0fb}',
      repositoryUuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}',
      pullRequestId: 123,
      triggerType: 'on-code-pushed',
      shapeMatchesDocs: true,
    });
  });

  it('accepts a numeric id delivered as a string', () => {
    const event = { ...DOCUMENTED_PAYLOAD, pullrequest: { id: '123' } };

    expect(parseMergeCheckEvent(event)?.pullRequestId).toBe(123);
  });

  it('reports a missing trigger type instead of refusing the payload', () => {
    const event = { ...DOCUMENTED_PAYLOAD, trigger: {} };

    expect(parseMergeCheckEvent(event)).toMatchObject({
      triggerType: '(missing)',
      shapeMatchesDocs: false,
    });
  });

  it('returns undefined, never throws, for a payload it cannot read', () => {
    expect(parseMergeCheckEvent(undefined)).toBeUndefined();
    expect(parseMergeCheckEvent(null)).toBeUndefined();
    expect(parseMergeCheckEvent('text')).toBeUndefined();
    expect(parseMergeCheckEvent({ ...DOCUMENTED_PAYLOAD, repository: {} })).toBeUndefined();
    expect(parseMergeCheckEvent({ ...DOCUMENTED_PAYLOAD, pullrequest: { id: 'abc' } })).toBeUndefined();
  });
});

describe('isWrappedUuid', () => {
  it('recognises the curly-braced form Bitbucket sends', () => {
    expect(isWrappedUuid('{15a31549-1cff-45dc-9d0d-310114c5038b}')).toBe(true);
    expect(isWrappedUuid('15a31549-1cff-45dc-9d0d-310114c5038b')).toBe(false);
    expect(isWrappedUuid('{unbalanced')).toBe(false);
  });
});
