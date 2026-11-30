import { describe, expect, it } from 'vitest';
import { classifyChangedFile, corresponds, evaluateTestEvidence } from './testEvidence';

/**
 * The paths below are the layout of the demo repository Pranata is judged
 * against: product code under `src/`, tests under `tests/`, generated output
 * under `build/`, vendored code under `vendor/`, assets under `assets/`, and
 * a lockfile at the root. They are written out here rather than read from
 * disk so that the core stays free of I/O.
 */
const DEMO_SOURCE = 'src/summary.js';
const DEMO_TEST = 'tests/summary.test.js';

describe('classifyChangedFile', () => {
  it('calls product code a source file and its test a test file', () => {
    expect(classifyChangedFile('src/summary.js')).toBe('source');
    expect(classifyChangedFile('src/pr-title.js')).toBe('source');
    expect(classifyChangedFile('tests/summary.test.js')).toBe('test');
    expect(classifyChangedFile('src/summary.test.ts')).toBe('test');
    expect(classifyChangedFile('src/__tests__/summary.spec.ts')).toBe('test');
    expect(classifyChangedFile('test/summary_test.go')).toBe('test');
    expect(classifyChangedFile('spec/summary_spec.rb')).toBe('test');
  });

  it('calls documentation, configuration and assets what they are', () => {
    expect(classifyChangedFile('README.md')).toBe('documentation');
    expect(classifyChangedFile('docs/architecture.md')).toBe('documentation');
    expect(classifyChangedFile('.editorconfig')).toBe('configuration');
    expect(classifyChangedFile('config/app.yml')).toBe('configuration');
    expect(classifyChangedFile('pyproject.toml')).toBe('configuration');
    expect(classifyChangedFile('package.json')).toBe('configuration');
    expect(classifyChangedFile('assets/mark.png')).toBe('asset');
  });

  it('calls a lockfile noise rather than configuration', () => {
    expect(classifyChangedFile('package-lock.json')).toBe('ignored');
    expect(classifyChangedFile('yarn.lock')).toBe('ignored');
    expect(classifyChangedFile('Cargo.lock')).toBe('ignored');
  });

  it('ignores generated and vendored code', () => {
    expect(classifyChangedFile('build/flags.generated.js')).toBe('ignored');
    expect(classifyChangedFile('vendor/mini-lru.js')).toBe('ignored');
    expect(classifyChangedFile('node_modules/left-pad/index.js')).toBe('ignored');
  });

  it('calls product code a source file wherever the repository keeps it', () => {
    // A Go repository keeps its code under `cmd/`, `pkg/` and `internal/`; a
    // Next.js repository under `app/` and `components/`. Calling those "no
    // source file" would let a pull request with no test at all pass.
    expect(classifyChangedFile('pkg/foo.go')).toBe('source');
    expect(classifyChangedFile('cmd/main.go')).toBe('source');
    expect(classifyChangedFile('internal/service.go')).toBe('source');
    expect(classifyChangedFile('api/v1/handler.go')).toBe('source');
    expect(classifyChangedFile('components/Button.tsx')).toBe('source');
    expect(classifyChangedFile('server/index.ts')).toBe('source');
    expect(classifyChangedFile('main.py')).toBe('source');
  });

  it('calls tooling and build machinery what they are', () => {
    expect(classifyChangedFile('scripts/deploy.js')).toBe('ignored');
    expect(classifyChangedFile('tools/lint.py')).toBe('ignored');
    expect(classifyChangedFile('examples/demo.ts')).toBe('ignored');
    expect(classifyChangedFile('fixtures/sample.ts')).toBe('ignored');
    expect(classifyChangedFile('Dockerfile')).toBe('ignored');
    expect(classifyChangedFile('Makefile')).toBe('ignored');
    expect(classifyChangedFile('setup.py')).toBe('ignored');
    expect(classifyChangedFile('webpack.config.js')).toBe('configuration');
  });

  it('calls tooling what it is at any depth', () => {
    // Tooling three levels down is still tooling: a pull request that only
    // changes it must not be blocked for a missing test.
    expect(classifyChangedFile('packages/api/scripts/migrate.ts')).toBe('ignored');
    expect(classifyChangedFile('src/scripts/deploy.js')).toBe('ignored');
    expect(classifyChangedFile('myapp/migrations/0002_add.py')).toBe('ignored');
    expect(classifyChangedFile('stories/Button.stories.tsx')).toBe('ignored');
    expect(classifyChangedFile('__mocks__/foo.js')).toBe('ignored');
  });

  it('calls a test-runner setup file what it is', () => {
    expect(classifyChangedFile('jest.setup.ts')).toBe('ignored');
    expect(classifyChangedFile('vitest.setup.js')).toBe('ignored');
    expect(classifyChangedFile('setup-jest.ts')).toBe('ignored');
    expect(classifyChangedFile('setupTests.ts')).toBe('ignored');
  });

  it('calls a product file that merely carries the word "setup" product code', () => {
    // A loose match on the word exempts product code from the check.
    expect(classifyChangedFile('src/setup.ts')).toBe('source');
    expect(classifyChangedFile('api/setup.ts')).toBe('source');
    expect(classifyChangedFile('src/database-setup.ts')).toBe('source');
    expect(classifyChangedFile('src/setupStore.ts')).toBe('source');
  });

  it('calls an end-to-end test a test', () => {
    // A pull request that carries only end-to-end tests carries the evidence
    // of its own change; blocking it for a missing unit test is wrong.
    expect(classifyChangedFile('cypress/e2e/login.cy.ts')).toBe('test');
    expect(classifyChangedFile('e2e/login.cy.ts')).toBe('test');
    expect(classifyChangedFile('e2e/flows/checkout.ts')).toBe('test');
    expect(classifyChangedFile('src/login.e2e.ts')).toBe('test');
  });

  it('does not read an ordinary name as an end-to-end test', () => {
    expect(classifyChangedFile('src/cycle.ts')).toBe('source');
    expect(classifyChangedFile('src/e2e.ts')).toBe('source');
  });

  it('calls a document that carries the marker documentation', () => {
    expect(classifyChangedFile('docs/guide.e2e.md')).toBe('documentation');
  });

  it('calls a document that carries a test marker documentation', () => {
    // A Markdown document is not the evidence of a source file.
    expect(classifyChangedFile('docs/api.spec.md')).toBe('documentation');
    expect(classifyChangedFile('docs/summary.test.md')).toBe('documentation');
    expect(classifyChangedFile('docs/test_summary.md')).toBe('documentation');
    expect(classifyChangedFile('api.spec.md')).toBe('documentation');
  });

  it('calls a configuration file that carries a test marker configuration', () => {
    expect(classifyChangedFile('api.spec.json')).toBe('configuration');
    // Even inside a directory that holds tests.
    expect(classifyChangedFile('tests/api.spec.json')).toBe('configuration');
    expect(classifyChangedFile('spec/summary_spec.yml')).toBe('configuration');
    expect(classifyChangedFile('tests/foo.md')).toBe('documentation');
  });

  it('does not call a file that is not code a test because of its name', () => {
    expect(classifyChangedFile('src/summary.test.sql')).toBe('ignored');
    expect(classifyChangedFile('src/summary.test.html')).toBe('ignored');
  });

  it('calls a directory named doc what it is', () => {
    // `src/doc/api.ts` is code, not documentation.
    expect(classifyChangedFile('src/doc/api.ts')).toBe('source');
  });

  it('calls test data what it is under an ordinary directory name', () => {
    // `net` is an ordinary directory name in a service, not a package root.
    expect(classifyChangedFile('src/net/testdata/packet.ts')).toBe('ignored');
  });

  it('calls a test file of the JVM, C#, PHP and Swift languages a test', () => {
    expect(classifyChangedFile('src/SummaryTest.php')).toBe('test');
    expect(classifyChangedFile('src/SummaryTest.cs')).toBe('test');
    expect(classifyChangedFile('src/SummarySpec.rb')).toBe('test');
    expect(classifyChangedFile('src/SummaryTests.swift')).toBe('test');
  });

  it('calls a test file that is neither code nor a document a test', () => {
    // A Cucumber feature file carries the marker and is neither
    // documentation nor configuration.
    expect(classifyChangedFile('features/login.spec.feature')).toBe('test');
  });

  it('calls the code an end-to-end test runs on sample data', () => {
    expect(classifyChangedFile('cypress/fixtures/users.ts')).toBe('ignored');
    expect(classifyChangedFile('e2e/fixtures/users.ts')).toBe('ignored');
  });

  it('does not mistake a package path for an examples directory', () => {
    // `com/example/` is an ordinary Java package path.
    expect(classifyChangedFile('src/main/java/com/example/Summary.java')).toBe('source');
    expect(classifyChangedFile('src/main/java/com/example/sample/Order.java')).toBe('source');
    expect(classifyChangedFile('src/main/java/com/example/app/sample/Order.java')).toBe('source');
    expect(classifyChangedFile('com/example/sample/Order.java')).toBe('source');
  });

  it('calls sample code what it is at any depth', () => {
    // A sample is not product code, wherever in the tree it sits.
    expect(classifyChangedFile('packages/ui/examples/demo.tsx')).toBe('ignored');
    expect(classifyChangedFile('packages/core/examples/usage.ts')).toBe('ignored');
    expect(classifyChangedFile('packages/api/samples/x.ts')).toBe('ignored');
    expect(classifyChangedFile('src/examples/demo.tsx')).toBe('ignored');
    expect(classifyChangedFile('src/sample/demo.ts')).toBe('ignored');
  });

  it('calls test data what it is at any depth', () => {
    expect(classifyChangedFile('pkg/testdata/gen.go')).toBe('ignored');
    expect(classifyChangedFile('internal/testdata/thing.go')).toBe('ignored');
    // Unless a package root sits above it, as in Java.
    expect(classifyChangedFile('src/main/java/com/example/testdata/Thing.java')).toBe('source');
  });

  it('calls a JVM test a test even when no directory of its path says so', () => {
    expect(classifyChangedFile('src/integrationTest/java/com/example/FooTest.java')).toBe('test');
    expect(classifyChangedFile('src/main/java/com/example/SummaryTest.java')).toBe('test');
    expect(classifyChangedFile('src/main/java/com/example/SummarySpec.java')).toBe('test');
    expect(classifyChangedFile('src/main/java/com/example/Summary.java')).toBe('source');
  });

  it('does not read an ordinary name as a test because it ends in "test"', () => {
    // The comparison is case-sensitive; a case-insensitive one would turn
    // every source file whose name ends in "test" into a test file.
    expect(classifyChangedFile('src/latest.js')).toBe('source');
    expect(classifyChangedFile('src/Latest.js')).toBe('source');
    expect(classifyChangedFile('src/Contest.java')).toBe('source');
    expect(classifyChangedFile('src/Protests.java')).toBe('source');
    expect(classifyChangedFile('src/Test.java')).toBe('source');
  });
});

