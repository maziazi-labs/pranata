import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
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
 *   subscribes to, out of the platform's own table.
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
});
