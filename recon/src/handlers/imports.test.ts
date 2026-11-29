import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Each Forge function is bundled from its own entry file. These tests follow
 * relative imports from an entry and fail as soon as a package that function
 * must not contain becomes reachable, so that "the merge check reads KVS only"
 * and "the pull request panel cannot spend credits" hold of the bundles and
 * not only of the code that looks obvious today.
 */

const SRC = fileURLToPath(new URL('..', import.meta.url));

function entry(name: string): string {
  return path.join(SRC, 'handlers', name);
}

/** Every `@forge/*` package reachable from a file through its relative imports. */
function reachableForgePackages(file: string): Set<string> {
  const visited = new Set<string>();
  const packages = new Set<string>();

  const visit = (current: string): void => {
    if (visited.has(current)) return;
    visited.add(current);
    const source = readFileSync(current, 'utf8');
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      if (specifier.startsWith('@forge/')) {
        packages.add(specifier);
      } else if (specifier.startsWith('.')) {
        const target = path.resolve(path.dirname(current), specifier);
        const resolved = [`${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')].find((candidate) =>
          existsSync(candidate),
        );
        if (resolved !== undefined) visit(resolved);
      }
    }
  };

  visit(file);
  return packages;
}

describe('what each Forge function can reach', () => {
  it('lets the merge check reach the key-value store and nothing else', () => {
    expect(reachableForgePackages(entry('mergeCheck.ts'))).toEqual(new Set(['@forge/kvs']));
  });

  it('lets the event capture reach the key-value store and nothing else', () => {
    expect(reachableForgePackages(entry('prEvent.ts'))).toEqual(new Set(['@forge/kvs']));
  });

  it('keeps the LLM SDK out of the pull request panel', () => {
    expect(reachableForgePackages(entry('panelResolver.ts')).has('@forge/llm')).toBe(false);
  });

  it('keeps the LLM SDK in the admin page resolver', () => {
    expect(reachableForgePackages(entry('adminResolver.ts')).has('@forge/llm')).toBe(true);
  });

  it('follows imports more than one level deep, so a helper cannot smuggle one in', () => {
    expect([...reachableForgePackages(entry('actions.ts'))].sort()).toEqual(['@forge/api']);
  });
});
