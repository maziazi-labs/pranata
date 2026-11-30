import { describe, expect, it } from 'vitest';
import {
  CROSS_MODULE_THRESHOLD,
  evaluateMixedIntent,
  type MixedIntentFinding,
} from './mixedIntentHeuristic';

/** The title convention of the demo repository. */
const SINGLE_INTENT_TITLE = '[ABC-123] feat(parser): accept empty input';

describe('evaluateMixedIntent — Rule A, the title', () => {
  it('leaves a title that carries one intent alone', () => {
    const result = evaluateMixedIntent({
      commitTitles: [SINGLE_INTENT_TITLE],
      changedFiles: ['src/summary.js'],
    });

    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
    expect(result.intents).toEqual(['feat']);
  });

  it('flags a title that names two conventional commit prefixes', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['fix(parser): accept empty input and feat(parser): reject it'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.outcome).toBe('flagged');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('mixed-intent-title');
    expect(result.findings[0]?.changedFiles).toEqual([]);
    expect(result.findings[0]?.message).toContain('a bugfix');
    expect(result.findings[0]?.message).toContain('a new feature');
  });

  it('names the kinds of change in plain words, not as commit prefixes', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['fix(parser): accept empty input and feat(parser): reject it'],
      changedFiles: ['src/summary.js'],
    });

    // The reader of the panel has never heard of a conventional commit prefix
    // (docs/08 §3): the message says what the change looks like.
    expect(result.findings[0]?.message).toBe(
      'This PR looks like a bugfix and a new feature. Split it, or say why it belongs together.',
    );
  });

  it('flags a title that carries a second prefix later in the same title', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input, fix(parser): handle null'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.outcome).toBe('flagged');
    expect(result.findings[0]?.kind).toBe('mixed-intent-title');
    expect(result.intents).toEqual(['feat', 'fix']);
  });

  it('reads the prefix after a work item key', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['[ABC-123] feat(parser): accept empty input'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.findings).toEqual([]);
    expect(result.intents).toEqual(['feat']);
  });

  it('reads the prefix after a work item key that is not bracketed', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['ABC-123: feat(parser): accept empty input'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.findings).toEqual([]);
    expect(result.intents).toEqual(['feat']);
  });

  it('reads a prefix that carries a scope', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.findings).toEqual([]);
    expect(result.intents).toEqual(['feat']);
  });
});

describe('evaluateMixedIntent — Rule B, the cross-module spread', () => {
  const moduleNames = ['src', 'lib', 'app', 'services', 'packages'];

  const modulesAt = (count: number): string[] =>
    Array.from({ length: count }, (_unused, index) => `${moduleNames[index]}/file.ts`);

  it('leaves a pull request that stays below the threshold alone', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input'],
      changedFiles: modulesAt(2),
    });

    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
  });

  it('leaves a pull request that sits exactly at the threshold alone', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input'],
      changedFiles: modulesAt(3),
    });

    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
    expect(result.modules).toHaveLength(3);
  });

  it('flags a pull request that reaches one module above the threshold', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input'],
      changedFiles: modulesAt(4),
    });

    expect(result.outcome).toBe('flagged');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('cross-module-spread');
    expect(result.findings[0]?.message).toContain('4 top-level directories');
  });

  it('reads the threshold it applies from the exported constant', () => {
    // The three tests above pin the behaviour at 2, 3 and 4 directories; this
    // one ties those numbers to the constant the module ships.
    expect(CROSS_MODULE_THRESHOLD).toBe(3);
  });

  it('counts the modules of the changed files', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['feat(parser): accept empty input'],
      changedFiles: ['src/summary.js', 'src/pr-title.js', 'lib/format.js'],
    });

    expect(result.modules).toEqual(['src', 'lib']);
    expect(result.outcome).toBe('clean');
  });

  it('pins the threshold itself, so the constant cannot drift unnoticed', () => {
    expect(CROSS_MODULE_THRESHOLD).toBe(3);
  });

  it('does not count documentation, configuration and assets as modules', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['docs: describe the modules'],
      changedFiles: [
        'README.md',
        'docs/one/two/three.md',
        'docs/one/two/four.md',
        'guides/five/six/seven.md',
        'config/app.yml',
      ],
    });

    expect(result.modules).toEqual([]);
    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
  });
});

describe('evaluateMixedIntent — the advisory contract', () => {
  it('never blocks, whatever it finds', () => {
    const results: MixedIntentFinding[][] = [
      evaluateMixedIntent({
        commitTitles: ['fix(parser): accept empty input and feat(parser): reject it'],
        changedFiles: ['src/summary.js'],
      }).findings,
      evaluateMixedIntent({
        commitTitles: ['feat(parser): accept empty input'],
        changedFiles: ['src/x.ts', 'lib/x.ts', 'app/x.ts', 'services/x.ts'],
      }).findings,
    ];

    for (const findings of results) {
      expect(findings.length).toBeGreaterThan(0);
      for (const finding of findings) {
        expect(finding.blocking).toBe(false);
      }
    }
  });

  it('leaves a documentation-only pull request alone', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['docs: explain the modules'],
      changedFiles: ['README.md', 'docs/architecture.md'],
    });

    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
  });

  it('leaves a title that only mentions a prefix alone', () => {
    // "docs: show an example of `feat:` usage" is one documentation change.
    const result = evaluateMixedIntent({
      commitTitles: ['docs: show an example of feat: usage'],
      changedFiles: ['docs/usage.md'],
    });

    expect(result.outcome).toBe('clean');
    expect(result.findings).toEqual([]);
  });

  it('names two changes of the same kind in plain English', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['fix(parser): accept empty input and fix(parser): reject it'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.outcome).toBe('flagged');
    expect(result.findings[0]?.message).toBe(
      'This PR looks like two bugfixes. Split it, or say why it belongs together.',
    );
  });

  it('names two different kinds of change in the same grammatical shape', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['docs: describe the flag and feat(parser): add it'],
      changedFiles: ['src/summary.js'],
    });

    expect(result.findings[0]?.message).toBe(
      'This PR looks like a documentation change and a new feature. Split it, or say why it belongs together.',
    );
  });
});

describe('evaluateMixedIntent — what could not be decided', () => {
  it('says it could not decide when there is nothing to read', () => {
    const result = evaluateMixedIntent({});

    expect(result.outcome).toBe('unknown');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.kind).toBe('intent-unknown');
    expect(result.findings[0]?.blocking).toBe(false);
  });

  it('says it could not decide when there is no commit title', () => {
    const result = evaluateMixedIntent({ changedFiles: ['src/summary.js'] });

    expect(result.outcome).toBe('unknown');
    expect(result.findings[0]?.kind).toBe('intent-unknown');
    expect(result.findings[0]?.message).toContain('commit title');
  });

  it('says it could not decide when there is no changed file', () => {
    const result = evaluateMixedIntent({ commitTitles: [SINGLE_INTENT_TITLE] });

    expect(result.outcome).toBe('unknown');
    expect(result.findings[0]?.kind).toBe('intent-unknown');
    expect(result.findings[0]?.message).toContain('changed file');
  });

  it('still reports what it did decide when the other rule could not be applied', () => {
    const result = evaluateMixedIntent({
      commitTitles: ['fix(parser): accept empty input and feat(parser): reject it'],
    });

    expect(result.outcome).toBe('flagged');
    expect(result.findings.map((finding) => finding.kind)).toEqual([
      'mixed-intent-title',
      'intent-unknown',
    ]);
  });
});
