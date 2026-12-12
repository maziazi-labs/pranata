import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readConfluencePage } from './confluence';

/**
 * The stand-in for `@forge/api`.
 *
 * The client asks for one path at a time, so the stand-in answers with one
 * queued body per call, in the order the calls come. A call that was not
 * queued throws: a test that does not expect a call should fail rather than
 * read an answer it never arranged.
 *
 * The stand-in for `route` behaves like the real one: a path is written as
 * it is, a query is written as it is encoded, and a parameter that would
 * change the path is refused — by throwing, as the real one does. A test
 * therefore sees the path the platform would see, and a client that sends an
 * unsafe path fails its own test.
 */
const fake = vi.hoisted(() => {
  const calls: { method: string; url: string }[] = [];
  const queues = new Map<string, { status: number; body: string }[]>();
  return { calls, queues };
});

vi.mock('@forge/api', () => {
  const asRoute = (value: unknown): { value: string } | null => {
    if (typeof value !== 'object' || value === null) return null;
    const candidate = value as { value?: unknown };
    return typeof candidate.value === 'string' ? { value: candidate.value } : null;
  };

  const buildRoute = (
    template: TemplateStringsArray,
    ...parameters: unknown[]
  ): { value: string } => {
    let mode: 'path' | 'query' = 'path';
    let result = '';
    for (let index = 0; index < template.length; index += 1) {
      const fragment = template[index] ?? '';
      if (fragment.includes('?') || fragment.includes('#')) mode = 'query';
      result += fragment;
      if (index >= parameters.length) break;

      const parameter = parameters[index];
      if (parameter instanceof URLSearchParams) {
        result += parameter.toString();
        continue;
      }

      const route = asRoute(parameter);
      if (mode === 'query') {
        result += encodeURIComponent(route === null ? String(parameter) : route.value);
        continue;
      }
      if (route !== null) {
        result += route.value;
        continue;
      }

      const text = String(parameter);
      if (/[/?#\\]/.test(text) || text.includes('..')) {
        throw new Error('Disallowing path manipulation attempt.');
      }
      result += text;
    }
    return { value: result };
  };

  const respond = async (method: string, url: string) => {
    fake.calls.push({ method, url });
    const queue = fake.queues.get(method);
    const next = queue?.shift();
    if (next === undefined) {
      throw new Error(`unexpected ${method} call: ${url}`);
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      text: async () => next.body,
      headers: { get: () => null },
    };
  };

  const urlOf = (path: { value: string } | string): string =>
    typeof path === 'string' ? path : path.value;

  return {
    default: {
      // The site app reads as the person who is looking, and as nobody else:
      // the app's own grant answers for everybody and guards nothing. A read
      // that asks for it fails the test, rather than falling back to it.
      asApp: () => {
        throw new Error('the site app may not read as the app');
      },
      asUser: () => ({
        requestConfluence: (path: { value: string } | string) =>
          respond('confluence', urlOf(path)),
      }),
    },
    route: buildRoute,
  };
});

/** Queues one answer for the next call of a method. */
function queue(method: string, status: number, body: string): void {
  const list = fake.queues.get(method) ?? [];
  list.push({ status, body });
  fake.queues.set(method, list);
}

describe('the Confluence client', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.queues.clear();
  });

  it('reads a page in the storage format', async () => {
    queue(
      'confluence',
      200,
      JSON.stringify({
        id: '98765',
        title: 'Export design',
        body: { storage: { value: '<h2>Timezone</h2><p>The export uses the ticket timezone.</p>' } },
      }),
    );

    const answer = await readConfluencePage('98765');

    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.id).toBe('98765');
    expect(answer.value.title).toBe('Export design');
    expect(answer.value.body?.storage?.value).toContain('<h2>Timezone</h2>');
    expect(fake.calls[0]?.url).toBe('/wiki/api/v2/pages/98765?body-format=storage');
  });

  it('refuses a page id that is not a number', async () => {
    const answer = await readConfluencePage('../other');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: null } });
    expect(fake.calls).toHaveLength(0);
  });

  it('says the platform forbade the read when it answers 403', async () => {
    queue('confluence', 403, '{"message":"no"}');

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'forbidden', status: 403 } });
  });

  it('says there is no such page when the platform answers 404', async () => {
    queue('confluence', 404, '{"message":"no such page"}');

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'not_found', status: 404 } });
  });

  it('refuses an answer that is not a page', async () => {
    queue('confluence', 200, '["not a page"]');

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a page that came without a body', async () => {
    queue('confluence', 200, JSON.stringify({ id: '98765', title: 'Export design' }));

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('refuses a page whose body carries no text', async () => {
    queue(
      'confluence',
      200,
      JSON.stringify({ id: '98765', body: { storage: { value: 42 } } }),
    );

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreadable', status: 200 } });
  });

  it('says the platform had a bad day when it answers 500', async () => {
    queue('confluence', 500, 'oops');

    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'server', status: 500 } });
  });

  it('says the call never arrived when the platform throws', async () => {
    const answer = await readConfluencePage('98765');

    expect(answer).toEqual({ ok: false, failure: { code: 'unreachable', status: null } });
  });
});
