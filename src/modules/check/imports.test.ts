import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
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
 *
 * The source is read with the **compiler's own parser**, not with a pattern
 * of the reviewer's own: a hand-written scanner cannot tell a comment from a
 * string from a regular expression, and the two mistakes it makes are the
 * two that matter — it hides an import that is really there, and it fails
 * over a sentence that is not. The parser knows the difference.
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
 * What one file says about the modules it loads.
 *
 * The names are the ones the file names outright. A module whose name is
 * **computed** is not one of them — the walk cannot follow it — so it is
 * reported apart, and the walk refuses rather than passes over it.
 */
interface FileLoads {
  /** The names of the modules the file loads outright. */
  names: string[];
  /** The modules the file loads under a name nobody can read. */
  computed: string[];
  /** Whether the file calls the network of its own. */
  fetches: boolean;
}

/**
 * The globals that reach the network on their own.
 *
 * `fetch` is the one everybody knows; `WebSocket` is the other one the
 * runtime of the app has, and a file that mentions either of them may open a
 * connection without an import that the walk could see.
 */
const NETWORK_GLOBALS = new Set(['fetch', 'WebSocket']);

/**
 * The globals that run code the walk cannot read.
 *
 * `eval` and `new Function` take code as a **string**, so what they load is
 * written in a string and not in the import the walk reads. A file that
 * reaches for them loads a module whose name the walk cannot follow.
 */
const RUNS_CODE_GLOBALS = new Set(['eval', 'Function']);

/**
 * The members that load a built-in module of the runtime without an import.
 *
 * `process.getBuiltinModule` names a built-in of the runtime the app runs
 * on, and `process.binding` and `process.dlopen` reach further into it. None
 * of them is an import the walk can follow, so a file that reaches for them
 * is refused.
 */
const BUILTIN_LOADERS = new Set(['getBuiltinModule', 'binding', 'dlopen']);

/**
 * The globals whose members are a way out of the walk.
 *
 * `globalThis`, `process` and `module` hold the ways the runtime offers to
 * reach a module or the network. A name that is **computed** on one of them
 * is a name the walk cannot read, so it is refused.
 */
const GLOBAL_OBJECTS = new Set(['globalThis', 'process', 'module']);

/**
 * What a file loads, read by the compiler's own parser.
 *
 * The parser is asked for every way a module can be loaded and for every
 * way the network can be called: a plain import, a re-export, the `import =`
 * form, a dynamic import, a `require` — bare, on a namespace, in brackets —
 * and a `fetch` however it is written, including one that is only held in a
 * variable. A name that is computed is refused, and a `require` that is
 * held rather than called is refused too: the walk cannot know what it
 * would load.
 *
 * The walk is strict about the shapes it cannot read rather than about the
 * ones it can: a `require` on a namespace, a `require` in brackets and a
 * `require` that is only held are all the same name to the walk, and it
 * refuses the held one and reads the called one.
 *
 * @param file the file to read
 * @returns the modules it loads and whether it calls the network
 */