describe('corresponds', () => {
  it('matches a test to its source by base name', () => {
    expect(corresponds('tests/summary.test.js', 'src/summary.js')).toBe(true);
    expect(corresponds('src/summary.test.ts', 'src/summary.js')).toBe(true);
    expect(corresponds('src/__tests__/summary.spec.ts', 'src/summary.js')).toBe(true);
    expect(corresponds('test/summary_test.go', 'src/summary.js')).toBe(true);
    expect(corresponds('src/summary_test.py', 'src/summary.js')).toBe(true);
    expect(corresponds('spec/summary_spec.rb', 'src/summary.js')).toBe(true);
  });

  it('does not match a test to a different source', () => {
    expect(corresponds('tests/pr-title.test.js', 'src/summary.js')).toBe(false);
    expect(corresponds('tests/summary.test.js', 'src/locales.js')).toBe(false);
  });

  it('does not count a support file as the test of a source file', () => {
    // `tests/spec_helper.rb` supports the suite; it does not test
    // `src/helper.ts`.
    expect(corresponds('tests/spec_helper.rb', 'src/helper.ts')).toBe(false);
    expect(corresponds('tests/summary.mock.js', 'src/summary.js')).toBe(false);
    expect(corresponds('cypress/support/commands.ts', 'src/commands.ts')).toBe(false);
    expect(corresponds('tests/support/commands.ts', 'src/commands.ts')).toBe(false);
  });

  it('counts an end-to-end test as the test of the file it exercises', () => {
    expect(corresponds('cypress/e2e/login.cy.ts', 'src/login.ts')).toBe(true);
    expect(corresponds('e2e/checkout.cy.ts', 'src/checkout.ts')).toBe(true);
    expect(corresponds('src/login.e2e.ts', 'src/login.ts')).toBe(true);
    expect(corresponds('e2e/login.cy.spec.ts', 'src/login.ts')).toBe(true);
    expect(corresponds('e2e/summary.test.cy.ts', 'src/summary.ts')).toBe(true);
  });

  it('does not count a document or a configuration file as a test', () => {
    expect(corresponds('docs/api.spec.md', 'src/api.ts')).toBe(false);
    expect(corresponds('docs/summary.test.md', 'src/summary.ts')).toBe(false);
    expect(corresponds('api.spec.json', 'src/api.ts')).toBe(false);
    expect(corresponds('src/summary.test.json', 'src/summary.ts')).toBe(false);
  });

  it('counts a feature file as the test of the file it exercises', () => {
    expect(corresponds('features/login.spec.feature', 'src/login.ts')).toBe(true);
  });

  it('keeps the first segment of a test name', () => {
    // `e2e.spec.ts` tests `e2e.ts`, not `spec.ts`.
    expect(corresponds('tests/e2e.spec.ts', 'src/spec.ts')).toBe(false);
    expect(corresponds('tests/e2e.spec.ts', 'src/e2e.ts')).toBe(true);
    expect(corresponds('tests/cy.spec.ts', 'src/cy.ts')).toBe(true);
  });

  it('counts a JVM test in a support directory as the test it is', () => {
    // The support-directory rule must not disqualify a real test.
    expect(corresponds('src/test/java/com/example/utils/DateUtilsTest.java', 'src/main/java/com/example/utils/DateUtils.java')).toBe(true);
    expect(corresponds('src/test/kotlin/com/example/helpers/FormatTest.kt', 'src/main/kotlin/com/example/helpers/Format.kt')).toBe(true);
    expect(corresponds('tests/utils/format.test.ts', 'src/utils/format.ts')).toBe(true);
  });
});

