import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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

/** The root of the source the two apps share. */
const sharedRoot = resolve(sourceRoot, '../../../src');

/**
 * Every source file of a directory.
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
 * The source files a file reads from, by a relative path.
 *
 * A path that is not relative is a package or a platform, and it is not a
 * file of this repository.
 *
 * @param file the file to read
 * @returns the paths the file imports
 */
function importedPathsOf(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const imported: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) continue;
    if (!specifier.text.startsWith('.')) continue;
    imported.push(resolve(dirname(file), specifier.text));
  }
  return imported;
}

/**
 * The file a path stands for.
 *
 * @param path the path without an extension
 * @returns the file, or `null` when there is none
 */
function sourceAt(path: string): string | null {
  const candidates = [
    path,
    `${path}.ts`,
    `${path}.tsx`,
    join(path, 'index.ts'),
    join(path, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * The shared source the site app runs.
 *
 * The app runs the source of its own folder and the source the two apps
 * share: a read that asks for the app's own grant may sit in the shared
 * source as well, and a guard that reads only the folder of the app would
 * not see it.
 *
 * @returns the paths of the shared files the site app reaches
 */
function sharedSourceOfSiteApp(): string[] {
  const reached = new Set<string>();
  const queue = sourcesOf(sourceRoot);
  const seen = new Set<string>(queue);

  while (queue.length > 0) {
    const file = queue.shift() as string;
    for (const path of importedPathsOf(file)) {
      const target = sourceAt(path);
      if (target === null || seen.has(target)) continue;
      seen.add(target);
      if (target.startsWith(sharedRoot)) reached.add(target);
      queue.push(target);
    }
  }

  return [...reached].sort();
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
 * spelled out in brackets (`api['asApp']`, with or without a cast around it).
 * What is **not** found is the word in a comment or in a string: the headers
 * of this app talk about the grant, and a path may hold the word.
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
    if (ts.isStringLiteral(node) && node.text === APP_GRANT) {
      // The brackets may be written around the name itself, around a cast of
      // it, or around both, so the name is looked for in every shape it can
      // be written in.
      let written: ts.Node = node;
      while (
        written.parent !== undefined &&
        (ts.isAsExpression(written.parent) ||
          ts.isTypeAssertionExpression(written.parent) ||
          ts.isParenthesizedExpression(written.parent)) &&
        written.parent.expression === written
      ) {
        written = written.parent;
      }
      if (
        ts.isElementAccessExpression(written.parent) &&
        written.parent.argumentExpression === written
      ) {
        found.push(node.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * The source the site app runs: its own folder and the shared source it
 * reaches.
 *
 * @returns the paths of the files the guard reads
 */
function sourcesTheAppRuns(): string[] {
  return [...sourcesOf(sourceRoot), ...sharedSourceOfSiteApp()];
}

describe('the grant of the site app', () => {
  it('reads as the person who is looking, and never as the app', () => {
    const offenders: string[] = [];

    for (const file of sourcesTheAppRuns()) {
      const uses = grantUsesOf(readFileSync(file, 'utf8'), file);
      if (uses.length > 0) {
        offenders.push(relative(resolve(sourceRoot, '../..'), resolve(file)));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('reads the shared source the app runs as well', () => {
    // A guard that reads only the folder of the app would not see a read
    // that asks for the app's own grant in the source the two apps share.
    const shared = sharedSourceOfSiteApp();
    const read = sourcesTheAppRuns();

    expect(shared.length).toBeGreaterThan(0);
    expect(shared.some((file) => file.includes(`${join('src', 'api')}`))).toBe(true);
    expect(read).toContain(shared[0] as string);
  });

  it('finds the grant however the source asks for it', () => {
    // The rule is held by the guard, so the guard is held by a test of its
    // own: a grant asked for across two lines, with a space, by name, in
    // brackets, or in brackets with a cast around it is still the grant.
    for (const code of [
      'api.asApp().requestJira("/rest/api/3/issue/PROJ-1");',
      'api\n  .asApp()\n  .requestJira("/rest/api/3/issue/PROJ-1");',
      'api . asApp ();',
      "api['asApp']();",
      "api['asApp' as string]();",
      "(api as any)['asApp' as string]();",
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
      "const path = 'asApp';",
      'const name = `asApp`;',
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
