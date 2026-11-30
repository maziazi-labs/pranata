import { describe, expect, it } from 'vitest';
import { parseCapturedPrEvent, summarizePrEventPayload } from './prEvent';

describe('parseCapturedPrEvent', () => {
  it('reads a stored event', () => {
    const stored = { receivedAt: '2026-11-30T00:00:00.000Z', payload: { eventType: 'avi:bitbucket:created:pullrequest' } };

    expect(parseCapturedPrEvent(stored)).toEqual(stored);
  });

  it('treats anything else as nothing captured', () => {
    expect(parseCapturedPrEvent(undefined)).toBeNull();
    expect(parseCapturedPrEvent({ receivedAt: 1, payload: {} })).toBeNull();
    expect(parseCapturedPrEvent({ receivedAt: 'now', payload: 'text' })).toBeNull();
  });
});

describe('summarizePrEventPayload', () => {
  it('reports the flags the trigger handlers rely on', () => {
    const summary = summarizePrEventPayload({
      pullrequest: { id: 5 },
      repository: { uuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}' },
      eventType: 'avi:bitbucket:created:pullrequest',
      selfGenerated: false,
    });

    expect(summary).toEqual({
      keys: ['eventType', 'pullrequest', 'repository', 'selfGenerated'],
      eventType: 'avi:bitbucket:created:pullrequest',
      hasSelfGenerated: true,
      repositoryUuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}',
      repositoryUuidWrapped: true,
      pullRequestId: 5,
    });
  });

  it('never assumes a field that the payload does not carry', () => {
    expect(summarizePrEventPayload({ repository: { uuid: 'bare-uuid' }, pullrequest: { id: '5' } })).toEqual({
      keys: ['pullrequest', 'repository'],
      eventType: null,
      hasSelfGenerated: false,
      repositoryUuid: 'bare-uuid',
      repositoryUuidWrapped: false,
      pullRequestId: null,
    });
    expect(summarizePrEventPayload({}).repositoryUuidWrapped).toBeNull();
  });
});
