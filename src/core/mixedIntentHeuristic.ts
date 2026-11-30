/**
 * Deterministic detection of a pull request that mixes intents.
 *
 * A pull request that carries a bugfix *and* a refactor *and* a new feature
 * asks its reviewer to hold three different pictures of the code in their
 * head at once. This module points at that shape; it does not judge it.
 *
 * ## Rule A — the title carries more than one intent
 *
 * A conventional commit prefix names an intent: `fix:` is a bugfix, `feat:`
 * is a feature. A title that names two of them (`fix: correct the offset and
 * feat: add the flag`) is one commit doing two things, and so is a title
 * that carries a prefix and a second one later in the same title. The rule
 * reads one title at a time: a pull request may hold a `feat:` commit and a
 * `chore:` commit and still be one change.
 *
 * The prefixes are `CONVENTIONAL_PREFIXES`, the Conventional Commits set. A
 * prefix outside it names no intent this module understands, so it is
 * ignored rather than guessed at. A prefix counts when it starts a clause —
 * at the start of the subject line, after a work item key (`[ABC-123]
 * feat(parser): ...` or `ABC-123: feat(parser): ...`), after a separator, or
 * after the word "and" — and when a colon follows it. A prefix that is only
 * *mentioned* inside a sentence ("docs: show an example of `feat:` usage") is
 * not read as an intent: that title is one documentation change. Only the
 * subject line is read: the body of a commit message may quote a `docs:` line
 * without the commit being a documentation change.
 *
 * ## Rule B — extreme cross-module spread
 *
 * The changed files of a pull request reach the top-level directories of the
 * repository. `src/summary.js` and `src/pr-title.js` reach one module;
 * `lib/format.js` reaches another. A pull request that reaches more than
 * `CROSS_MODULE_THRESHOLD` distinct top-level modules is touching more of
 * the system than one change usually does. Three is the threshold: a pull
 * request that touches `src/`, `lib/` and `services/` is still plausibly one
 * change, but one that also reaches `packages/` is touching four parts of
 * the system.
 *
 * ## What this module never does
 *
 * **These findings are advisory. They never block: every finding this module
 * produces has `blocking: false`.** A heuristic must never stop a merge, and
 * it must never block a trivial or documentation-only pull request. Nothing
 * here can block anything — the merge check reads the deterministic checks
 * only (R2), and this module is not one of them.
 *
 * ## What could not be decided
 *
 * Both inputs are optional. A missing commit title list means Rule A could
 * not be applied, and a missing file list means Rule B could not be applied.
 * In either case the result says so (`intent-unknown`) rather than reporting
 * a clean result it did not earn (R9).
 */

import { classifyChangedFile } from './testEvidence';
import type { CoreFinding, HeuristicOutcome } from './types';

/** The kinds of finding this module produces. */
export type MixedIntentFindingKind =
  | 'mixed-intent-title'
  | 'cross-module-spread'
  | 'intent-unknown';

/**
 * One thing this module found.
 *
 * The `blocking` flag is narrowed to `false` in the type, not only in the
 * code that writes it: a heuristic flags, and a flag never stops a merge.
 */
export type MixedIntentFinding = CoreFinding<MixedIntentFindingKind> & { blocking: false };

/**
 * What this module concluded about a pull request.
 *
 * The wording differs from the deterministic checks on purpose: a heuristic
 * has no business saying `fail`, because `fail` elsewhere means "this may
 * stop a merge". The vocabulary itself lives in `types.ts`, next to the
 * other outcome words, and is re-exported here so that the callers of this
 * module keep their import path.
 */
export type MixedIntentOutcome = HeuristicOutcome;

export type { HeuristicOutcome } from './types';

/** What this module needs to know about a pull request. */
export interface MixedIntentInput {
  /** The titles of the pull request's commits. */
  commitTitles?: string[] | undefined;
  /** The changed paths of the pull request. */
  changedFiles?: string[] | undefined;
}

/** What this module concluded about a pull request. */
export interface MixedIntentResult {
  /** Whether the pull request looks like one change or several. */
  outcome: MixedIntentOutcome;
  /** The findings, in the order they were produced. */
  findings: MixedIntentFinding[];
  /** The commit titles that were inspected. */
  titles: string[];
  /** The conventional commit prefixes that were found in the titles. */
  intents: string[];
  /** The top-level modules the changed files reached. */
  modules: string[];
}

/**
 * The conventional commit prefixes that name an intent.
 *
 * The list is the Conventional Commits set. A prefix outside it names no
 * intent this module understands, so it is ignored rather than guessed at.
 */
