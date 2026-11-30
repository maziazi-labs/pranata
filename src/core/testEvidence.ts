/**
 * Deterministic test evidence: does a pull request that changes source code
 * also change the test that covers it?
 *
 * This is one of the two checks that may stop a merge, so it has to be
 * exactly reproducible and it has to be right. It therefore answers a
 * question that plain string comparison can answer: for every source file a
 * pull request changes, is there a test file in the same pull request whose
 * name corresponds to it? Nothing here calls a model, reads a disk, or asks
 * the network — the caller fetches, this module decides (R2, R10).
 *
 * ## The correspondence rule
 *
 * A source file `src/summary.js` is covered by a test file when the two
 * share a *base name* once the test file's own test markers are removed.
 * The markers are the ones the languages in use actually write:
 *
 * - `.test` and `.spec` — `tests/summary.test.js`, `src/summary.test.ts`,
 *   `src/__tests__/summary.spec.ts`
 * - `_test` and `_spec` — `test/summary_test.go`, `spec/summary_spec.rb`
 * - a leading `test_` — `test/summary.py`
 * - the `Test`/`Spec` infix of the JVM, C#, PHP, Ruby and Swift languages —
 *   `summaryTest.java`
 * - the end-to-end marker of the browser-test frameworks — `login.cy.ts`
 *
 * Support code covers nothing: a helper, a mock, a fixture, and any file
 * that lives in a support directory (`support`, `helpers`, `fixtures`,
 * `__fixtures__`, `mocks`, `__mocks__`, `testdata`, `test-data`, `plugins`,
 * `utils`) are the code the tests run on, not the test of a source file. A
 * file in such a directory that carries a test marker of its own is still a
 * test.
 *
 * A document and a configuration file are never the evidence of a source
 * file, whatever their name says: `docs/summary.test.md` is documentation
 * and `api.spec.json` is configuration.
 *
 * The directory is deliberately not part of the rule: a test may live next
 * to its source, under `tests/`, or under `spec/`, and all three are the
 * same evidence. The cost of that choice is a known ambiguity — two source
 * files with the same base name in different directories share one test.
 * The alternative, matching on directory shape, breaks on every repository
 * that puts its tests somewhere else, and a check that misses real evidence
 * is worse than one that occasionally accepts a test written for a sibling
 * file with the same name.
 *
 * ## What is not required to carry a test
 *
 * A change that touches nothing but documentation, configuration or assets
 * is exempt, as is a change that touches nothing at all. A lockfile is
 * noise rather than configuration: it changes on every install and says
 * nothing about the change under review. Generated output, vendored code
 * and binaries are ignored for the same reason.
 *
 * A file is *source* when it carries a source-code extension and does not
 * live where tooling lives. The rule is deliberately about the file rather
 * than about a list of blessed directories: a Go repository puts its code
 * under `cmd/`, `pkg/` and `internal/`, a Next.js repository under `app/`
 * and `components/`, and a rule that only knew `src/`, `lib/`, `app/`,
 * `packages/` and `services/` would call all of that "no source file" and
 * quietly pass a pull request that carries no test at all. The directories
 * that are excluded are the ones that hold tooling rather than product code
 * — `script/`, `scripts/`, `tool/`, `tools/`, `bin/`, `fixture/`,
 * `fixtures/`, `benchmark/`, `benchmarks/`, `migration/`, `migrations/`,
 * `mocks/`, `__mocks__/`, `stories/`, `__stories__/`
 * at any depth, and `demo/`, `demos/`, `docs/`, `doc/`, `config/`,
 * `configs/`, `public/`, `static/`, `wwwroot/` at the top level — together
 * with a handful of file names that are build machinery whatever their
 * extension says (`Dockerfile`, `Makefile`, `setup.py`, `jest.setup.ts`).
 *
 * The directories whose names are ordinary words are read at the top level
 * only, because a Java package path `com/example/` is not an examples
 * directory. The exception is `example`/`examples`/`sample`/`samples`/
 * `testdata`: they are read at any depth *unless* a package root (`com`,
 * `org`, `javax`, `edu`) sits above them, so
 * `packages/ui/examples/` is tooling while `src/main/java/com/example/` and
 * `src/main/java/com/example/sample/` are product code.
 *
 * What this module deliberately does not read: a file whose extension is
 * not a source extension (a Vue component, a template, a SQL script) is
 * not product code for the purpose of this check, so a pull request that
 * changes only such files is exempt rather than failed.
 *
 * ## What could not be decided
 *
 * A missing test is only a *defect* in a repository that has tests. So the
 * caller also says whether the repository has test files, and which ones:
 *
 * - `repositoryTestFiles` is a list — the repository has tests, and these are
 *   them. A source file whose test exists but was not changed in this pull
 *   request fails, and the finding names the test that was left behind.
 * - `repositoryTestFiles` is an empty list — the repository has no tests at
 *   all, so no test can be expected alongside a source file. The result is
 *   `skipped`, never a silent pass and never a failure.
 * - `repositoryTestFiles` is `undefined` — the caller could not tell. The
 *   result is `unknown` and says which file it could not decide about
 *   (R9). It is never reported as a pass, because a pass nobody decided on
 *   is the failure mode this project cares about most.
 */

