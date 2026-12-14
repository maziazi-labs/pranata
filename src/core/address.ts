/**
 * The address of a repository.
 *
 * The platform answers a repository under its workspace and its slug, and
 * never under the repository alone (measured 2026-12-09 against the
 * Bitbucket Cloud API). Every read therefore has to carry the workspace, and
 * the app has to learn it once and remember it: the trigger that names the
 * repository names the workspace too, and the panel that shows it knows only
 * the uuid of the repository until the context is read.
 *
 * The address is copied field by field, and a field that is not known is
 * left out: a field that is present and empty is a name the platform does
 * not know, which is worse than a name that is missing.
 */

import type { RepositoryAddress } from './types';

/**
 * The address a value carries, without the fields it does not carry.
 *
 * @param value the value whose address is read
 * @returns the address, with only the fields that are known
 */
export function addressOf(value: RepositoryAddress): RepositoryAddress {
  const address: RepositoryAddress = {};
  if (value.workspace !== undefined) address.workspace = value.workspace;
  if (value.slug !== undefined) address.slug = value.slug;
  if (value.root !== undefined) address.root = value.root;
  return address;
}
