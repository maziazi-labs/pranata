import { describe, expect, it } from 'vitest';

import { readConfluencePage } from './confluence';

describe('the Confluence client of the pull request app', () => {
  it('refuses to read a page, because this app holds no Confluence scope', async () => {
    const answer = await readConfluencePage('12345');

    expect(answer.ok).toBe(false);
    if (answer.ok) throw new Error('the client read a page this app may not read');
    expect(answer.failure.code).toBe('forbidden');
    // No request left the app: the status is `null`, not a refusal of the
    // platform, because the platform was never asked.
    expect(answer.failure.status).toBeNull();
  });
});