import type { ChangedFileKind, CheckOutcome, CoreFinding } from './types';

/**
 * What a changed path is, as far as this check is concerned.
 *
 * The vocabulary itself lives in `types.ts`, next to the other outcome words,
 * because a file that the checks classify is a domain fact and not a detail
 * of this one check. It is re-exported here so that the callers of this
 * module keep their import path.
 */
export type { ChangedFileKind } from './types';

/** The kinds of finding this check produces. */
export type TestEvidenceFindingKind =
  | 'missing-test'
  | 'test-coverage-unknown'
  | 'repository-has-no-tests'
  | 'no-source-changes';

/** One thing this check found. */
export type TestEvidenceFinding = CoreFinding<TestEvidenceFindingKind>;

/** What this check needs to know about a pull request. */
export interface TestEvidenceInput {
  /** The changed paths of the pull request. */
  changedFiles: string[];
  /**
   * The test files that exist in the repository.
   *
   * `undefined` means the caller could not determine this, an empty array
   * means the repository has no tests at all.
   */
  repositoryTestFiles?: string[] | undefined;
}

/** What this check concluded about a pull request. */
export interface TestEvidenceResult {
  /** Whether the pull request carries the test evidence it should. */
  outcome: CheckOutcome;
  /** The findings, in the order they were produced. */
  findings: TestEvidenceFinding[];
  /** The changed source files the rule was applied to. */
  sourceFiles: string[];
  /** The changed source files a changed test file corresponds to. */
  coveredFiles: string[];
  /**
   * The changed source files no changed test file corresponds to.
   *
   * This list is non-empty only when the outcome is `fail`. When the
   * outcome is `unknown` the coverage of those files was never decided, and
   * they are listed in `undetermined` instead; when the outcome is `skipped`
   * no test was expected at all, and the files are named in the finding. A
   * caller that wants to block on an uncovered file must read this field
   * *and* check the outcome.
   */
  uncoveredFiles: string[];
  /** The changed source files whose coverage could not be decided. */
  undetermined: string[];
}

/**
 * The directories whose files are tooling rather than product code, at any
 * depth.
 *
 * A file in one of these is not expected to carry a test: it is a script, a
 * fixture or a migration. The names here are unambiguous wherever they
 * appear — `packages/api/scripts/migrate.ts` is tooling even though it is
 * three levels down — which is why the list is separate from the one below.
 */
const NON_PRODUCT_DIRECTORIES = new Set([
  'script',
  'scripts',
  'tool',
  'tools',
  'bin',
  'fixture',
  'fixtures',
  'benchmark',
  'benchmarks',
  'migration',
  'migrations',
  'mocks',
  '__mocks__',
  'stories',
  '__stories__',
]);

/**
 * The directories whose files are tooling rather than product code, at the
 * top level only.
 *
 * These names are ordinary words that appear in ordinary package paths — a
 * Java package `com/example` is not an examples directory — so they are only
 * read as tooling when they are the first segment of the path.
 */
const NON_PRODUCT_TOP_DIRECTORIES = new Set([
  'demo',
  'demos',
  'wwwroot',
  'public',
  'static',
  'doc',
  'docs',
  'config',
  'configs',
]);

