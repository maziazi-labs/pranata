/**
 * The one place where two spellings of a path are compared.
 *
 * Paths arrive from several places — a diffstat, a bug history, a diff — and
 * they do not always spell the same file the same way. Two rules live here
 * so that every module follows them:
 *
 * - **the same file must compare as the same file.** `./src/a.ts` and
 *   `src/a.ts` are one path, and a bug history that spells the file the
 *   other way must still be found; and
 * - **the order between two paths must not depend on the machine.** The
 *   rules of `localeCompare` belong to the machine the app runs on, so two
 *   installations could read the same files in a different order. Code
 *   points do not move.
 */

/**
 * Compares two paths by their code points.
 *
 * @param left the first path
 * @param right the second path
 * @returns the order of the two paths
 */
export function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Puts a path into the spelling every module compares by.
 *
 * @param path the path as it was written
 * @returns the path without a leading `./`, a leading `/` or a doubled
 *   separator
 */
export function normalizePath(path: string): string {
  let normalized = path.trim();
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/{2,}/g, '/');
  if (normalized.startsWith('/')) normalized = normalized.slice(1);
  return normalized;
}
