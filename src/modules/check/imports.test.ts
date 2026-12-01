import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
function handlersByKey(manifest: string): Map<string, string> {
  const handlers = new Map<string, string>();
  for (const match of manifest.matchAll(/^\s*- key: (\S+)\n\s+handler: (\S+)/gm)) {
    handlers.set(match[1] ?? '', match[2] ?? '');
  }
  return handlers;
}

/** The entry file of the module with this key. */
function entryOfModule(moduleKey: string, manifest: string = MANIFEST): string {
  const lines = manifest.split('\n');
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
  const handler = functionKey === undefined ? undefined : handlersByKey(manifest).get(functionKey);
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
 * The source without its comments.
 *
 * A comment may hold anything — a sentence about an import, an example of a
 * call — and none of it is code. The scanner walks the source and keeps what
 * is code: a string, a template, a regular expression and a comment are each
 * read as a whole, so a `/` inside a pattern is not taken for the start of a
 * comment and a quote inside a pattern is not taken for the start of a
 * string.
 *
 * @param source the source to read
 * @returns the source with every comment replaced by spaces
 */
function codeOnly(source: string): string {
  let out = '';
  let index = 0;
  // A `/` after one of these is the start of a regular expression; after
  // anything else it is a division.
  const BEFORE_EXPRESSION = /[(,=:[!&|?{};+\-*%^~<>]/;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', index);
      const stop = end === -1 ? source.length : end;
      out += ' '.repeat(stop - index);
      index = stop;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(index, stop).replace(/[^\n]/g, ' ');
      index = stop;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      let cursor = index + 1;
      while (cursor < source.length) {
        const current = source[cursor];
        if (current === '\\') {
          cursor += 2;
          continue;
        }
        if (current === char) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      out += source.slice(index, cursor);
      index = cursor;
      continue;
    }
    if (char === '/') {
      const previous = out.replace(/\s+$/, '').slice(-1);
      if (previous === '' || BEFORE_EXPRESSION.test(previous)) {
        let cursor = index + 1;
        let inClass = false;
        while (cursor < source.length) {
          const current = source[cursor];
          if (current === '\\') {
            cursor += 2;
            continue;
          }
          if (current === '[') inClass = true;
          else if (current === ']') inClass = false;
          else if (current === '/' && !inClass) {
            cursor += 1;
            break;
          }
          cursor += 1;
        }
        out += source.slice(index, cursor);
        index = cursor;
        continue;
      }
    }

    out += char;
    index += 1;
  }
  return out;
}

/**
 * Whether an argument of a dynamic import is one plain name.
 *
 * A name the walk can follow is a string and nothing else. A name that is
 * **computed** — a concatenation, a condition, a template that holds
 * something in it — is not a name the walk can read, whatever it starts
 * with: `import('' + '@forge/llm')` is as unreadable as
 * `import(specifier)`.
 *
 * @param argument what the call was given
 * @returns whether the argument is one plain, non-empty name
 */
function isPlainName(argument: string): boolean {
  if (argument.length === 0) return false;
  if (argument.includes('${')) return false;
  return /^'[^']*'$/.test(argument) || /^"[^"]*"$/.test(argument) || /^`[^`]*`$/.test(argument);
}

/**
 * Every `@forge/*` package a file reaches, directly or through the relative
 * imports it resolves to.
 *
 * The walk is not only about the platform packages: it also collects the
 * packages outside them, so that a module which could reach the network on
 * its own is named rather than passed over.
 *
 * A module whose name is **computed** cannot be followed, so the walk
 * refuses to guess: it throws, because a walk that passed over what it
 * could not read would be a pass that proves nothing.
 */
function reachablePackages(file: string): { forge: Set<string>; outside: Set<string>; files: string[] } {
  const visited = new Set<string>();
  const forge = new Set<string>();
  const outside = new Set<string>();
  // Static, bare, dynamic and CommonJS forms alike, with or without a space
  // before the specifier (`from'@forge/sql'` is an import too), and with or
  // without a space before the parenthesis (`import ('@forge/sql')`), in
  // single quotes, double quotes or backticks. A name that follows a dot is
  // a member of something else, not an import.
  const IMPORT =
    /(?:\bfrom\s*|(?<![.\w$])\bimport\s*|(?<![.\w$])\bimport\s*\(\s*|(?<![.\w$])\brequire\s*\(\s*)[`'"]([^`'"]+)[`'"]/g;
  // The dynamic forms on their own, so that the argument can be looked at.
  const DYNAMIC = /(?<![.\w$])\b(?:import|require)\s*\(\s*([^)]*)\)/g;

  const visit = (current: string): void => {
    if (visited.has(current)) return;
    visited.add(current);
    const source = codeOnly(readFileSync(current, 'utf8'));
    for (const match of source.matchAll(DYNAMIC)) {
      const argument = (match[1] ?? '').trim();
      if (isPlainName(argument)) continue;
      throw new Error(
        `${path.relative(APP, current)} loads a module whose name is computed, which the walk cannot follow`,
      );
    }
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
 * Whether a file makes a call to the network of its own.
 *
 * A `fetch(` is not an import, so the walk cannot see it: every file the
 * handler reaches is read and looked for one. A comment that mentions one is
 * not a call, so the comment is taken away first.
 *
 * @param file the file to look at
 * @returns whether the file calls `fetch`
 */
function fetchesIn(file: string): boolean {
  return /\bfetch\s*\(/.test(codeOnly(readFileSync(file, 'utf8')));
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
    const { files } = reachablePackages(entryOfModule('pranata-merge-check'));

    for (const file of files) {
      expect(fetchesIn(file), `${file} may not fetch`).toBe(false);
    }
  });

  it('reads the manifest, so a module that is not bound is an error rather than a pass', () => {
    expect(() => entryOfModule('pranata-not-a-module')).toThrow('is not in the manifest');
  });

  it('refuses a module that is bound to no function', () => {
    const manifest = ['modules:', '  - key: pranata-broken', '    function: not-a-function'].join('\n');

    expect(() => entryOfModule('pranata-broken', manifest)).toThrow('is bound to no function');
  });

  it('refuses a module whose entry file is not there', () => {
    const manifest = [
      'modules:',
      '  - key: pranata-gone',
      '    function: gone',
      'functions:',
      '  - key: gone',
      '    handler: modules/check/gone.gone',
    ].join('\n');

    expect(() => entryOfModule('pranata-gone', manifest)).toThrow('resolves to no entry file');
  });
});

describe('the walk itself', () => {
  /** A file written for one test, and taken away again after it. */
  function withFile(content: string, body: (file: string) => void): void {
    const directory = mkdtempSync(path.join(tmpdir(), 'pranata-imports-'));
    const file = path.join(directory, 'sample.ts');
    writeFileSync(file, content, 'utf8');

    try {
      body(file);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  /** Two files written for one test, the second imported by the first. */
  function withFiles(
    files: Record<string, string>,
    body: (first: string, second: string) => void,
  ): void {
    const directory = mkdtempSync(path.join(tmpdir(), 'pranata-imports-'));
    const written = Object.entries(files).map(([name, content]) => {
      const file = path.join(directory, name);
      writeFileSync(file, content, 'utf8');
      return file;
    });

    try {
      body(written[0] ?? '', written[1] ?? '');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  it('sees a call to the network in a file', () => {
    withFile('const answer = await fetch("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('sees a call to the network written with a space', () => {
    withFile('const answer = await fetch ("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('does not see a call to the network in a comment', () => {
    // A comment that mentions a call is not a call, and the guard must not
    // fail over a sentence.
    withFile('// the old code did: await fetch("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(false);
    });
  });

  it('does not see a module in a comment', () => {
    withFile('// the old code did: await import("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set());
    });
  });

  it('does not see a module that a member of something else loads', () => {
    withFile('const answer = helper.import("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set());
    });
  });

  it('sees a module whose name is computed, and refuses to follow it', () => {
    // The walk cannot know what a computed name holds, so a file that has
    // one is an error rather than a pass.
    withFile('const client = await import(specifier);\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a module whose name is a concatenation, and refuses to follow it', () => {
    // The name starts with a quote, and it is still not a name: the walk
    // must not be fooled by the first character.
    withFile('const client = await import("" + "@forge/llm");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a module whose name is a condition, and refuses to follow it', () => {
    withFile('const client = await import("node:crypto" && "@forge/llm");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a module whose name is a template that holds something in it', () => {
    withFile('const client = await import(`@forge/kvs/${name}`);\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a module loaded with a space before the parenthesis', () => {
    withFile('const client = await import ("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module loaded with a literal name', () => {
    withFile('const client = await import("@forge/llm");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/llm']));
    });
  });

  it('follows a module loaded with a literal name by `require`', () => {
    withFile('const client = require("@forge/llm");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/llm']));
    });
  });

  it('refuses a module loaded by `require` with a computed name', () => {
    withFile('const client = require(name);\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees an import written without a space', () => {
    withFile("import { thing } from'@forge/sql';\n", (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a file that imports another file', () => {
    // The walk is a walk: a package behind a second file is behind the
    // first one too.
    withFiles(
      {
        'first.ts': 'import { thing } from "./second";\n',
        'second.ts': 'import { other } from "@forge/sql";\n',
      },
      (first) => {
        expect(reachablePackages(first).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('refuses an import that names no file', () => {
    withFile('import { thing } from "./no-such-file";\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('resolves to no file');
    });
  });
});