export const CONVENTIONAL_PREFIXES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
  'deps',
] as const;

/**
 * The number of distinct top-level modules a pull request may reach before
 * its spread is worth mentioning.
 */
export const CROSS_MODULE_THRESHOLD = 3;

/**
 * Decides whether a pull request looks like one change or several.
 *
 * @param input the commit titles and the changed paths, both optional
 * @returns the outcome, the findings and what they were read from
 */
export function evaluateMixedIntent(input: MixedIntentInput): MixedIntentResult {
  const titles = (input.commitTitles ?? []).map((title) => title.trim()).filter((t) => t !== '');
  const changedFiles = (input.changedFiles ?? []).map((path) => path.trim()).filter((p) => p !== '');

  const findings: MixedIntentFinding[] = [];

  const intents = findIntents(titles);
  const titleFinding = findMixedIntentTitle(titles);
  if (titleFinding !== undefined) {
    findings.push(titleFinding);
  }

  const modules = findModules(changedFiles);
  const spreadFinding = findCrossModuleSpread(changedFiles, modules);
  if (spreadFinding !== undefined) {
    findings.push(spreadFinding);
  }

  const unknownFinding = findUndecided(titles, changedFiles);
  if (unknownFinding !== undefined) {
    findings.push(unknownFinding);
  }

  return {
    outcome: decideOutcome(findings),
    findings,
    titles,
    intents,
    modules,
  };
}

/**
 * The conventional commit prefixes the titles carry, in the order they were
 * first seen.
 */
function findIntents(titles: string[]): string[] {
  const seen: string[] = [];

  for (const title of titles) {
    for (const prefix of prefixesInTitle(title)) {
      if (!seen.includes(prefix)) {
        seen.push(prefix);
      }
    }
  }

  return seen;
}

/**
 * The conventional commit prefixes a single title carries.
 *
 * A prefix counts when it starts a clause: at the beginning of the subject,
 * after a work item key (`[ABC-123] feat(parser): ...` or `ABC-123: feat(parser): ...`),
 * after a separator (`;`, `,`, `+`, `/`, `]`, `:`) or after the word "and". A
 * prefix that is merely mentioned inside a sentence — "docs: show an example
 * of `feat:` usage" — does not count, because that title is one
 * documentation change, not two changes.
 */
function prefixesInTitle(title: string): string[] {
  const subject = title.split('\n')[0] ?? '';
  const found: string[] = [];

  const pattern = new RegExp(
    `(?:^|[;,+\\/\\]:]\\s*|\\s+(?:and|also|plus)\\s+)(${CONVENTIONAL_PREFIXES.join('|')})(?:\\([^)]*\\))?!?:`,
    'gi',
  );

  for (const match of subject.matchAll(pattern)) {
    const named = match[1];
    if (named !== undefined) {
      found.push(named.toLowerCase());
    }
  }

  return found;
}

/**
 * Rule A: the title that carries more than one intent.
 *
 * A title that names two prefixes is one commit doing two things, and a title
 * that names the same prefix twice is two changes under one label.
 *
 * The message names the kinds of change the way a person names them — "a
 * bugfix and a refactor", not "feat and fix" — because the reader of the
 * panel has never heard of a conventional commit prefix (docs/08 §3).
 */
function findMixedIntentTitle(titles: string[]): MixedIntentFinding | undefined {
  for (const title of titles) {
    const occurrences = prefixesInTitle(title);
    if (occurrences.length > 1) {
      const intents = distinctPrefixes(occurrences);
      const message =
        intents.length > 1
          ? `This PR looks like ${listIntents(intents)}. Split it, or say why it belongs together.`
          : `This PR looks like two ${listPluralIntents(intents)}. Split it, or say why it belongs together.`;
      return {
        kind: 'mixed-intent-title',
        blocking: false,
        changedFiles: [],
        message,
      };
    }
  }

  return undefined;
}

/** The prefixes of a list, without repeats, in the order they were seen. */
function distinctPrefixes(prefixes: string[]): string[] {
  const distinct: string[] = [];

  for (const prefix of prefixes) {
    if (!distinct.includes(prefix)) {
      distinct.push(prefix);
    }
  }

  return distinct;
}

/**
 * Rule B: the changed files that reach more modules than a threshold.
 */