/**
 * The directories whose names are ordinary words but that still hold sample
 * code rather than product code wherever they appear.
 *
 * `packages/ui/examples/demo.tsx` is a sample, not product code, and a pull
 * request that changes only samples carries no behaviour worth a test. The
 * package-root exception below keeps `com/example/` — an ordinary Java
 * package path — product code.
 */
const SAMPLE_CODE_DIRECTORIES = new Set([
  'example',
  'examples',
  'sample',
  'samples',
  'testdata',
  'test-data',
]);

/**
 * The directory names that are the root of a package rather than a folder.
 *
 * `com/example/Summary.java` is product code that happens to sit under a
 * directory named `example`. The list holds the Java package roots only:
 * `net` and `io` are ordinary directory names in a service.
 */
const PACKAGE_ROOT_DIRECTORIES = new Set(['com', 'org', 'javax', 'edu']);

/**
 * The directories whose files are sample data rather than tests.
 *
 * `cypress/fixtures/users.ts` is data the end-to-end tests read; it is
 * neither a test nor product code.
 */
const SAMPLE_DATA_DIRECTORIES = new Set([
  'fixtures',
  '__fixtures__',
  'mocks',
  '__mocks__',
  'testdata',
  'test-data',
]);

/**
 * The directories whose files are end-to-end tests.
 *
 * An end-to-end test is a test: a pull request that carries only
 * end-to-end tests carries the evidence of its own change and must not be
 * blocked for a missing unit test.
 */
const END_TO_END_DIRECTORIES = new Set(['cypress', 'e2e', 'e2e-tests', 'end-to-end']);

/**
 * The file-name segments that mark an end-to-end test: `login.cy.ts`,
 * `login.e2e.ts`.
 */
const END_TO_END_NAME_SEGMENTS = new Set(['cy', 'e2e']);

/** The directories whose files are tests, whatever the project calls them. */
const TEST_DIRECTORIES = new Set([
  'test',
  'tests',
  'spec',
  'specs',
  '__test__',
  '__tests__',
  'testing',
]);

/** The extensions that carry behaviour and therefore need a test. */
const SOURCE_EXTENSIONS = new Set([
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'mts',
  'cts',
  'go',
  'py',
  'rb',
  'rs',
  'java',
  'kt',
  'kts',
  'cs',
  'php',
  'swift',
  'scala',
  'dart',
  'lua',
  'ex',
  'exs',
  'erl',
  'hs',
  'ml',
  'clj',
  'sh',
  'bash',
  'zsh',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'fs',
  'fsx',
  'vb',
]);

/**
 * The extensions whose files can carry a test marker.
 *
 * The source extensions, plus the extension of a Cucumber feature file: a
 * feature file is a test that is written in a language of its own.
 */
const TEST_FILE_EXTENSIONS = new Set([...SOURCE_EXTENSIONS, 'feature']);

/** The extensions that carry documentation. */
const DOCUMENTATION_EXTENSIONS = new Set(['md', 'mdx', 'rst', 'adoc', 'txt']);

/** The extensions that carry configuration. */
const CONFIGURATION_EXTENSIONS = new Set([
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'properties',
]);

/** The extensions that carry a binary or a static asset. */
const ASSET_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'bmp',
  'webp',
  'ico',
  'svg',
  'pdf',
  'zip',
  'gz',
  'tar',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'mp3',
  'mp4',
  'webm',
  'mov',
]);

/**
 * The dotfiles that carry configuration.
 *
 * A dotfile has no extension in the usual sense — `.editorconfig` is all
 * name and no suffix — so it is recognised by name.
 */
const CONFIGURATION_NAMES = new Set([
  '.editorconfig',
  '.eslintrc',
  '.eslintrc.json',
  '.prettierrc',
  '.prettierrc.json',
  '.babelrc',
  '.npmrc',
  '.nvmrc',
  '.gitignore',
  '.gitattributes',
  '.dockerignore',
]);

/** The file names that are dependency trees rather than configuration. */
const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'poetry.lock',
  'cargo.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
]);

/** The directories whose content is produced by a tool or written by someone else. */
const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  'vendor',
  'third_party',
  'thirdparty',
  'dist',
  'build',
  'out',
  'target',
  'generated',
  'coverage',
  '__pycache__',
]);

/** The suffixes that mark a file as generated output. */
const GENERATED_SUFFIXES = ['.generated.', '.min.js', '.g.dart'];

