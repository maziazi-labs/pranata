import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Each Forge function is bundled from the entry file its manifest handler
 * names. These tests start from the manifest, so rebinding a module to another
 * function is covered as well, and fail as soon as the app's own source behind
 * a module imports a package that module must not import. What the packages
 * themselves pull in is not examined: `@forge/kvs` depends on `@forge/api`, so
 * "reads KVS only" is a statement about the merge check's code, not its bundle.
 *
 * This is the Bitbucket half of the recon. The site half (../recon), whose
 * resolver is the only one that can spend credits, has its own copy of this
 * test. No function here may reach the LLM or SQL SDK: this app does not
 * depend on either, and the exact sets asserted below would fail if one
 * appeared behind any module.
 */

const APP = fileURLToPath(new URL('../..', import.meta.url));
const SRC = path.join(APP, 'src');
const MANIFEST = readFileSync(path.join(APP, 'manifest.yml'), 'utf8');

/** The handler of every function, by function key. Reads the layout this manifest uses: `- key:` then `handler:` on the next line. */
function handlersByKey(): Map<string, string> {
  const handlers = new Map<string, string>();
  for (const match of MANIFEST.matchAll(/^\s*- key: (\S+)\n\s+handler: (\S+)/gm)) {
    handlers.set(match[1] ?? '', match[2] ?? '');
  }
  return handlers;
}

/** The entry file of the module with this key. Its block in the manifest names the function it is bound to. */
function entryOfModule(moduleKey: string): string {
  const lines = MANIFEST.split('\n');
  // The whole line, so that `recon-merge-check` does not also match `recon-merge-check-fn`.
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

  // A line of its own, so that prose in a description cannot be read as a binding.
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

/** Every `@forge/*` package a file imports, directly or through the relative imports it resolves to. */
function reachableForgePackages(file: string): Set<string> {
  const visited = new Set<string>();
  const packages = new Set<string>();
  // Static, bare, dynamic and CommonJS forms alike.
  const IMPORT = /(?:\bfrom\s+|\bimport\s+|\bimport\(\s*|\brequire\(\s*)['"]([^'"]+)['"]/g;

  const visit = (current: string): void => {
    if (visited.has(current)) return;
    visited.add(current);
    const source = readFileSync(current, 'utf8');
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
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
        packages.add(specifier.split('/').slice(0, 2).join('/'));
      }
    }
  };

  visit(file);
  return packages;
}

describe('what each manifest module can import', () => {
  it('lets the merge check import the key-value store and nothing else', () => {
    expect(reachableForgePackages(entryOfModule('recon-merge-check'))).toEqual(new Set(['@forge/kvs']));
  });

  it('lets the event capture import the key-value store and nothing else', () => {
    expect(reachableForgePackages(entryOfModule('recon-pr-events'))).toEqual(new Set(['@forge/kvs']));
  });

  it('lets the pull request panel import the API client, the key-value store and the resolver, and nothing else', () => {
    expect(reachableForgePackages(entryOfModule('recon-pr-panel'))).toEqual(
      new Set(['@forge/api', '@forge/kvs', '@forge/resolver']),
    );
  });

  it('lets the ping action reach no @forge/* package at all', () => {
    expect(reachableForgePackages(entryOfModule('recon-ping'))).toEqual(new Set());
  });

  it('reads the manifest, so a module key that is not bound is an error rather than a pass', () => {
    expect(() => entryOfModule('recon-not-a-module')).toThrow('is not in the manifest');
    // A function key that is not a module key is its own entry, and binds nothing.
    expect(() => entryOfModule('recon-resolver')).toThrow('is bound to no function');
  });
});
