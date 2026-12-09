import { describe, expect, it } from 'vitest';

import { repositoryRefOfEvent } from './repositoryRef';

describe('the repository an event is about', () => {
  it('reads the repository, the workspace and the slug of the event', () => {
    // The payload the platform delivered to the recon probe in the
    // development workspace, on 2026-12-09.
    const event = {
      repository: { uuid: '{e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5}', slug: 'pranata-demo' },
      workspace: { uuid: '{4d123e3e-ac2b-4e71-90c4-6e51cd94c3af}' },
      context: { cloudId: '4d123e3e-ac2b-4e71-90c4-6e51cd94c3af' },
    };

    expect(repositoryRefOfEvent(event)).toEqual({
      uuid: 'e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5',
      workspace: '{4d123e3e-ac2b-4e71-90c4-6e51cd94c3af}',
      slug: 'pranata-demo',
    });
  });

  it('falls back to the cloud id of the context when the event carries no workspace', () => {
    const event = {
      repository: { uuid: '{repo-uuid-1}', slug: 'pranata-demo' },
      context: { cloudId: '4d123e3e-ac2b-4e71-90c4-6e51cd94c3af' },
    };

    expect(repositoryRefOfEvent(event)).toEqual({
      uuid: 'repo-uuid-1',
      workspace: '{4d123e3e-ac2b-4e71-90c4-6e51cd94c3af}',
      slug: 'pranata-demo',
    });
  });

  it('carries the uuid of the repository without the braces it arrives with', () => {
    const event = { repository: { uuid: '{repo-uuid-1}' } };

    expect(repositoryRefOfEvent(event)).toEqual({ uuid: 'repo-uuid-1' });
  });

  it('says there is no repository when the event carries none', () => {
    expect(repositoryRefOfEvent({ workspace: { uuid: '{workspace-uuid-1}' } })).toBeNull();
    expect(repositoryRefOfEvent({ repository: {} })).toBeNull();
    expect(repositoryRefOfEvent({ repository: { uuid: '' } })).toBeNull();
    expect(repositoryRefOfEvent('not an event')).toBeNull();
    expect(repositoryRefOfEvent(null)).toBeNull();
  });
});