/** The markers a test file name carries, removed to find its base name. */
const TEST_NAME_SUFFIXES = ['.test', '.spec', '_test', '_spec'];

/** The prefixes a test file name carries, removed to find its base name. */
const TEST_NAME_PREFIXES = ['test_', 'spec_'];

/**
 * Decides whether a pull request carries test evidence for the source files
 * it changes.
 *
 * @param input the changed paths, and the repository's test files when known
 * @returns the outcome, the findings and the files the rule was applied to
 */
export function evaluateTestEvidence(input: TestEvidenceInput): TestEvidenceResult {
  const changedFiles = normalizePaths(input.changedFiles);
  const kinds = changedFiles.map((path) => ({ path, kind: classifyChangedFile(path) }));

  const sourceFiles = kinds.filter((entry) => entry.kind === 'source').map((entry) => entry.path);
  const changedTestFiles = kinds.filter((entry) => entry.kind === 'test').map((entry) => entry.path);

  if (sourceFiles.length === 0) {
    return exempt(changedFiles, kinds);
  }

  const coveredFiles: string[] = [];
  const uncoveredFiles: string[] = [];

  for (const sourceFile of sourceFiles) {
    const covered = changedTestFiles.some((testFile) => corresponds(testFile, sourceFile));
    if (covered) {
      coveredFiles.push(sourceFile);
    } else {
      uncoveredFiles.push(sourceFile);
    }
  }

  if (uncoveredFiles.length === 0) {
    return {
      outcome: 'pass',
      findings: [],
      sourceFiles,
      coveredFiles,
      uncoveredFiles,
      undetermined: [],
    };
  }

  const repositoryTestFiles = input.repositoryTestFiles;

  if (repositoryTestFiles === undefined) {
    return unknownCoverage(sourceFiles, coveredFiles, uncoveredFiles);
  }

  if (repositoryTestFiles.length === 0) {
    return withoutTestsInRepository(sourceFiles, coveredFiles, uncoveredFiles);
  }

  return missingTests(sourceFiles, coveredFiles, uncoveredFiles, repositoryTestFiles);
}

/**
 * The kind of change a path represents.
 *
 * The order of the tests matters: a file is a test before it is a source
 * file, so that `src/summary.test.ts` is the evidence for `src/summary.js`
 * and not a second source file looking for a test of its own.
 *
 * @param path the changed path
 * @returns the kind of change the path represents
 */
export function classifyChangedFile(path: string): ChangedFileKind {
  const { directories, fileName } = splitPath(path);
  const extension = extensionOf(fileName);

  if (isLockfile(fileName)) return 'ignored';
  if (directories.some((directory) => IGNORED_DIRECTORIES.has(directory))) return 'ignored';
  if (GENERATED_SUFFIXES.some((suffix) => fileName.includes(suffix))) return 'ignored';

  if (isTestFile(directories, fileName)) return 'test';

  if (isDocumentationFile(directories, fileName)) return 'documentation';
  if (isConfigurationFile(fileName)) return 'configuration';

  if (ASSET_EXTENSIONS.has(extension)) return 'asset';
  if (directories.includes('assets')) return 'asset';

  if (isSourceFile(directories, fileName, extension)) return 'source';

  return 'ignored';
}

/**
 * Whether a file is documentation, whatever directory it sits in.
 */
function isDocumentationFile(directories: string[], fileName: string): boolean {
  if (DOCUMENTATION_EXTENSIONS.has(extensionOf(fileName))) return true;
  if (isDocumentationName(fileName)) return true;

  // Only the `docs/` directory says documentation. A directory named `doc`
  // is an ordinary directory in a service (`src/doc/api.ts` is code), and a
  // package such as `com/example` is not a documentation directory either.
  return directories.includes('docs');
}

/**
 * Whether a file is configuration, whatever directory it sits in.
 */
function isConfigurationFile(fileName: string): boolean {
  if (CONFIGURATION_EXTENSIONS.has(extensionOf(fileName))) return true;
  if (extensionOf(fileName) === 'json') return true;

  const lower = fileName.toLowerCase();
  if (CONFIGURATION_NAMES.has(lower)) return true;

  return lower.includes('.config.');
}

/**
 * The names that mark a test file as support code rather than a test.
 *
 * `tests/spec_helper.rb` supports the test suite; it does not test
 * `src/helper.ts`. Counting it as the test of that file would report a
 * source file as covered by a file that never touches it.
 */
