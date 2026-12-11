import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Guards against the tree carrying two copies of `prosemirror-model` again.
 *
 * Two copies do not convert into each other: a document built by one throws
 * `Can not convert <paragraph("hi")> to a Fragment (looks like multiple
 * versions of prosemirror-model were loaded)` when handed to the other. That
 * throw happens inside a rendered panel in an Atlassian product, where no
 * test in this repository can see it. The committed lockfile is therefore the
 * only place the duplicate can be caught before it reaches a browser.
 */
const lockfile = JSON.parse(
  readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'),
) as { packages?: Record<string, { version?: string }> };

describe('dependency tree', () => {
  it('carries a single copy of prosemirror-model', () => {
    const copies = Object.entries(lockfile.packages ?? {})
      .filter(
        ([path]) =>
          path === 'node_modules/prosemirror-model' ||
          path.endsWith('/node_modules/prosemirror-model'),
      )
      .map(([path, entry]) => `${path} -> ${entry.version ?? 'unknown version'}`);

    expect(
      copies,
      `prosemirror-model resolves to ${copies.length} copies, and a document from one cannot be converted into a fragment of the other. Pin one version with an "overrides" entry in the root package.json. Found:\n${copies.map((copy) => `  ${copy}`).join('\n')}`,
    ).toHaveLength(1);
  });
});