describe('evaluateTestEvidence', () => {
  it('passes when the source file and its test changed together', () => {
    const result = evaluateTestEvidence({
      changedFiles: [DEMO_SOURCE, DEMO_TEST],
      repositoryTestFiles: [DEMO_TEST, 'tests/pr-title.test.js'],
    });

    expect(result.outcome).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(result.sourceFiles).toEqual([DEMO_SOURCE]);
    expect(result.coveredFiles).toEqual([DEMO_SOURCE]);
    expect(result.uncoveredFiles).toEqual([]);
    expect(result.undetermined).toEqual([]);
  });

  it('fails and names the source file whose test was left behind', () => {
    const result = evaluateTestEvidence({
      changedFiles: [DEMO_SOURCE],
      repositoryTestFiles: [DEMO_TEST, 'tests/pr-title.test.js'],
    });

    expect(result.outcome).toBe('fail');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('missing-test');
    expect(result.findings[0]?.blocking).toBe(true);
    expect(result.findings[0]?.changedFiles).toEqual([DEMO_SOURCE]);
    expect(result.findings[0]?.message).toContain('src/summary.js');
    expect(result.findings[0]?.message).toContain('tests/summary.test.js');
    expect(result.uncoveredFiles).toEqual([DEMO_SOURCE]);
  });

  it('fails for a source file the repository has no test for', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/locales.js'],
      repositoryTestFiles: [DEMO_TEST, 'tests/pr-title.test.js'],
    });

    expect(result.outcome).toBe('fail');
    expect(result.findings[0]?.kind).toBe('missing-test');
    expect(result.findings[0]?.changedFiles).toEqual(['src/locales.js']);
    expect(result.findings[0]?.message).toContain('src/locales.js');
  });

  it('exempts a pull request that changes only documentation', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['README.md', 'docs/architecture.md'],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('no-source-changes');
    expect(result.findings[0]?.blocking).toBe(false);
    expect(result.sourceFiles).toEqual([]);
  });

  it('exempts a pull request that changes only configuration', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['.editorconfig', 'config/app.yml', 'package.json'],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings[0]?.kind).toBe('no-source-changes');
    expect(result.findings[0]?.message).toContain('configuration');
  });

  it('exempts a pull request that changes only assets, a lockfile and generated code', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['assets/mark.png', 'package-lock.json', 'build/flags.generated.js'],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings[0]?.kind).toBe('no-source-changes');
  });

  it('accepts a test that lives in a different directory layout', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js', 'spec/summary_spec.rb'],
      repositoryTestFiles: ['spec/summary_spec.rb'],
    });

    expect(result.outcome).toBe('pass');
    expect(result.coveredFiles).toEqual(['src/summary.js']);
  });

  it('reports a change set that holds no source file as skipped', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['README.md', 'package-lock.json'],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.sourceFiles).toEqual([]);
    expect(result.findings[0]?.kind).toBe('no-source-changes');
  });

  it('reports an empty change set as skipped rather than as a pass', () => {
    const result = evaluateTestEvidence({
      changedFiles: [],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings[0]?.kind).toBe('no-source-changes');
    expect(result.findings[0]?.blocking).toBe(false);
    expect(result.sourceFiles).toEqual([]);
  });

  it('says it could not decide when the repository test files are unknown', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
    });

    expect(result.outcome).toBe('unknown');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('test-coverage-unknown');
    expect(result.findings[0]?.blocking).toBe(false);
    expect(result.findings[0]?.changedFiles).toEqual(['src/summary.js']);
    expect(result.undetermined).toEqual(['src/summary.js']);
    // The coverage was never decided, so the file is not "uncovered": a
    // caller that reads `uncoveredFiles` must not block on it.
    expect(result.uncoveredFiles).toEqual([]);
  });

  it('does not report an unknown coverage as a pass', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: undefined,
    });

    expect(result.outcome).not.toBe('pass');
    expect(result.findings.some((finding) => finding.blocking)).toBe(false);
  });

  it('skips the check in a repository that has no tests at all', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: [],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('repository-has-no-tests');
    expect(result.findings[0]?.blocking).toBe(false);
    expect(result.findings[0]?.message).toContain('src/summary.js');
  });

  it('reports an uncovered file only when the outcome is a failure', () => {
    // A caller that blocks on `uncoveredFiles` alone must not block a
    // repository that has no test suite at all.
    const failed = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: ['tests/other.test.js'],
    });
    const skipped = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: [],
    });
    const exempt = evaluateTestEvidence({
      changedFiles: ['README.md'],
      repositoryTestFiles: [],
    });
    const unknown = evaluateTestEvidence({
      changedFiles: ['src/summary.js'],
      repositoryTestFiles: undefined,
    });

    expect(failed.outcome).toBe('fail');
    expect(failed.uncoveredFiles).toEqual(['src/summary.js']);
    expect(skipped.outcome).toBe('skipped');
    expect(skipped.uncoveredFiles).toEqual([]);
    expect(exempt.outcome).toBe('skipped');
    expect(exempt.uncoveredFiles).toEqual([]);
    expect(unknown.outcome).toBe('unknown');
    expect(unknown.uncoveredFiles).toEqual([]);
  });

  it('does not let an end-to-end support file pass for a unit test', () => {
    // `cypress/support/commands.ts` is the code the end-to-end tests call;
    // it is not the test of `src/commands.ts`.
    const result = evaluateTestEvidence({
      changedFiles: ['src/commands.ts', 'cypress/support/commands.ts'],
      repositoryTestFiles: ['tests/other.test.js'],
    });

    expect(result.outcome).toBe('fail');
    expect(result.findings[0]?.message).toContain('src/commands.ts');
  });

  it('accepts an end-to-end test as the evidence of the file it exercises', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/login.ts', 'cypress/e2e/login.cy.ts'],
      repositoryTestFiles: ['tests/other.test.js'],
    });

    expect(result.outcome).toBe('pass');
    expect(result.findings).toEqual([]);
  });

  it('separates the covered source files from the uncovered ones', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['src/summary.js', 'src/locales.js', DEMO_TEST],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('fail');
    expect(result.sourceFiles).toEqual(['src/summary.js', 'src/locales.js']);
    expect(result.coveredFiles).toEqual(['src/summary.js']);
    expect(result.uncoveredFiles).toEqual(['src/locales.js']);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.changedFiles).toEqual(['src/locales.js']);
  });

  it('counts a duplicate path once', () => {
    const result = evaluateTestEvidence({
      changedFiles: [DEMO_SOURCE, DEMO_SOURCE],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.sourceFiles).toEqual([DEMO_SOURCE]);
    expect(result.findings).toHaveLength(1);
  });

  it('does not exempt a source file that lives outside the usual directories', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['pkg/foo.go'],
      repositoryTestFiles: ['pkg/foo_test.go'],
    });

    expect(result.outcome).toBe('fail');
    expect(result.sourceFiles).toEqual(['pkg/foo.go']);
    expect(result.findings[0]?.kind).toBe('missing-test');
    expect(result.findings[0]?.message).toContain('pkg/foo.go');
  });

  it('does not block a pull request that carries only end-to-end tests', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['cypress/e2e/login.cy.ts'],
      repositoryTestFiles: ['tests/summary.test.js'],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings.some((finding) => finding.blocking)).toBe(false);
  });

  it('does not block a pull request that carries only sample code', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['packages/ui/examples/demo.tsx'],
      repositoryTestFiles: ['tests/summary.test.js'],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings.some((finding) => finding.blocking)).toBe(false);
  });

  it('exempts a pull request that changes only test files', () => {
    const result = evaluateTestEvidence({
      changedFiles: [DEMO_TEST],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings[0]?.kind).toBe('no-source-changes');
    expect(result.sourceFiles).toEqual([]);
  });

  it('asks a source file at the root of the repository for a test too', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['summary.py'],
      repositoryTestFiles: ['test_summary.py'],
    });

    expect(result.outcome).toBe('fail');
    expect(result.sourceFiles).toEqual(['summary.py']);
  });

  it('describes the files it does not look at', () => {
    const result = evaluateTestEvidence({
      changedFiles: ['Dockerfile'],
      repositoryTestFiles: [DEMO_TEST],
    });

    expect(result.outcome).toBe('skipped');
    expect(result.findings[0]?.message).toContain('files that are not source code');
  });
});