const SUPPORT_FILE_SUFFIXES = [
  'helper',
  'helpers',
  'support',
  'mock',
  'mocks',
  'fixture',
  'fixtures',
  'fake',
  'fakes',
  'stub',
  'stubs',
];

/**
 * Whether a test file covers a source file.
 *
 * The rule is a shared base name: `src/summary.js` is covered by
 * `tests/summary.test.js` and by `test/summary_test.go`, because both test
 * files reduce to the base name `summary`. A support file — a helper, a
 * mock, a fixture — covers nothing, whatever its name reduces to.
 *
 * @param testPath the path of the test file
 * @param sourcePath the path of the source file
 * @returns whether the test file covers the source file
 */
export function corresponds(testPath: string, sourcePath: string): boolean {
  if (isSupportFile(testPath)) return false;
  // Only a file this module calls a test can be the evidence of a source
  // file: a document and a configuration file are not, whatever their name
  // says.
  if (classifyChangedFile(testPath) !== 'test') return false;

  return baseNameOfTest(testPath) === baseNameOfSource(sourcePath);
}

/** Whether a test file is support code rather than a test of something. */
function isSupportFile(testPath: string): boolean {
  const { directories, fileName } = splitPath(testPath);
  const stem = stripExtension(fileName).toLowerCase();

  if (SUPPORT_FILE_SUFFIXES.some((suffix) => stem.endsWith(suffix))) return true;

  const inSupportDirectory = directories.some((directory) =>
    SUPPORT_DIRECTORIES.has(directory.toLowerCase()),
  );
  if (!inSupportDirectory) return false;

  // A file that carries a test marker is a test, wherever it sits; the
  // others are the code that supports the suite.
  return !carriesTestMarker(testPath);
}

/**
 * The directories whose files support a test suite rather than test it.
 *
 * `cypress/support/commands.ts` is the code the end-to-end tests call; it
 * is not the test of `src/commands.ts`.
 */
const SUPPORT_DIRECTORIES = new Set([
  'support',
  'helpers',
  'fixtures',
  '__fixtures__',
  'mocks',
  '__mocks__',
  'testdata',
  'test-data',
  'plugins',
  'utils',
]);

/**
 * Whether a file name says the file is a test.
 *
 * The markers are the same ones `isTestFile` reads, so that the two never
 * disagree: a file that is called a test is never called support code.
 */
function carriesTestMarker(path: string): boolean {
  const { fileName } = splitPath(path);
  const stem = stripExtension(fileName).toLowerCase();

  if (TEST_NAME_SUFFIXES.some((suffix) => stem.endsWith(suffix))) return true;
  if (TEST_NAME_PREFIXES.some((prefix) => stem.startsWith(prefix))) return true;
  if (hasEndToEndMarker(stem)) return true;

  if (!INFIX_EXTENSIONS.has(extensionOf(fileName))) return false;

  const originalStem = stripExtension(fileName);
  return TEST_INFIXES.some(
    (infix) => originalStem.endsWith(infix) && originalStem.length > infix.length,
  );
}

/**
 * The base name of a source file: its file name without its extension.
 */
function baseNameOfSource(path: string): string {
  const { fileName } = splitPath(path);
  return stripExtension(fileName).toLowerCase();
}

/**
 * The base name of a test file: its file name without its extension and
 * without the marker that says it is a test.
 */
function baseNameOfTest(path: string): string {
  const { fileName } = splitPath(path);
  let stem = stripExtension(fileName);

  // The end-to-end marker is part of the test marker, not part of the name:
  // `login.cy.ts` tests `login.ts`, and so does `login.cy.spec.ts`. The
  // first segment is kept, so that a file called `e2e.spec.ts` still tests
  // `e2e.ts` rather than `spec.ts`.
  const withoutEndToEnd = stem
    .split('.')
    .filter((segment, index) => index === 0 || !END_TO_END_NAME_SEGMENTS.has(segment.toLowerCase()));
  if (withoutEndToEnd.length < stem.split('.').length) {
    stem = withoutEndToEnd.join('.');
  }

  for (const suffix of ['Tests', 'Specs', 'Test', 'Spec']) {
    if (stem.endsWith(suffix) && stem.length > suffix.length) {
      stem = stem.slice(0, stem.length - suffix.length);
      break;
    }
  }

  for (const prefix of ['Test', 'Spec']) {
    if (stem.startsWith(prefix) && stem.length > prefix.length) {
      stem = stem.slice(prefix.length);
      break;
    }
  }

  const lower = stem.toLowerCase();
  for (const suffix of TEST_NAME_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      return stem.slice(0, stem.length - suffix.length).toLowerCase();
    }
  }
  for (const prefix of TEST_NAME_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return stem.slice(prefix.length).toLowerCase();
    }
  }

  return stem.toLowerCase();
}

