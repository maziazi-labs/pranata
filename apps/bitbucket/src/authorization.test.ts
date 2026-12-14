import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse } from 'yaml';

/**
 * The grant of the Bitbucket app.
 *
 * The app holds `read:pullrequest:bitbucket` and `write:pullrequest:bitbucket`
 * for the whole site, so a read or a write made **as the app** answers "yes"
 * to everybody and guards nothing. That is the confused deputy of
 * ECOHELP-195876, and it was raised against exactly two things in this app:
 *
 * - **the writes of a person** — the approval of a Lead and the comment of a
 *   Lead are the Lead's own acts, and they are made with the Lead's grant;
 * - **the reads of a person** — the panel, the Decide modal and the Rovo
 *   agent answer about a pull request to a person, and they ask the platform
 *   **as that person** whether they may read it before they read anything.
 *
 * The rules are written down here and **held by a test**, because a rule
 * that is only written down is the rule the scanner finds.
 *
 * The test reads the source rather than calling it: the modules are stood in
 * for in their own tests, and the grant of a call is decided by the client it
 * goes through. So the question is not what a module answered on a given day —
 * it is **which grant the source asks for**.
 *
 * The source is **parsed**, not grepped. A grep for a string of characters is
 * defeated by a space, by a line break, by a comment that mentions the grant
 * and by a path that holds the word — and a guard that can be defeated by the
 * way the code is written is not a guard. The parse asks what the code *is*:
 * the name the source calls, and the literal it passes.
 */

/** The root of the source of the Bitbucket app. */
const sourceRoot = dirname(fileURLToPath(import.meta.url));

/**
 * The source of a file, parsed.
 *
 * @param relativePath the path of the file, relative to the app's source
 * @returns the parsed file
 */
function sourceOf(relativePath: string): ts.SourceFile {
  const file = resolve(sourceRoot, relativePath);
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

/**
 * Every node of a file, in the order the source holds them.
 *
 * @param source the parsed file
 * @returns the nodes
 */
function nodesOf(source: ts.SourceFile): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * The function a file declares under a name.
 *
 * @param source the parsed file
 * @param name the name of the function
 * @returns the declaration, or `null` when the file declares none
 */
function functionOf(source: ts.SourceFile, name: string): ts.FunctionDeclaration | null {
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      return statement;
    }
  }
  return null;
}

/**
 * The names a piece of code asks the platform's grants by.
 *
 * A name is found wherever the source writes it: as a member (`api.asApp`),
 * as a name taken out of the client (`const { asApp } = api`) or as a name
 * spelled out in brackets (`api['asApp']`, with or without a cast around it).
 * What is **not** found is the word in a comment or in a string.
 *
 * @param node the node to read
 * @returns the grant names the code asks for
 */