function findCrossModuleSpread(
  changedFiles: string[],
  modules: string[],
): MixedIntentFinding | undefined {
  if (modules.length <= CROSS_MODULE_THRESHOLD) {
    return undefined;
  }

  return {
    kind: 'cross-module-spread',
    blocking: false,
    changedFiles,
    message: `This PR changes files in ${modules.length} top-level directories (${modules.join(', ')}). That is usually more than one change. Split it, or say why it belongs together.`,
  };
}

/**
 * The finding for a rule that could not be applied.
 *
 * A missing title list means Rule A was not read; a missing file list means
 * Rule B was not read. Saying so is better than reporting a clean result
 * that nobody earned.
 */
function findUndecided(titles: string[], changedFiles: string[]): MixedIntentFinding | undefined {
  const missingTitles = titles.length === 0;
  const missingFiles = changedFiles.length === 0;

  if (missingTitles && missingFiles) {
    return {
      kind: 'intent-unknown',
      blocking: false,
      changedFiles: [],
      message:
        "Couldn't check whether this PR is one change or several: neither a commit title nor a changed file was available.",
    };
  }

  if (missingTitles) {
    return {
      kind: 'intent-unknown',
      blocking: false,
      changedFiles: [],
      message:
        "Couldn't check whether this PR is one change or several: no commit title was available.",
    };
  }

  if (missingFiles) {
    return {
      kind: 'intent-unknown',
      blocking: false,
      changedFiles: [],
      message:
        "Couldn't check how wide this PR is: no changed file was available.",
    };
  }

  return undefined;
}

/**
 * The top-level modules the changed files reach.
 *
 * The module of a path is its first segment: `src/summary.js` and
 * `src/pr-title.js` reach one module, `lib/format.js` reaches another. A
 * file at the root of the repository reaches no module of its own.
 *
 * Only the changed files that carry behaviour count. Documentation,
 * configuration and assets do not make a pull request wide: a sweep that
 * edits prose in four directories is not a pull request that touches four
 * parts of the system, and saying so would be noise.
 */
function findModules(changedFiles: string[]): string[] {
  const modules: string[] = [];

  for (const path of changedFiles) {
    const kind = classifyChangedFile(path);
    if (kind !== 'source' && kind !== 'test') {
      continue;
    }

    const segment = path.split('/')[0];
    if (segment === undefined || segment === '' || segment === path) {
      continue;
    }
    if (!modules.includes(segment)) {
      modules.push(segment);
    }
  }

  return modules;
}

/**
 * The outcome the findings support.
 *
 * A flagged result is a note, not a block: `flagged` says the pull request
 * looks mixed, and every finding behind it has `blocking: false`.
 */
function decideOutcome(findings: MixedIntentFinding[]): MixedIntentOutcome {
  if (findings.some((finding) => finding.kind !== 'intent-unknown')) {
    return 'flagged';
  }
  if (findings.length > 0) {
    return 'unknown';
  }
  return 'clean';
}

/**
 * The kinds of change, as a person names them.
 *
 * The prefix is an internal label; the word is what the reader understands.
 * The list follows the wording of docs/08 §3, which says a mixed change
 * reads as *"a bugfix and a refactor and a new feature"*.
 */
const PREFIX_WORDS: Record<string, string> = {
  feat: 'a new feature',
  fix: 'a bugfix',
  docs: 'a documentation change',
  style: 'a styling change',
  refactor: 'a refactor',
  perf: 'a performance change',
  test: 'a test change',
  build: 'a build change',
  ci: 'a CI change',
  chore: 'a chore',
  revert: 'a revert',
  deps: 'a dependency change',
};

/** The intents as a readable list. */
function listIntents(prefixes: string[]): string {
  return prefixes.map((prefix) => PREFIX_WORDS[prefix] ?? `\`${prefix}\` changes`).join(' and ');
}

/**
 * The kinds of change, pluralised.
 *
 * "This PR looks like two bugfixes" — the same prefix twice is two changes of
 * the same kind, and the sentence has to read as English.
 */
const PREFIX_PLURALS: Record<string, string> = {
  feat: 'new features',
  fix: 'bugfixes',
  docs: 'documentation changes',
  style: 'styling changes',
  refactor: 'refactors',
  perf: 'performance changes',
  test: 'test changes',
  build: 'build changes',
  ci: 'CI changes',
  chore: 'chores',
  revert: 'reverts',
  deps: 'dependency changes',
};

/** The kinds of change as a plural noun phrase. */
function listPluralIntents(prefixes: string[]): string {
  return prefixes
    .map((prefix) => PREFIX_PLURALS[prefix] ?? `\`${prefix}\` changes`)
    .join(' and ');
}