/** A path without its extension. */
function stripExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/** The extension of a file name, in lower case, without the dot. */
function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

/** The directories of a path and its file name. */
function splitPath(path: string): { directories: string[]; fileName: string } {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  const fileName = segments[segments.length - 1] ?? '';
  return { directories: segments.slice(0, -1), fileName };
}

/** Whether the file is a dependency tree rather than a change. */
function isLockfile(fileName: string): boolean {
  return LOCKFILE_NAMES.has(fileName) || fileName.endsWith('.lock');
}

/** Whether the file name marks documentation. */
function isDocumentationName(fileName: string): boolean {
  return /^(readme|license|licence|changelog|contributing|notice|authors|code_of_conduct)/i.test(
    fileName,
  );
}

/**
 * The markers the JVM languages write as an infix: `SummaryTest.java`,
 * `SummarySpec.java`. The case matters — `latest.js` is not a test.
 */
const TEST_INFIXES = ['Tests', 'Specs', 'Test', 'Spec'];

/**
 * The extensions whose languages write the test marker as an infix.
 *
 * The marker belongs to those languages: `setupTests.ts` is a test-runner
 * setup file, not a test class.
 */
const INFIX_EXTENSIONS = new Set([
  'java',
  'kt',
  'kts',
  'scala',
  'cs',
  'php',
  'rb',
  'swift',
]);

/**
 * Whether a file is a test.
 *
 * A file is a test when it sits in a directory that holds tests, when it sits
 * in a directory that holds end-to-end tests, or when its name carries a test
 * marker. All are checked, because a project that puts its tests next to its
 * source (`src/summary.test.ts`) and a project that puts them in `tests/` are
 * both ordinary. The JVM infix is checked too:
 * `src/integrationTest/java/…/SummaryTest.java` is a test even though no
 * directory of its path says so.
 */
function isTestFile(directories: string[], fileName: string): boolean {
  const lowerDirectories = directories.map((directory) => directory.toLowerCase());
  const stem = stripExtension(fileName).toLowerCase();

  // A test is code or a test file: a document (`docs/api.spec.md`) and a
  // configuration file (`api.spec.json`) are neither, and are not the
  // evidence of a source file — not even when they sit in a directory that
  // holds tests.
  if (isDocumentationFile(directories, fileName)) return false;
  if (isConfigurationFile(fileName)) return false;

  const extension = extensionOf(fileName);
  const carriesMarker = TEST_FILE_EXTENSIONS.has(extension);

  if (carriesMarker && hasEndToEndMarker(stem)) return true;

  const holdsSampleData = lowerDirectories.some((directory) => SAMPLE_DATA_DIRECTORIES.has(directory));
  if (!holdsSampleData && lowerDirectories.some((directory) => END_TO_END_DIRECTORIES.has(directory))) {
    return true;
  }

  if (lowerDirectories.some((directory) => TEST_DIRECTORIES.has(directory))) {
    return true;
  }

  if (!carriesMarker) return false;

  if (
    TEST_NAME_SUFFIXES.some((suffix) => stem.endsWith(suffix)) ||
    TEST_NAME_PREFIXES.some((prefix) => stem.startsWith(prefix))
  ) {
    return true;
  }

  if (!INFIX_EXTENSIONS.has(extension)) return false;

  const originalStem = stripExtension(fileName);
  return TEST_INFIXES.some(
    (infix) => originalStem.endsWith(infix) && originalStem.length > infix.length,
  );
}

/**
 * Whether a file name carries an end-to-end marker: `login.cy.ts`,
 * `login.e2e.ts`.
 *
 * The marker is a whole segment of the name, so `login.cy.ts` is an
 * end-to-end test while `cycle.ts` is not.
 */
