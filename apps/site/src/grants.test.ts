import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
 *
 * The source is **parsed**, not grepped. A grep for a string of characters
 * is defeated by a space, by a line break, by a comment that mentions the
 * grant, and by a path that holds the word — and a guard that can be
 * defeated by the way the code is written is not a guard. The parse asks
 * what the code *is*: a name the source asks the grant by.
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
 * The name the app's own grant is asked for by.
 *
 * The grant of the app is the one thing this app may not use: every read of
 * it runs as the person who is looking.
 */
const APP_GRANT = 'asApp';

/**
 * Every place the source asks for the app's own grant.
 *
 * A name is found wherever the source writes it: as a member (`api.asApp`),
 * as a name taken out of the client (`const { asApp } = api`), or as a name
 * spelled out in brackets (`api['asApp']`). What is **not** found is the
 * word in a comment or in a string: the headers of this app talk about the
 * grant, and a path may hold the word.
 *
 * @param text the text of the file
 * @param fileName the name of the file, which says whether it holds markup
 * @returns the places that ask for the grant
 */
function grantUsesOf(text: string, fileName: string): string[] {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === APP_GRANT) {
      found.push(node.text);
    }
    if (
      ts.isStringLiteral(node) &&
      node.text === APP_GRANT &&
      ts.isElementAccessExpression(node.parent) &&
      node.parent.argumentExpression === node
    ) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('the grant of the site app', () => {
  it('reads as the person who is looking, and never as the app', () => {
    const offenders: string[] = [];

    for (const file of sourcesOf(sourceRoot)) {
      const uses = grantUsesOf(readFileSync(file, 'utf8'), file);
      if (uses.length > 0) {
        offenders.push(relative(sourceRoot, resolve(file)));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('finds the grant however the source asks for it', () => {
    // The rule is held by the guard, so the guard is held by a test of its
    // own: a grant asked for across two lines, with a space, by name, or in
    // brackets is still the grant.
    for (const code of [
      'api.asApp().requestJira("/rest/api/3/issue/PROJ-1");',
      'api\n  .asApp()\n  .requestJira("/rest/api/3/issue/PROJ-1");',
      'api . asApp ();',
      "api['asApp']();",
      'const { asApp } = api;',
    ]) {
      expect(grantUsesOf(code, 'example.ts'), code).not.toEqual([]);
    }
  });

  it('does not mistake a comment or a string for the grant', () => {
    // The headers of this app talk about the grant, and a path may hold the
    // word: what is read is the code.
    for (const code of [
      '// the other app reads with api.asApp()',
      '/* api.asApp() */',
      'const path = "api.asApp()";',
    ]) {
      expect(grantUsesOf(code, 'example.ts'), code).toEqual([]);
    }
  });

  it('has a source to read at all', () => {
    // A test that scans nothing passes for the same reason a rule that is
    // not written down holds: nobody looked.
    expect(sourcesOf(sourceRoot).length).toBeGreaterThan(10);
  });
});
