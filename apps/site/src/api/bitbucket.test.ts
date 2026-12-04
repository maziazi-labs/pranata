import { describe, expect, it } from 'vitest';

import { readPullRequestAuthor } from './bitbucket';

describe('the Bitbucket client of the site app', () => {
  it('refuses to read an author, because this app holds no Bitbucket scope', async () => {
    const answer = await readPullRequestAuthor({ uuid: 'repo-uuid' }, 42);

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error('the client read a pull request this app may not read');
    expect(answer.failure.code).toBe('forbidden');
    // No request left the app: the status is `null`, not a refusal of the
    // platform, because the platform was never asked.
    expect(answer.failure.status).toBeNull();
  });
});