function hasEndToEndMarker(stem: string): boolean {
  const segments = stem.split('.');
  if (segments.length < 2) return false;

  return segments.some((segment) => END_TO_END_NAME_SEGMENTS.has(segment));
}

/**
 * The file names that are build machinery whatever their extension says.
 */
const NON_SOURCE_NAMES = new Set([
  'dockerfile',
  'makefile',
  'rakefile',
  'gemfile',
  'procfile',
  'brewfile',
  'setup.py',
  'conftest.py',
  'noxfile.py',
  'manage.py',
  'gulpfile.js',
  'gruntfile.js',
]);

/**
 * The file names that are test scaffolding rather than product code.
 *
 * `jest.setup.ts`, `vitest.setup.ts`, `setup-jest.ts` and `setupTests.ts`
 * configure the test runner; they carry no behaviour of their own and are
 * not expected to carry a test of their own.
 *
 * The names are listed rather than matched loosely, because a loose match
 * exempts product code: `src/setup.ts` is an ordinary file name in a
 * repository that bootstraps an application, and it is product code.
 */
const SETUP_FILE_PATTERNS = [
  /^jest\.setup\./,
  /^vitest\.setup\./,
  /^setup[-_.]jest\./,
  /^setup[-_.]?tests?\./,
];

/**
 * Whether a path holds the product code of the repository.
 *
 * A source file is code — it carries a source extension — and it does not
 * live where tooling lives. A Python script under `scripts/` is tooling, not
 * product code, and is not expected to carry a test; a Go file under `pkg/`
 * is product code, and is.
 *
 * The unambiguous tooling directories are read at any depth
 * (`packages/api/scripts/migrate.ts` is tooling), while the ones whose names
 * are ordinary words are read only at the top level — a Java package path
 * `com/example/` is not an examples directory.
 */
function isSourceFile(directories: string[], fileName: string, extension: string): boolean {
  if (!SOURCE_EXTENSIONS.has(extension)) return false;
  if (NON_SOURCE_NAMES.has(fileName.toLowerCase())) return false;

  const lowerName = fileName.toLowerCase();
  if (SETUP_FILE_PATTERNS.some((pattern) => pattern.test(lowerName))) return false;

  const lowerDirectories = directories.map((directory) => directory.toLowerCase());
  if (lowerDirectories.some((directory) => NON_PRODUCT_DIRECTORIES.has(directory))) return false;

  if (holdsSampleCode(lowerDirectories)) return false;

  const topLevel = lowerDirectories[0];
  if (topLevel !== undefined && NON_PRODUCT_TOP_DIRECTORIES.has(topLevel)) return false;

  return true;
}

/**
 * Whether a path runs through a directory that holds sample code.
 *
 * `packages/ui/examples/demo.tsx` holds a sample; `src/main/java/com/example/`
 * holds product code, because `com` is the root of a package rather than a
 * folder that happens to sit above an examples directory. The package root
 * may sit anywhere above the sample directory — `com/example/sample/` is a
 * package as well.
 */
function holdsSampleCode(lowerDirectories: string[]): boolean {
  for (const [index, directory] of lowerDirectories.entries()) {
    if (!SAMPLE_CODE_DIRECTORIES.has(directory)) continue;

    const hasPackageRootAbove = lowerDirectories
      .slice(0, index)
      .some((above) => PACKAGE_ROOT_DIRECTORIES.has(above));
    if (hasPackageRootAbove) continue;

    return true;
  }

  return false;
}

/** The paths without blanks and without duplicates, in the order they came. */
function normalizePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const path of paths) {
    const trimmed = path.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }

  return result;
}

/**
 * The result for a pull request that changes no source file.
 *
 * Such a pull request is exempt: there is no source file for a test to
 * cover. The finding says which kinds of change it did make, so that the
 * exemption is visible rather than silent.
 */
function exempt(
  changedFiles: string[],
  kinds: Array<{ path: string; kind: ChangedFileKind }>,
): TestEvidenceResult {
  const present = new Set(kinds.map((entry) => entry.kind));
  const described = describeKinds(present);

  return {
    outcome: 'skipped',
    findings: [
      {
        kind: 'no-source-changes',
        blocking: false,
        changedFiles,
        message:
          changedFiles.length === 0
            ? 'This pull request changes nothing, so there is no source file that needs a test.'
            : `This pull request changes only ${described}, so there is no source file that needs a test: ${listPaths(changedFiles)}`,
      },
    ],
    sourceFiles: [],
    coveredFiles: [],
    uncoveredFiles: [],
    undetermined: [],
  };
}

