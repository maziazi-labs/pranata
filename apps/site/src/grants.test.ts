import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The grant of the site app.
 *
 * The site app reads as **the person who is looking at the panel**, and as
 * nobody else. The app's own grant answers for everybody and guards
 * nothing: a read made with it says "yes" to a person who may not read the
 * ticket, and the panel shows the ticket anyway.
 *
 * AMS-80761 was raised against exactly that, in the read of the workload.
 * The reads that were named there are gone, and the ones that were not named
 * were the same pattern on the same handlers — so the rule is written down
 * here and **held by a test**, because a rule that is only written down is
 * the rule the scanner finds.
 *
 * The test reads the source of the app rather than calling it: the panels
 * are stood in for in the tests of the modules, and the grant of a panel is
 * decided by the client it reads through. So the question is not what a
 * panel answered on a given day — it is **which grant the source asks for**.
 */

/** The root of the source of the site app. */
const sourceRoot = dirname(fileURLToPath(import.meta.url));

/**
 * Every source file of the site app.
 *
 * The tests are left out: they are stood-ins of the platform, not the
 * platform, and they are not shipped.
 *
 * @param directory the directory to walk
 * @returns the paths of the source files under it
 */
function sourcesOf(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourcesOf(path));
      continue;
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
    found.push(path);
  }
  return found;
}

/**
 * The code of a file, without its comments.
 *
 * A comment may talk about the app's own grant — the headers do — and what
 * is read here is the code, not the talk about it.
 *
 * @param text the text of the file
 * @returns the text without its comments
 */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('the grant of the site app', () => {
  it('reads as the person who is looking, and never as the app', () => {
    const offenders: string[] = [];

    for (const file of sourcesOf(sourceRoot)) {
      const code = codeOf(readFileSync(file, 'utf8'));
      if (code.includes('api.asApp()')) {
        offenders.push(relative(sourceRoot, resolve(file)));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('has a source to read at all', () => {
    // A test that scans nothing passes for the same reason a rule that is
    // not written down holds: nobody looked.
    expect(sourcesOf(sourceRoot).length).toBeGreaterThan(10);
  });
});