function grantNamesOf(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isIdentifier(child) && (child.text === 'asApp' || child.text === 'asUser')) {
      found.push(child.text);
    }
    if (ts.isStringLiteral(child) && (child.text === 'asApp' || child.text === 'asUser')) {
      let written: ts.Node = child;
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
        found.push(child.text);
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * The calls a piece of code makes, with the literals it passes.
 *
 * @param node the node to read
 * @param name the name of the function that is called
 * @returns the literal arguments of every call, position by position
 */
function callsOf(node: ts.Node, name: string): (string | null)[][] {
  const found: (string | null)[][] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === name) {
      found.push(
        child.arguments.map((argument) =>
          ts.isStringLiteral(argument) ? argument.text : null,
        ),
      );
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

describe('the writes of a person', () => {
  it('are made with the grant of the person, never with the grant of the app', () => {
    // The approval and the comment of a Lead are the Lead's own acts. The
    // platform holds them against the person who confirmed them, and the
    // grant of the app would hold them against the app instead — which is
    // what let anybody trigger them on a pull request they may not read.
    const source = sourceOf('api/bitbucket.ts');

    for (const name of ['approvePullRequest', 'postPullRequestComment']) {
      const declaration = functionOf(source, name);
      expect(declaration, name).not.toBeNull();
      // The write asks for a grant, and the grant chooses the client: the
      // write itself names neither grant, so no path can pick the app's.
      expect(grantNamesOf(declaration as ts.FunctionDeclaration), name).toEqual([]);
    }
  });

  it('are made with the grant the caller names, and the caller names the person', () => {
    // The Lead's two writes ask for the person's grant.
    const source = sourceOf('modules/decide/leadActions.ts');

    const approvals = callsOf(source, 'approvePullRequest');
    expect(approvals.length).toBeGreaterThan(0);
    for (const call of approvals) {
      expect(call[2], 'approvePullRequest').toBe('user');
    }

    const comments = callsOf(source, 'postPullRequestComment');
    expect(comments.length).toBeGreaterThan(0);
    for (const call of comments) {
      expect(call[3], 'postPullRequestComment').toBe('user');
    }
  });

  it('keep the grant of the app for the writes of a trigger, which has no person behind it', () => {
    // The sweep of the Watch module runs on a schedule: there is no person
    // behind it, and `asUser()` does not exist in a trigger. Its write keeps
    // the app's own grant, and says so.
    const source = sourceOf('modules/watch/sweepStale.ts');

    const comments = callsOf(source, 'postPullRequestComment');
    expect(comments.length).toBeGreaterThan(0);
    for (const call of comments) {
      expect(call[3], 'postPullRequestComment').toBe('app');
    }
  });
});

describe('the reads of a person', () => {
  it('name the pull request from the server\'s own context, never from the words of the page', () => {
    // The page is not trusted to name a pull request: a pull request named by
    // it would be one the app reads for a person who may not read it.
    for (const file of ['modules/decide/modalResolver.ts', 'modules/check/resolver.ts']) {
      const source = sourceOf(file);
      const names: string[] = [];
      for (const node of nodesOf(source)) {
        if (ts.isIdentifier(node)) names.push(node.text);
      }
      expect(names, file).not.toContain('readPanelPayloadTarget');
    }
  });

  it('ask the platform as the person before they read anything', () => {
    // The app holds the site's own read permission, so a read made as the
    // app answers "yes" to everybody. The read of the pull request, made as
    // the person, is the only proof of permission there is.
    for (const file of [
      'modules/decide/modalResolver.ts',
      'modules/check/resolver.ts',
      'rovo/agent.ts',
    ]) {
      const source = sourceOf(file);
      const names: string[] = [];
      for (const node of nodesOf(source)) {
        if (ts.isIdentifier(node)) names.push(node.text);
      }
      expect(names, file).toContain('readAccessOf');
    }
  });

  it('ask the platform under the address of the site, which the context names', () => {
    // The platform answers a repository under its workspace and its slug and
    // never under the repository alone, so a question asked under the
    // repository alone is a question about a repository that is not there.
    for (const file of [
      'modules/decide/modalResolver.ts',
      'modules/check/resolver.ts',
      'rovo/agent.ts',
    ]) {
      const source = sourceOf(file);
      const names: string[] = [];
      for (const node of nodesOf(source)) {
        if (ts.isIdentifier(node)) names.push(node.text);
      }
      expect(names, file).toContain('readPanelWorkspace');
    }
  });

  it('read the pull request with the person\'s own grant', () => {
    // The guard itself is the one place the pull request is read as the
    // person: `canReadPullRequest()` runs `asUser()` on purpose, and the
    // guard is what every surface asks before it reads anything.
    const source = sourceOf('modules/readAccess.ts');

    expect(grantNamesOf(source)).toEqual([]);

    const api = sourceOf('api/bitbucket.ts');
    const declaration = functionOf(api, 'canReadPullRequest');
    expect(declaration).not.toBeNull();
    expect(grantNamesOf(declaration as ts.FunctionDeclaration)).toContain('asUser');
  });

  it('give one sentence for two causes, so a refusal leaks nothing', () => {
    // A pull request the person may not see comes back 403 and one that is
    // not there comes back 404. An answer that named the cause would tell
    // the caller whether a pull request they cannot see exists.
    const source = sourceOf('modules/readAccess.ts');
    const text = source.getFullText();

    expect(text).toContain("'forbidden'");
    expect(text).toContain("'not_found'");
    // Both causes are the one refusal.
    const refusals = (text.match(/return [^;]*'refused'/g) ?? []).length;
    expect(refusals).toBe(1);
  });

  it('does not turn an address the platform does not know into an accusation', () => {
    // The platform answers a repository under its workspace and its slug and
    // never under the repository alone, so a read that names the repository
    // alone asks about a repository that is not there, and the answer the
    // platform gives says nothing about the person. The app says that it
    // could not check; it does not say that the person may not read.
    const source = sourceOf('modules/readAccess.ts');
    const text = source.getFullText();

    expect(text).toContain("workspace === undefined ? 'unverified' : 'refused'");
  });
});

describe('the action of the Rovo agent', () => {
  it('reads the cache and never runs the check', () => {
    // The action the agent calls is a read (`actionVerb: GET`): a run spends
    // a credit and writes down what the check found, and a read may do
    // neither.
    const source = sourceOf('rovo/agent.ts');

    expect(callsOf(source, 'runCheck')).toEqual([]);
  });

  it('names the pull request through required inputs, so a call cannot leave them out', () => {
    // The manifest declares `repoUuid` and `prId` as required inputs of the
    // four Bitbucket actions: a call that leaves one of them out is not a
    // call the platform makes.
    const manifest = parse(readFileSync(join(sourceRoot, '../manifest.yml'), 'utf8')) as {
      modules?: { action?: { inputs?: Record<string, { required?: boolean }> }[] };
    };
    const actions = manifest.modules?.action ?? [];

    expect(actions.length).toBe(4);
    for (const action of actions) {
      expect(action.inputs?.['repoUuid']?.required, 'repoUuid').toBe(true);
      expect(action.inputs?.['prId']?.required, 'prId').toBe(true);
    }
  });
});
