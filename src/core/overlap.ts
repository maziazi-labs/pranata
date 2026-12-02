/**
 * The rule of the overlap radar.
 *
 * Two pull requests overlap when they change **the same file**. The rule is
 * pure and lives in the core, because it is a business rule and not a
 * decision of a module: the Watch module reads it, and a test may read it
 * without a platform.
 *
 * The paths are compared in the spelling every module compares by, so that
 * `./src/a.ts` and `src/a.ts` are one file and not two.
 */

import { comparePaths, normalizePath } from './pathOrder';

/**
 * The files two pull requests have in common.
 *
 * The list holds each file once, in the order the paths compare by, so that
 * two runs of the rule answer the same list and a caller may write it down.
 *
 * @param mergedFiles the files the merged pull request changed
 * @param otherFiles the files the other pull request changed
 * @returns the files the two pull requests have in common
 */
export function overlappingFiles(
  mergedFiles: readonly string[],
  otherFiles: readonly string[],
): string[] {
  const other = new Set(otherFiles.map((file) => normalizePath(file)));
  const shared = new Set<string>();
  for (const file of mergedFiles) {
    const normalized = normalizePath(file);
    if (!other.has(normalized)) continue;
    shared.add(normalized);
  }
  return [...shared].sort(comparePaths);
}