function loadsOf(file: string): FileLoads {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const computed: string[] = [];
  /** The nodes that name a `require` that is **called**, and so is read. */
  const calledRequire = new Set<ts.Node>();
  let fetches = false;

  /** The name of an argument, when it is one plain name. */
  const nameOf = (argument: ts.Expression | undefined): string | null => {
    if (argument === undefined) return null;
    if (ts.isStringLiteral(argument)) return argument.text;
    if (ts.isNoSubstitutionTemplateLiteral(argument)) return argument.text;
    return null;
  };

  /** The expression of a call, without the parentheses and the assertions. */
  const calleeOf = (expression: ts.Expression): ts.Expression => {
    let current = expression;
    while (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
    }
    return current;
  };

  /** Whether a name is one the walk knows how to read. */
  const isNamed = (expression: ts.Expression, name: string): boolean =>
    (ts.isIdentifier(expression) && expression.text === name) ||
    (ts.isPropertyAccessExpression(expression) && expression.name.text === name) ||
    (ts.isElementAccessExpression(expression) &&
      nameOf(expression.argumentExpression) === name);

  /**
   * Whether a name is the name of a property rather than the name of a
   * thing the code holds.
   *
   * `obj.require` and `{ require: 1 }` name a property; the walk must not
   * take them for a `require` that is only held.
   */
  const isPropertyName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (parent === undefined) return false;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
    if (ts.isPropertySignature(parent) && parent.name === node) return true;
    if (ts.isMethodSignature(parent) && parent.name === node) return true;
    if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
    return false;
  };

  /** Whether a name is a name in a type, and so is not a thing at runtime. */
  const isTypeName = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (parent === undefined) return false;
    return ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent);
  };

  /** Whether an expression is one of the globals that hold a way out. */
  const isGlobalObject = (expression: ts.Expression): boolean =>
    ts.isIdentifier(expression) && GLOBAL_OBJECTS.has(expression.text);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier !== undefined && ts.isStringLiteral(specifier)) {
        names.push(specifier.text);
      }
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      // `import x = require('y')` — the module is named by the reference,
      // which is either the name itself or a call of `require`.
      const expression = node.moduleReference.expression;
      const call = ts.isCallExpression(expression) ? expression : undefined;
      const callee = call === undefined ? undefined : calleeOf(call.expression);
      const name =
        call === undefined
          ? nameOf(expression)
          : isNamed(callee ?? expression, 'require')
            ? nameOf(call.arguments[0])
            : null;
      if (name !== null && name.length > 0) {
        names.push(name);
      } else {
        computed.push('an import');
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = calleeOf(node.expression);
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        const name = nameOf(node.arguments[0]);
        // A name of nothing is not a name: no module has that name.
        if (name === null || name.length === 0) computed.push('an import');
        else names.push(name);
      } else if (isNamed(callee, 'require')) {
        const name = nameOf(node.arguments[0]);
        if (name === null || name.length === 0) computed.push('a require');
        else names.push(name);
        // A `require` that is called is read; the nodes that name it are
        // marked, so that they are not mistaken for one that is held.
        calledRequire.add(callee);
        if (ts.isPropertyAccessExpression(callee)) calledRequire.add(callee.name);
      } else if (isNamed(callee, 'fetch')) {
        fetches = true;
      }
    }
    if (ts.isNewExpression(node)) {
      // `new Function(...)` runs code that is written in a string.
      if (isNamed(calleeOf(node.expression), 'Function')) computed.push('an import');
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === 'require') {
        // A `require` on a namespace is read when it is called, and refused
        // when it is only held: the walk cannot know what it would load.
        if (!calledRequire.has(node)) computed.push('a require');
      }
      if (BUILTIN_LOADERS.has(node.name.text)) {
        // A built-in of the runtime, loaded without an import.
        computed.push('an import');
      }
      if (node.name.text === 'constructor') {
        // The constructor of a function, reached without naming `Function`.
        computed.push('an import');
      }
    }
    if (ts.isElementAccessExpression(node)) {
      const named = nameOf(node.argumentExpression);
      if (named === 'require' && !calledRequire.has(node)) computed.push('a require');
      if (named !== null && NETWORK_GLOBALS.has(named)) fetches = true;
      if (named !== null && RUNS_CODE_GLOBALS.has(named)) computed.push('an import');
      if (named !== null && BUILTIN_LOADERS.has(named)) computed.push('an import');
      if (named === 'constructor') computed.push('an import');
      if (named === null && isGlobalObject(node.expression)) {
        // A name that is computed on a global that holds a way out: the walk
        // cannot read it, and it may be any name at all.
        computed.push('an import');
      }
    }
    if (ts.isBindingElement(node) && node.propertyName !== undefined) {
      // A name that is computed in a binding — `{ ['require']: r } = module`
      // — is a name the walk cannot read.
      if (!ts.isIdentifier(node.propertyName) && !ts.isStringLiteral(node.propertyName)) {
        computed.push('a require');
      }
    }
    if (ts.isIdentifier(node)) {
      if (NETWORK_GLOBALS.has(node.text)) {
        // Any mention of a global of the network is a call the walk cannot
        // rule out: one that is only held in a variable is still one that
        // can be called.
        fetches = true;
      }
      if (RUNS_CODE_GLOBALS.has(node.text) && !isPropertyName(node) && !isTypeName(node)) {
        // A global that runs code: what it loads is written in a string.
        computed.push('an import');
      }
      if (node.text === 'require') {
        // A `require` that is called is read; a `require` that is only
        // held is a name the walk cannot follow.
        if (!isPropertyName(node) && !isTypeName(node) && !calledRequire.has(node)) {
          computed.push('a require');
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return { names, computed, fetches };
}

/**
 * The file a relative import names.
 *
 * The candidates are the file itself, the TypeScript file of the same name,
 * the file of JavaScript of the same name, and the file of a directory. A
 * name written with a `.js` extension names the TypeScript file of the same
 * name, which is what the compiler does.
 *
 * A declaration of types is read **after** the files that run: a `.d.ts`
 * beside a `.js` names the same module, and the declaration is the one that
 * cannot load anything — reading it would let the file that does load
 * something go unseen.
 *
 * A candidate that is a **directory** is not a file: `existsSync` says yes
 * to a directory, and the walk would then read a directory as a file. Only
 * a regular file may answer.
 *
 * @param from the file that holds the import
 * @param specifier the name the import holds
 * @returns the file, or `null` when the name resolves to no file
 */
function resolveRelative(from: string, specifier: string): string | null {
  const target = path.resolve(path.dirname(from), specifier);
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    `${target}.js`,
    `${target}.jsx`,
    `${target}.mjs`,
    `${target}.cjs`,
    `${target}.d.ts`,
    path.join(target, 'index.ts'),
    path.join(target, 'index.tsx'),
    path.join(target, 'index.js'),
  ];
  if (target.endsWith('.js')) {
    candidates.unshift(`${target.slice(0, -'.js'.length)}.ts`);
  }
  return (
    candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
  );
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

  const visit = (current: string): void => {
    if (visited.has(current)) return;
    visited.add(current);
    const loads = loadsOf(current);
    if (loads.computed.length > 0) {
      throw new Error(
        `${path.relative(APP, current)} loads a module whose name is computed, which the walk cannot follow`,
      );
    }
    for (const specifier of loads.names) {
      if (specifier.startsWith('.')) {
        const resolved = resolveRelative(current, specifier);
        if (resolved === null) {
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
 * handler reaches is read and looked for one. A sentence about a call is not
 * a call, and the parser knows the difference.
 *
 * @param file the file to look at
 * @returns whether the file calls `fetch`
 */
function fetchesIn(file: string): boolean {
  return loadsOf(file).fetches;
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

    // The rule is that every package outside the platform is on the list, and
    // not that the list is exactly what the chain reaches today: a chain
    // that stops reaching one of them is a safe change, and a test that
    // failed over it would teach people to edit the list instead.
    for (const name of outside) {
      expect(ALLOWED_OUTSIDE.has(name), `${name} may not be reached from the merge path`).toBe(true);
    }
    expect([...ALLOWED_OUTSIDE]).toEqual(['node:crypto']);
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
  function withFile(content: string, body: (file: string) => void, name = 'sample.ts'): void {
    const directory = mkdtempSync(path.join(tmpdir(), 'pranata-imports-'));
    const file = path.join(directory, name);
    writeFileSync(file, content, 'utf8');

    try {
      body(file);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  /** Two files written for one test, the second imported by the first. */
  function withFiles(files: Record<string, string>, body: (first: string, second: string) => void): void {
    const directory = mkdtempSync(path.join(tmpdir(), 'pranata-imports-'));
    const written = Object.entries(files).map(([name, content]) => {
      const file = path.join(directory, name);
      mkdirSync(path.dirname(file), { recursive: true });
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

  it('sees a call to the network written as an optional call', () => {
    withFile('const answer = await fetch?.("https://example.com");\n', (file) => {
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

  it('does not see a call to the network in a block comment', () => {
    withFile('/* the old code did: await fetch("https://example.com"); */\n', (file) => {
      expect(fetchesIn(file)).toBe(false);
    });
  });

  it('does not see a call to the network in a string', () => {
    withFile('const sentence = "call fetch( to reach the network";\n', (file) => {
      expect(fetchesIn(file)).toBe(false);
    });
  });

  it('does not see a module in a comment', () => {
    withFile('// the old code did: await import("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set());
    });
  });

  it('does not see a module in a string', () => {
    withFile('const sentence = "import(x) is not an import";\n', (file) => {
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

  it('sees a module whose name is nothing at all, and refuses to follow it', () => {
    // No module has that name.
    withFile('const client = await import("");\n', (file) => {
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

  it('sees a module that comes after a regular expression', () => {
    // A regular expression may hold anything, and the walk must see what
    // comes after it.
    withFile(
      ['const pattern = /^[-`"\\/]/;', 'import { thing } from "@forge/sql";', ''].join('\n'),
      (file) => {
        expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('sees a module that comes after a division', () => {
    withFile(['const half = count++ / 2;', 'import { thing } from "@forge/sql";', ''].join('\n'), (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('sees a module that comes after a template that holds a template', () => {
    withFile(
      ['const name = `a ${`b ${c}`} d`;', 'import { thing } from "@forge/sql";', ''].join('\n'),
      (file) => {
        expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
      },
    );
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

  it('follows a file named with a `.js` extension', () => {
    // The compiler reads `./second.js` as the file `./second.ts`.
    withFiles(
      {
        'first.ts': 'import { thing } from "./second.js";\n',
        'second.ts': 'import { other } from "@forge/sql";\n',
      },
      (first) => {
        expect(reachablePackages(first).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('follows a module that is re-exported', () => {
    withFile('export { thing } from "@forge/sql";\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module that is re-exported with a star', () => {
    withFile('export * from "@forge/sql";\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module that is imported with the `import =` form', () => {
    withFile('import client = require("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module that is loaded by a `require` on a namespace', () => {
    withFile('const client = module.require("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module that is loaded by a `require` in parentheses', () => {
    withFile('const client = (require)("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('refuses a `require` that is held rather than called', () => {
    // The walk cannot know what a held `require` would load.
    withFile('const load = require;\nconst client = load("@forge/sql");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a network call that is written on the global', () => {
    withFile('const answer = await globalThis.fetch("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('sees a network call that is written in brackets', () => {
    withFile('const answer = await globalThis["fetch"]("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('sees a network call that is held in a variable', () => {
    // The call is not made here, but the walk cannot rule out that it is
    // made somewhere else.
    withFile('const call = fetch;\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('follows a module loaded under a template that holds nothing', () => {
    withFile('const client = await import(`@forge/sql`);\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('refuses a module loaded with no name at all', () => {
    withFile('const client = await import();\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('does not see a `require` in a comment or in a string', () => {
    withFile('// const client = require("@forge/sql");\nconst sentence = "require(x)";\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set());
    });
  });

  it('follows a file that imports itself', () => {
    // A file that imports itself is a circle, and a walk that followed it
    // would never end.
    withFiles(
      {
        'first.ts': 'import { thing } from "./second";\n',
        'second.ts': 'import { other } from "./first";\nimport { more } from "@forge/sql";\n',
      },
      (first) => {
        expect(reachablePackages(first).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('follows a file that is named by a directory', () => {
    // A directory is not a file: the walk reads the file inside it.
    withFiles(
      {
        'first.ts': 'import { thing } from "./folder";\n',
        'folder/index.ts': 'import { other } from "@forge/sql";\n',
      },
      (first) => {
        expect(reachablePackages(first).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('follows a file that is named by a declaration of types', () => {
    withFiles(
      {
        'first.ts': 'import type { Thing } from "./types";\n',
        'types.d.ts': 'export type Thing = string;\n',
      },
      (first) => {
        expect(reachablePackages(first).outside).toEqual(new Set());
      },
    );
  });

  it('refuses an import that names no file', () => {
    withFile('import { thing } from "./no-such-file";\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('resolves to no file');
    });
  });

  it('follows a module loaded by a `require` in brackets', () => {
    // The name of a `require` in brackets is the name of the `require`.
    withFile('const client = module["require"]("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module loaded by a `require` in a template', () => {
    withFile('const client = module[`require`]("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('refuses a `require` on a namespace that is only held', () => {
    // The walk cannot know what a held `require` would load.
    withFile('const load = module.require;\nconst client = load("@forge/sql");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('refuses a `require` in brackets that is only held', () => {
    withFile('const load = module["require"];\nconst client = load("@forge/sql");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('sees a network call that is written in brackets and only held', () => {
    withFile('const call = globalThis["fetch"];\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('sees a network call that is written in a template', () => {
    withFile('const call = globalThis[`fetch`];\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('follows a module loaded by a `require` under a `satisfies`', () => {
    withFile(
      'const client = (module.require satisfies { require: unknown })("@forge/sql");\n',
      (file) => {
        expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('sees a network call that is written under a `satisfies`', () => {
    withFile(
      'const call = (globalThis["fetch"] satisfies typeof fetch)("https://example.com");\n',
      (file) => {
        expect(fetchesIn(file)).toBe(true);
      },
    );
  });

  it('follows a module that is imported for its side effects alone', () => {
    withFile('import "@forge/sql";\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('follows a module loaded by a `require` under an assertion', () => {
    withFile('const client = (require as typeof require)("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    });
  });

  it('sees a network call that is written under a non-null assertion', () => {
    withFile('const answer = await fetch!("https://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('reads a file that is not TypeScript', () => {
    // The kind of a file is read from its name, so a file of JavaScript and
    // a file of JSX are read the way the compiler reads them.
    withFile('const client = require("@forge/sql");\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    }, 'sample.js');
    withFile('const element = <Thing />;\nimport { other } from "@forge/sql";\n', (file) => {
      expect(reachablePackages(file).forge).toEqual(new Set(['@forge/sql']));
    }, 'sample.tsx');
  });

  it('sees a network call that is made with the other global of the network', () => {
    // The runtime the app runs on has a socket global of its own.
    withFile('const socket = new WebSocket("wss://example.com");\n', (file) => {
      expect(fetchesIn(file)).toBe(true);
    });
  });

  it('refuses a file that runs code the walk cannot read', () => {
    // What `eval` and `new Function` load is written in a string, so the
    // walk cannot follow it.
    withFile('const answer = eval("import(\'@forge/llm\')");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
    withFile('const made = new Function("return import(\'@forge/llm\')");\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
    withFile('const run = globalThis["eval"];\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('does not take a property for a thing the code holds', () => {
    // A property that is named `require` is a property, and a name in a
    // type is not a thing at runtime.
    withFile('const holder = { require: 1 };\nlet maker: Function;\n', (file) => {
      expect(() => reachablePackages(file)).not.toThrow();
    });
  });

  it('refuses a built-in that the runtime loads without an import', () => {
    // `process.getBuiltinModule` names a module of the runtime, and no
    // import of it is written anywhere.
    for (const line of [
      "const built = process.getBuiltinModule('node:https');\n",
      "const built = process.binding('fs');\n",
      "const built = process.dlopen(module, 'fs');\n",
      "const built = process['getBuiltinModule']('node:https');\n",
    ]) {
      withFile(line, (file) => {
        expect(() => reachablePackages(file)).toThrow('whose name is computed');
      });
    }
  });

  it('refuses a constructor that is reached without naming it', () => {
    // `x.constructor` is the constructor of a function, and what it runs is
    // written in a string.
    withFile("const made = thing.constructor('return import(\\'@forge/llm\\')');\n", (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
    withFile("const made = thing['constructor']('return 1');\n", (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('refuses a name that is computed on a global that holds a way out', () => {
    // The name may be any name at all, so the walk cannot read it.
    for (const line of [
      "const call = globalThis['fe' + 'tch'];\n",
      "const built = process['getBuiltin' + 'Module'];\n",
      "const load = module['re' + 'quire'];\n",
    ]) {
      withFile(line, (file) => {
        expect(() => reachablePackages(file)).toThrow('whose name is computed');
      });
    }
  });

  it('refuses a name that is computed in a binding', () => {
    // `{ ['require']: r } = module` takes a `require` out of the module
    // without naming it.
    withFile("const { ['require']: load } = module;\n", (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('reads the file that runs beside a declaration of types', () => {
    // A `.d.ts` beside a `.js` names the same module, and the declaration is
    // the one that cannot load anything.
    withFiles(
      {
        'first.ts': 'import { thing } from "./second";\n',
        'second.d.ts': 'export type Thing = string;\n',
        'second.js': 'const client = require("@forge/sql");\n',
      },
      (first) => {
        expect(reachablePackages(first).forge).toEqual(new Set(['@forge/sql']));
      },
    );
  });

  it('refuses a `require` that is used as a tag of a template', () => {
    // What it loads is written in the template, and not in an import.
    withFile('const client = require`@forge/sql`;\n', (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });

  it('refuses a `Function` that is called without `new`', () => {
    withFile("const made = Function('return import(\\'@forge/llm\\')');\n", (file) => {
      expect(() => reachablePackages(file)).toThrow('whose name is computed');
    });
  });
});
