import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The version of the release, checked against itself.
 *
 * A release PR moves the version in three places at once — the manifest of
 * the package, the lockfile and the manifest of release-please — and writes
 * the note of the release under the same version in the changelog. The three
 * are written by a tool, and a tool that is asked twice does not always
 * answer the same way.
 *
 * Nothing else in the suite sees the version: a manifest that says `1.15.1`
 * while the lockfile says `1.15.0` builds, lints and tests perfectly, and
 * the tag of the release is made from one of them. This test is the guard
 * that says the four answers are one answer.
 *
 * It reads the files of the repository rather than importing them, because
 * the version of a release is a fact about the **checkout**, not about the
 * module that happens to sit next to this test.
 */

/** The root of the repository, found from the file this test lives in. */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Reads a file of the repository.
 *
 * @param relative the path of the file, from the root of the repository
 * @returns the text of the file
 */
function readRepositoryFile(relative: string): string {
  return readFileSync(resolve(repoRoot, relative), 'utf8');
}

/**
 * Reads a JSON file of the repository.
 *
 * @param relative the path of the file, from the root of the repository
 * @returns the value of the file
 */
function readRepositoryJson(relative: string): unknown {
  return JSON.parse(readRepositoryFile(relative)) as unknown;
}

/**
 * Reads the version of a JSON file that carries one.
 *
 * @param relative the path of the file, from the root of the repository
 * @param key the name of the field that holds the version
 * @returns the version
 */
function readVersionOf(relative: string, key: string): string {
  const value = readRepositoryJson(relative);
  if (typeof value !== 'object' || value === null) {
    throw new Error(`${relative} is not an object`);
  }
  const version = (value as Record<string, unknown>)[key];
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error(`${relative} carries no version under "${key}"`);
  }
  return version;
}

/**
 * The version of the package, as the manifest of the package says it.
 *
 * @returns the version
 */
function packageVersion(): string {
  return readVersionOf('package.json', 'version');
}

/**
 * The version of the lockfile, as its own root says it.
 *
 * @returns the version
 */
function lockfileVersion(): string {
  return readVersionOf('package-lock.json', 'version');
}

/**
 * The version of the lockfile, as the entry of the root package says it.
 *
 * The lockfile carries the version twice, and the two are written by hand
 * when the version moves, so both are read.
 *
 * @returns the version
 */
function lockfileRootVersion(): string {
  const value = readRepositoryJson('package-lock.json');
  if (typeof value !== 'object' || value === null) {
    throw new Error('package-lock.json is not an object');
  }
  const packages = (value as Record<string, unknown>)['packages'];
  if (typeof packages !== 'object' || packages === null) {
    throw new Error('package-lock.json carries no packages');
  }
  const root = (packages as Record<string, unknown>)[''];
  if (typeof root !== 'object' || root === null) {
    throw new Error('package-lock.json carries no root package');
  }
  const version = (root as Record<string, unknown>)['version'];
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error('package-lock.json carries no version for the root package');
  }
  return version;
}

/**
 * The version release-please keeps for the release.
 *
 * @returns the version
 */
function manifestVersion(): string {
  return readVersionOf('.release-please-manifest.json', '.');
}

/**
 * The version the top of the changelog names.
 *
 * @returns the version
 */
function changelogVersion(): string {
  const match = /^## \[([^\]]+)\]/m.exec(readRepositoryFile('CHANGELOG.md'));
  if (match === null || match[1] === undefined) {
    throw new Error('the changelog names no version at the top');
  }
  return match[1];
}

describe('the version of the release', () => {
  it('is the version of the lockfile', () => {
    expect(lockfileVersion()).toBe(packageVersion());
    expect(lockfileRootVersion()).toBe(packageVersion());
  });

  it('is the version release-please keeps', () => {
    expect(manifestVersion()).toBe(packageVersion());
  });

  it('is the version the changelog opens with', () => {
    expect(changelogVersion()).toBe(packageVersion());
  });
});
