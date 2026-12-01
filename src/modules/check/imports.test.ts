import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * What the merge gate may import.
 *
 * The merge check runs on the merge path, so the rule is that it reads the
 * key-value store and nothing else: no model, no API, no database, and no
 * credit spent on the way to a merge decision. The rule is checked on the
 * **import chain** and not on one file, because the module that touches the
 * platform is one hop away from the handler: a client or a reasoning layer
 * imported into the store would reach the merge path without the handler
 * itself ever naming it.
 *
 * The test starts from the manifest, so rebinding the merge check to another
 * entry file is covered as well. What the packages themselves pull in is not
 * examined: `@forge/kvs` depends on `@forge/api`, so "reads the store only"
 * is a statement about the code of the app, not about its bundle.
 */

const APP = fileURLToPath(new URL('../../..', import.meta.url));
const SRC = path.join(APP, 'src');
const MANIFEST = readFileSync(path.join(APP, 'manifest.yml'), 'utf8');

/** The handler of every function, by function key. */
function handlersByKey(): Map<string, string> {
  const handlers = new Map<string, string>();
  for (const match of MANIFEST.matchAll(/^\s*- key: (\S+)\n\s+handler: (\S+)/gm)) {
    handlers.set(match[1] ?? '', match[2] ?? '');
  }
  return handlers;
}

/** The entry file of the module with this key. */
function entryOfModule(moduleKey: string): string {
  const lines = MANIFEST.split('\n');
  const literalKey = moduleKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const keyLine = new RegExp(`^\\s*- key: ${literalKey}\\s*$`);
  const start = lines.findIndex((line) => keyLine.test(line));
  if (start === -1) throw new Error(`module ${moduleKey} is not in the manifest`);

  const indent = lines[start]?.match(/^\s*/)?.[0].length ?? 0;
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const lineIndent = line.match(/^\s*/)?.[0].length ?? 0;
    if (line.trim() !== '' && lineIndent <= indent) break;
    block.push(line);
  }

  const functionKey = block.join('\n').match(/^\s*function: (\S+)\s*$/m)?.[1];
  const handler = functionKey === undefined ? undefined : handlersByKey().get(functionKey);
  if (functionKey === undefined || handler === undefined) {
    throw new Error(`module ${moduleKey} is bound to no function`);
  }
  const [file, exported] = handler.split('.');
  const entry = path.join(SRC, `${file}.ts`);
  if (file === undefined || exported === undefined || !existsSync(entry)) {
    throw new Error(`module ${moduleKey} resolves to no entry file`);
  }
  return entry;
}

/**
 * Every `@forge/*` package a file reaches, directly or through the relative
 * imports it resolves to.
 *
 * The walk is not only about the platform packages: it also collects the
 * packages outside them, so that a module which could reach the network on
 * its own is named rather than passed over.
 */
function reachablePackages(file: string): { forge: Set<string>; outside: Set<string>; files: string[] } {
  const visited = new Set<string>();
  const forge = new Set<string>();
  const outside = new Set<string>();
  // Static, bare, dynamic and CommonJS forms alike, with or without a space
  // before the specifier (`from'@forge/sql'` is an import too), in single
  // quotes, double quotes or backticks.
  const IMPORT = /(?:\bfrom\s*|\bimport\s*|\bimport\(\s*|\brequire\(\s*)[`'"]([^`'"]+)[`'"]/g;

  const visit = (current: string): void => {
    if (visited.has(current)) return;
    visited.add(current);
    const source = readFileSync(current, 'utf8');
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      // A specifier never holds a space. Prose in a comment does — "from
      // 'a new diff needs an answer'" is a sentence, not an import.
      if (/\s/.test(specifier)) continue;
      if (specifier.startsWith('.')) {
        const target = path.resolve(path.dirname(current), specifier);
        const resolved = [`${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')].find((candidate) =>
          existsSync(candidate),
        );
        if (resolved === undefined) {
          throw new Error(`${path.relative(APP, current)} imports ${specifier}, which resolves to no file`);
        }
        visit(resolved);
      } else if (specifier.startsWith('@forge/')) {
        forge.add(specifier.split('/').slice(0, 2).join('/'));
      } else {
        outside.add(specifier);
      }
    }
  };

  visit(file);
  return { forge, outside, files: [...visited] };
}

/**
 * The packages outside the platform that the merge path may reach.
 *
 * An **allowlist**, not a denylist: `node:crypto` is the one, because the
 * store hashes a diff with it. A list of the packages that must not be
 * there would leave every package nobody thought of — a database driver, a
 * client of an HTTP library — free to sit behind the handler.
 */
const ALLOWED_OUTSIDE = new Set(['node:crypto']);

describe('what the merge gate may import', () => {
  it('lets the merge check reach the key-value store and nothing else', () => {
    expect(reachablePackages(entryOfModule('pranata-merge-check')).forge).toEqual(new Set(['@forge/kvs']));
  });

  it('lets the merge check reach no package outside the platform but the one', () => {
    const { outside } = reachablePackages(entryOfModule('pranata-merge-check'));

    expect(outside).toEqual(ALLOWED_OUTSIDE);
  });

  it('lets the merge check make no call to the network of its own', () => {
    // A `fetch(` is not an import, so the walk cannot see it: every file the
    // handler reaches is read and looked for one.
    const { files } = reachablePackages(entryOfModule('pranata-merge-check'));

    for (const file of files) {
      expect(readFileSync(file, 'utf8'), `${file} may not fetch`).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it('reads the manifest, so a module that is not bound is an error rather than a pass', () => {
    expect(() => entryOfModule('pranata-not-a-module')).toThrow('is not in the manifest');
  });
});
