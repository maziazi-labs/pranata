import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { findInvalidFunctionReferences, validate, validateEventScopes } from '@forge/manifest';
import type { MappingConfig, ValidationError } from '@forge/manifest';

/**
 * The contract of the two manifests.
 *
 * The manifest is the one file the platform reads before it runs anything,
 * and nothing in the repository holds it still: a handler that is renamed, a
 * resource that is moved or a scope that is dropped is a mistake the platform
 * finds at deploy time, long after the code that caused it was merged.
 *
 * Pranata is **two** apps, and the rule that made it two is the rule the
 * platform itself applies: an app may not hold a pull request scope and a
 * site scope at the same time. The live lint is where that rule runs, and it
 * is not in the offline validator — so these tests hold it here instead, and
 * hold it against both manifests.
 *
 * These tests ask the platform's own package, offline:
 *
 * - each manifest is parsed and validated by `@forge/manifest`, so the rules
 *   are the ones the platform applies and not a copy of them;
 * - a handler is held to the export the manifest names, read from the source
 *   with the TypeScript compiler rather than with a pattern;
 * - a scope is held to the scope the platform requires for the event the app
 *   subscribes to, out of the platform's own table;
 * - an event a module README promises the platform delivers is subscribed in
 *   the manifest, and no event handler of a module is left unwired;
 * - the two apps keep to their own scope family, and an app that may not read
 *   a site never calls it.
 */

/** The root of the repository. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** One of the two apps of Pranata. */
interface AppUnderTest {
  /** The name the app is registered under. */
  name: string;
  /** The directory of the app, relative to the root of the repository. */
  directory: string;
}

/**
 * The two apps.
 *
 * The pull request app holds the Check, Decide, Watch and Trace modules of
 * the pull requests; the site app holds the Bug Trace panel a Jira issue
 * carries. The order is the order of the modules of the product: the pull
 * requests first.
 */
const apps: AppUnderTest[] = [
  { name: 'Pranata (Bitbucket)', directory: 'apps/bitbucket' },
  { name: 'Pranata', directory: 'apps/site' },
];

/** The directory the handlers of an app live in, as the platform reads it. */
const handlersDirectory = 'src';

/** The extensions a handler file may have, as the platform reads them. */
const handlerExtensions = ['tsx', 'jsx', 'ts', 'js', 'cjs'];

/**
 * The part of a manifest these tests read.
 *
 * The schema of the platform is a very wide one, and a test that repeated it
 * would only be able to break when the platform breaks. The view below is
 * the narrow one: the fields the contract of the app is written in.
 */
interface ManifestView {
  app?: { id?: string };
  modules?: {
    function?: { key: string; handler?: string; timeoutSeconds?: number }[];
    trigger?: { key: string; function: string; events: string[] }[];
    scheduledTrigger?: { key: string; function: string }[];
    [moduleType: string]: unknown;
  };
  permissions?: { scopes?: string[]; external?: unknown };
  resources?: { key: string; path: string }[];
}

