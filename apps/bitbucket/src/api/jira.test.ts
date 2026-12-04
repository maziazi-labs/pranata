import { describe, expect, it } from 'vitest';

import { readJiraComments, readJiraIssue, readJiraRemoteLinks } from './jira';

describe('the Jira client of the pull request app', () => {
  it('refuses to read an issue, because this app holds no Jira scope', async () => {
    const answer = await readJiraIssue('PRAN-1');

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error('the client read a ticket this app may not read');
    expect(answer.failure.code).toBe('forbidden');
    expect(answer.failure.status).toBeNull();
  });

  it('refuses to read the comments of an issue', async () => {
    const answer = await readJiraComments('PRAN-1');

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error('the client read a ticket this app may not read');
    expect(answer.failure.code).toBe('forbidden');
  });

  it('refuses to read the remote links of an issue', async () => {
    const answer = await readJiraRemoteLinks('PRAN-1');

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error('the client read a ticket this app may not read');
    expect(answer.failure.code).toBe('forbidden');
  });

  it('says that the failure is the scope and not the platform', async () => {
    const answer = await readJiraIssue('PRAN-1');

    if (answer.ok) throw new Error('the client read a ticket this app may not read');
    // The platform was never asked: a status of `null` says that no request
    // left the app, and a status would mean that the platform answered and
    // refused — which is a different story.
    expect(answer.failure.status).toBeNull();
    expect(answer.failure.code).not.toBe('not_found');
    expect(answer.failure.code).not.toBe('unreachable');
  });
});
