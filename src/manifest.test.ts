import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { findInvalidFunctionReferences, validate, validateEventScopes } from '@forge/manifest';
import type { MappingConfig } from '@forge/manifest';

/**
 * The contract of `manifest.yml`.
 *
 * The manifest is the one file the platform reads before it runs anything,
 * and nothing in the repository holds it still: a handler that is renamed, a
 * resource that is moved or a scope that is dropped is a mistake the platform
 * finds at deploy time, long after the code that caused it was merged.
 *
 * These tests ask the platform's own package, offline:
 *
 * - the manifest is parsed and validated by `@forge/manifest`, so the rules
 *   are the ones the platform applies and not a copy of them;
 * - a handler is held to the export the manifest names, read from the source
 *   with the TypeScript compiler rather than with a pattern;
 * - a scope is held to the scope the platform requires for the event the app
 *   subscribes to, out of the platform's own table;
 * - an event a module README promises the platform delivers is subscribed in
 *   the manifest, and no event handler of a module is left unwired.
 *
 * What the tests cannot hold is the platform's verdict on a live site: the
 * rule that a Bitbucket scope may not live with a site scope runs in the
 * live lint, not in the offline validator.
 */

/** The root of the repository. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The manifest of the app. */
const manifestPath = join(repoRoot, 'manifest.yml');

/** The directory the handlers of the app live in, as the platform reads it. */
const handlersDirectory = 'src';

/** The extensions a handler file may have, as the platform reads them. */
const handlerExtensions = ['tsx', 'jsx', 'ts', 'js', 'cjs'];

/**
 * The part of the manifest these tests read.
 *
 * The schema of the platform is a very wide one, and a test that repeated it
 * would only be able to break when the platform breaks. The view below is
 * the narrow one: the fields the contract of the app is written in.
 */
interface ManifestView {
  modules?: {
    function?: { key: string; handler?: string; timeoutSeconds?: number }[];
    trigger?: { key: string; function: string; events: string[] }[];
    scheduledTrigger?: { key: string; function: string }[];
    [moduleType: string]: unknown;
  };
  permissions?: { scopes?: string[]; external?: unknown };
  resources?: { key: string; path: string }[];
}

/** The manifest, as the platform's own package parses it. */
const validated = await validate(false, manifestPath);

/** The part of the manifest the tests read. */
const manifest = (validated.manifestObject?.typedContent ?? {}) as unknown as ManifestView;

/** The functions of the app. */
const functions = manifest.modules?.function ?? [];

/** The triggers of the app. */
const triggers = manifest.modules?.trigger ?? [];

/** The scheduled triggers of the app. */
const scheduledTriggers = manifest.modules?.scheduledTrigger ?? [];

/** The scopes the app asks for. */
const scopes = manifest.permissions?.scopes ?? [];

/**
 * The table of the platform: which scope a product event requires.
 *
 * The file lives in the package of the platform itself, so the table is the
 * one the platform checks a manifest against and not a copy of it.
 */
function productEventMapping(): MappingConfig {
  const require = createRequire(import.meta.url);
  const packageEntry = require.resolve('@forge/manifest');
  const table = join(dirname(packageEntry), 'mapping', 'product-event-to-scope-mapping.json');
  return JSON.parse(readFileSync(table, 'utf8')) as MappingConfig;
}

/**
 * The names a module file exports.
 *
 * The names are read with the TypeScript compiler, so a handler is held to
 * an export that really exists and not to a pattern that happens to match.
 */
function exportedNames(file: string): Set<string> {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );

  const names = new Set<string>();
  const isExported = (node: ts.Node): boolean =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && isExported(statement)) {
      names.add(statement.name.text);
    }
    if (ts.isClassDeclaration(statement) && statement.name && isExported(statement)) {
      names.add(statement.name.text);
    }
    if (ts.isVariableStatement(statement) && isExported(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause) {
      const clause = statement.exportClause;
      if (ts.isNamedExports(clause)) {
        for (const element of clause.elements) names.add(element.name.text);
      }
      if (ts.isNamespaceExport(clause)) names.add(clause.name.text);
    }
    if (ts.isExportAssignment(statement)) names.add('default');
  }

  return names;
}

/**
 * The file a handler lives in.
 *
 * The handler of a function is written as `path.to.the.export`, and the path
 * is relative to the directory of the handlers.
 */