/** What the platform's own package said about one app. */
interface ValidatedApp {
  /** The app the answer is about. */
  app: AppUnderTest;
  /** The directory of the app, absolute. */
  root: string;
  /** The part of the manifest the tests read. */
  manifest: ManifestView;
  /** The errors the platform's validator found. */
  errors: ValidationError[];
  /** Whether the manifest passed the validation. */
  success: boolean;
}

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
function handlerFile(appRoot: string, handler: string): string | null {
  const separator = handler.lastIndexOf('.');
  if (separator <= 0) return null;
  const withoutExtension = handler.slice(0, separator);
  for (const extension of handlerExtensions) {
    const file = join(appRoot, handlersDirectory, `${withoutExtension}.${extension}`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * The event handlers of the modules of an app, as the platform would read them.
 *
 * An event handler is named `on…` by the convention of the modules: it is
 * written for one event, and the platform calls it when that event happens.
 * The files of the tests are left out, because a test is not a handler.
 */
function moduleEventHandlers(appRoot: string): string[] {
  const modulesDirectory = join(appRoot, handlersDirectory, 'modules');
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
 * The events the modules of an app promise in their READMEs.
 *
 * The trigger table of a module README is a promise about the platform: it
 * says which event reaches which handler. The promise is read here from the
 * README itself, so a row that is added there and not to the manifest is a
 * promise the app does not keep.
 */
function promisedEvents(appRoot: string): PromisedEvent[] {
  const modulesDirectory = join(appRoot, handlersDirectory, 'modules');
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
 * @param app the app the manifest is read from
 * @param event the event, such as `avi:jira:created:issue`
 * @returns the handler of the function the trigger names, or `null` when no
 *   trigger subscribes to the event
 */
function handlerOfEvent(app: ValidatedApp, event: string): string | null {
  const triggers = app.manifest.modules?.trigger ?? [];
  const functions = app.manifest.modules?.function ?? [];

  const trigger = triggers.find((candidate) => candidate.events.includes(event));
  if (trigger === undefined) return null;
  const module = functions.find((candidate) => candidate.key === trigger.function);
  return module?.handler ?? null;
}

/**
 * The scopes of the pull request family — the scopes of an app that lives in
 * a Bitbucket workspace.
 */
const PULL_REQUEST_SCOPES = [
  'read:pullrequest:bitbucket',
  'write:pullrequest:bitbucket',
  'read:repository:bitbucket',
];

/**
 * The scopes of the site family — the scopes of an app that lives on a site.
 */
const SITE_SCOPES = [
  'read:jira-work',
  'write:jira-work',
  'read:page:confluence',
  'read:graph:issue:jira',
  'read:graph:team:atlassian',
];

/**
 * The files of an app that are not tests.
 */
function sourceFiles(appRoot: string): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) files.push(full);
    }
  };
  walk(join(appRoot, handlersDirectory));
  return files;
}

/** The apps, validated by the platform's own package. */
const validated: ValidatedApp[] = await Promise.all(
  apps.map(async (app) => {
    const root = join(repoRoot, app.directory);
    const answer = await validate(false, join(root, 'manifest.yml'));
    return {
      app,
      root,
      manifest: (answer.manifestObject?.typedContent ?? {}) as unknown as ManifestView,
      errors: answer.errors ?? [],
      success: answer.success,
    };
  }),
);

describe.each(validated)('the manifest of $app.name', (app) => {
  const functions = app.manifest.modules?.function ?? [];
  const triggers = app.manifest.modules?.trigger ?? [];
  const scheduledTriggers = app.manifest.modules?.scheduledTrigger ?? [];
  const scopes = app.manifest.permissions?.scopes ?? [];

  it('lets the bundler emit the code of the app', () => {
    // The bundler of the platform reads the app's own `tsconfig.json`, and
    // the settings of the repository say `noEmit` — the settings of a
    // typecheck. An app that inherits them is bundled into nothing, and the
    // deploy fails with "TypeScript emitted no output" for every handler.
    const tsconfig = JSON.parse(readFileSync(join(app.root, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { noEmit?: boolean };
    };

    expect(tsconfig.compilerOptions?.noEmit).toBe(false);
  });

  it('passes the validation of the platform', () => {
    expect(app.errors).toEqual([]);
    expect(app.success).toBe(true);
  });

  it('names a handler that exports what the manifest names', () => {
    const broken: string[] = [];

    for (const module of functions) {
      const handler = module.handler ?? '';
      const file = handlerFile(app.root, handler);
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
    const missing = (app.manifest.resources ?? [])
      .filter((resource) => !existsSync(join(app.root, resource.path)))
      .map((resource) => resource.key);

    expect(missing).toEqual([]);
  });

  it('names a function that the app declares', () => {
    const declared = functions.map((module) => ({ key: module.key }));
    const broken: string[] = [];

    for (const [moduleType, entries] of Object.entries(app.manifest.modules ?? {})) {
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
    expect(app.manifest.permissions?.external).toBeUndefined();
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
    expect(timed.map((module) => module.key)).toEqual(
      app.app.directory === 'apps/bitbucket' ? ['pranata-watch-sweep'] : [],
    );
    if (timed.length > 0) expect(timed[0]?.timeoutSeconds).toBe(30);
  });

  it('subscribes to every event a module promises', () => {
    const broken: string[] = [];

    for (const promised of promisedEvents(app.root)) {
      const handler = handlerOfEvent(app, promised.event);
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
    const unwired = moduleEventHandlers(app.root).filter((handler) => !wired.has(handler));

    expect(unwired).toEqual([]);
  });
});

describe('the split of the two apps', () => {
  const bitbucket = validated.find((app) => app.app.directory === 'apps/bitbucket');
  const site = validated.find((app) => app.app.directory === 'apps/site');

  it('holds the pull request app to the pull request scopes', () => {
    const scopes = bitbucket?.manifest.permissions?.scopes ?? [];

    expect(scopes).toContain('read:pullrequest:bitbucket');
    expect(scopes).toContain('write:pullrequest:bitbucket');
    expect(scopes).toContain('read:repository:bitbucket');
  });

  it('holds the site app to the site scopes', () => {
    const scopes = site?.manifest.permissions?.scopes ?? [];

    for (const scope of SITE_SCOPES) expect(scopes).toContain(scope);
    expect(scopes).toContain('read:graph:issue:jira');
    expect(scopes).toContain('read:graph:team:atlassian');
  });

  it('keeps a pull request scope and a site scope out of the same app', () => {
    for (const app of validated) {
      const scopes = app.manifest.permissions?.scopes ?? [];
      const pullRequest = scopes.filter((scope) => PULL_REQUEST_SCOPES.includes(scope));
      const siteScopes = scopes.filter((scope) => SITE_SCOPES.includes(scope));

      expect(
        pullRequest.length > 0 && siteScopes.length > 0,
        `${app.app.name} holds a pull request scope and a site scope at the same time`,
      ).toBe(false);
    }
  });

  it('holds each app to the app id it is registered under', () => {
    // The app id is what the platform reads: a deploy writes the manifest of
    // the app that carries the id. Two apps that share an id are one app, and
    // an id that is not a real one cannot be deployed at all.
    const ids = validated.map((app) => app.manifest.app?.id ?? '');

    for (const id of ids) {
      expect(id).toMatch(
        /^ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never calls a site from the app that may not read one', () => {
    if (bitbucket === undefined) return;

    const calls = sourceFiles(bitbucket.root)
      .map((file) => readFileSync(file, 'utf8'))
      .filter((source) => source.includes('requestJira') || source.includes('requestConfluence'));

    expect(calls).toEqual([]);
  });

  it('never calls a pull request from the app that may not read one', () => {
    if (site === undefined) return;

    const calls = sourceFiles(site.root)
      .map((file) => readFileSync(file, 'utf8'))
      .filter((source) => source.includes('requestBitbucket'));

    expect(calls).toEqual([]);
  });
});