/**
 * The result when the caller could not say whether the repository has tests.
 *
 * The uncovered files are reported as `unknown`, not as failures: a
 * repository without a test suite cannot be told apart from a pull request
 * that forgot its test, and reporting the second as the first would block
 * merges on nothing (R9).
 */
function unknownCoverage(
  sourceFiles: string[],
  coveredFiles: string[],
  uncoveredFiles: string[],
): TestEvidenceResult {
  return {
    outcome: 'unknown',
    findings: uncoveredFiles.map((sourceFile) => ({
      kind: 'test-coverage-unknown',
      blocking: false,
      changedFiles: [sourceFile],
      message: `Could not tell whether \`${sourceFile}\` has a test: this repository's test files could not be listed.`,
    })),
    sourceFiles,
    coveredFiles,
    // The coverage of these files was never decided, so they are not
    // "uncovered": a caller that reads `uncoveredFiles` must not block on a
    // check that did not decide (R9).
    uncoveredFiles: [],
    undetermined: uncoveredFiles,
  };
}

/**
 * The result for a repository that has no tests at all.
 *
 * Nothing can be expected alongside a source file, so the check does not
 * apply. The finding says so, so that the exemption is visible.
 */
function withoutTestsInRepository(
  sourceFiles: string[],
  coveredFiles: string[],
  uncoveredFiles: string[],
): TestEvidenceResult {
  return {
    outcome: 'skipped',
    findings: [
      {
        kind: 'repository-has-no-tests',
        blocking: false,
        changedFiles: uncoveredFiles,
        message: `This repository has no test files, so no test can be expected alongside ${listPaths(uncoveredFiles)}.`,
      },
    ],
    sourceFiles,
    coveredFiles,
    // The repository has no tests, so no source file is uncovered — the
    // check does not apply. The files are named in the finding above, so
    // nothing is lost, and a caller that blocks on `uncoveredFiles` alone
    // cannot block a repository that has no test suite.
    uncoveredFiles: [],
    undetermined: [],
  };
}

/**
 * The result for a source file whose test was not changed in this pull
 * request.
 *
 * The finding names the source file, and the test that exists but was left
 * behind when there is one: a reviewer can act on that, and a finding
 * without a pointer is noise (R12).
 */
function missingTests(
  sourceFiles: string[],
  coveredFiles: string[],
  uncoveredFiles: string[],
  repositoryTestFiles: string[],
): TestEvidenceResult {
  const findings = uncoveredFiles.map((sourceFile): TestEvidenceFinding => {
    const existing = repositoryTestFiles.find((testFile) => corresponds(testFile, sourceFile));
    const message =
      existing === undefined
        ? `No test file changed alongside \`${sourceFile}\`. Reviewers can't tell whether this works.`
        : `No test file changed alongside \`${sourceFile}\`; \`${existing}\` exists in this repository but was not changed. Reviewers can't tell whether this works.`;

    return {
      kind: 'missing-test',
      blocking: true,
      changedFiles: [sourceFile],
      message,
    };
  });

  return {
    outcome: 'fail',
    findings,
    sourceFiles,
    coveredFiles,
    uncoveredFiles,
    undetermined: [],
  };
}

/** The kinds of change a path list holds, in plain words. */
function describeKinds(kinds: Set<ChangedFileKind>): string {
  const phrases: string[] = [];

  if (kinds.has('test')) phrases.push('test files');
  if (kinds.has('documentation')) phrases.push('documentation');
  if (kinds.has('configuration')) phrases.push('configuration');
  if (kinds.has('asset')) phrases.push('assets');
  if (kinds.has('ignored')) phrases.push('files that are not source code');

  if (phrases.length === 0) return 'files that are not source code';

  return phrases.join(' and ');
}

/** The paths as a readable list, with the long tail counted rather than printed. */
function listPaths(paths: string[]): string {
  const shown = paths.slice(0, 10).map((path) => `\`${path}\``);
  const rest = paths.length - shown.length;

  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ');
}