function handlerFile(handler: string): string | null {
  const separator = handler.lastIndexOf('.');
  if (separator <= 0) return null;
  const withoutExtension = handler.slice(0, separator);
  for (const extension of handlerExtensions) {
    const file = join(repoRoot, handlersDirectory, `${withoutExtension}.${extension}`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * The event handlers of the modules, as the platform would read them.
 *
 * An event handler is named `on…` by the convention of the modules: it is
 * written for one event, and the platform calls it when that event happens.
 * The files of the tests are left out, because a test is not a handler.
 */
function moduleEventHandlers(): string[] {
  const modulesDirectory = join(repoRoot, handlersDirectory, 'modules');
  const handlers: string[] = [];

  for (const entry of readdirSync(modulesDirectory, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue;
    if (entry.includes('.test.')) continue;

    const file = join(modulesDirectory, entry);
    const withoutExtension = relative(modulesDirectory, file)
      .replace(/\\/g, '/')
      .replace(/\.tsx?$/, '');

    for (const name of exportedNames(file)) {
      if (!/^on[A-Z]/.test(name)) continue;
      handlers.push(`modules/${withoutExtension}.${name}`);
    }
  }

  return handlers.sort();
}

/**
 * One event a module README promises the platform delivers.
 */
interface PromisedEvent {
  /** The event, such as `avi:jira:created:issue`. */
  event: string;
  /** The handler the README names, such as `onBugCreated`. */
  handler: string;
}

/**
 * The events the modules promise in their READMEs.
 *
 * The trigger table of a module README is a promise about the platform: it
 * says which event reaches which handler. The promise is read here from the
 * README itself, so a row that is added there and not to the manifest is a
 * promise the app does not keep.
 */
function promisedEvents(): PromisedEvent[] {
  const modulesDirectory = join(repoRoot, handlersDirectory, 'modules');
  const promised: PromisedEvent[] = [];

  for (const entry of readdirSync(modulesDirectory, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('README.md')) continue;

    const readme = readFileSync(join(modulesDirectory, entry), 'utf8');
    for (const row of readme.split('\n')) {
      const cells = row.split('|').map((cell) => cell.trim());
      if (cells.length < 3) continue;

      const event = cells[1]?.replace(/`/g, '') ?? '';
      const handler = cells[2]?.replace(/`/g, '') ?? '';
      if (!event.startsWith('avi:')) continue;

      promised.push({ event, handler });
    }
  }

  return promised;
}

/**
 * The handler the platform reaches for an event.
 *
 * @param event the event, such as `avi:jira:created:issue`
 * @returns the handler of the function the trigger names, or `null` when no
 *   trigger subscribes to the event
 */
function handlerOfEvent(event: string): string | null {
  const trigger = triggers.find((candidate) => candidate.events.includes(event));
  if (trigger === undefined) return null;
  const module = functions.find((candidate) => candidate.key === trigger.function);
  return module?.handler ?? null;
}

describe('the manifest of the app', () => {
  it('passes the validation of the platform', () => {
    expect(validated.errors ?? []).toEqual([]);
    expect(validated.success).toBe(true);
  });

  it('names a handler that exports what the manifest names', () => {
    const broken: string[] = [];

    for (const module of functions) {
      const handler = module.handler ?? '';
      const file = handlerFile(handler);
      if (file === null) {
        broken.push(`${module.key}: no file for ${handler}`);
        continue;
      }
      const name = handler.slice(handler.lastIndexOf('.') + 1);
      if (!exportedNames(file).has(name)) {
        broken.push(`${module.key}: ${file} exports no ${name}`);
      }
    }

    expect(broken).toEqual([]);
  });

  it('points at a resource that exists', () => {
    const missing = (manifest.resources ?? [])
      .filter((resource) => !existsSync(join(repoRoot, resource.path)))
      .map((resource) => resource.key);

    expect(missing).toEqual([]);
  });

  it('names a function that the app declares', () => {
    const declared = functions.map((module) => ({ key: module.key }));
    const broken: string[] = [];

    for (const [moduleType, entries] of Object.entries(manifest.modules ?? {})) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries as Record<string, unknown>[]) {
        for (const invalid of findInvalidFunctionReferences(entry, declared)) {
          broken.push(`${moduleType}: ${invalid}`);
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it('asks the platform for no egress outside Atlassian', () => {
    expect(manifest.permissions?.external).toBeUndefined();
  });

  it('declares the granular scopes of the Teamwork Graph', () => {
    expect(scopes).toContain('read:graph:issue:jira');
    expect(scopes).toContain('read:graph:team:atlassian');
  });

  it('declares the scope of the Confluence endpoint the client calls', () => {
    const client = readFileSync(join(repoRoot, 'src/api/confluence.ts'), 'utf8');

    expect(client).toContain('/wiki/api/v2/pages');
    expect(scopes).toContain('read:page:confluence');
  });

  it('declares the scope of the Jira endpoint the client calls', () => {
    const client = readFileSync(join(repoRoot, 'src/api/jira.ts'), 'utf8');

    expect(client).toContain('/rest/api/3/issue');
    expect(scopes).toContain('read:jira-work');
  });

  it('declares every scope the platform requires for the events it subscribes to', async () => {
    const config = productEventMapping();
    const missing: string[] = [];

    for (const trigger of triggers) {
      for (const event of trigger.events) {
        const { missingScopes } = await validateEventScopes(event, scopes, config);
        for (const scope of missingScopes) {
          missing.push(`${trigger.key} (${event}): ${scope}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('gives a timeout only to a function a scheduled trigger runs', () => {
    const timed = functions.filter((module) => typeof module.timeoutSeconds === 'number');
    const scheduled = new Set(scheduledTriggers.map((trigger) => trigger.function));

    const broken = timed
      .filter((module) => !scheduled.has(module.key))
      .map((module) => module.key);

    expect(broken).toEqual([]);
    expect(timed.map((module) => module.key)).toEqual(['pranata-watch-sweep']);
    expect(timed[0]?.timeoutSeconds).toBe(30);
  });

  it('subscribes to every event a module promises', () => {
    const broken: string[] = [];

    for (const promised of promisedEvents()) {
      const handler = handlerOfEvent(promised.event);
      if (handler === null) {
        broken.push(`${promised.event}: no trigger subscribes to it`);
        continue;
      }
      if (!handler.endsWith(`.${promised.handler}`)) {
        broken.push(`${promised.event}: the trigger reaches ${handler}, not ${promised.handler}`);
      }
    }

    expect(broken).toEqual([]);
  });

  it('wires every event handler of a module to the platform', () => {
    const wired = new Set(functions.map((module) => module.handler ?? ''));
    const unwired = moduleEventHandlers().filter((handler) => !wired.has(handler));

    expect(unwired).toEqual([]);
  });
});
