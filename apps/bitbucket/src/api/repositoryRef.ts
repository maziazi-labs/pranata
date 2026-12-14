/**
 * The repository a Bitbucket event is about.
 *
 * The reader lives here, and not in `bitbucket.ts`, because the handlers of the
 * app read the repository out of the event before they read anything else, and
 * the tests of the handlers stand in for the whole of `bitbucket.ts`: a reader
 * that lived there would be stood in for as well, and the tests would prove
 * nothing about the shape of the event.
 *
 * The shape of the payload was **measured**, not guessed: the Atlassian
 * documentation for the Bitbucket trigger payload is not reachable (every page
 * under `platform/forge/modules/bitbucket/…`,
 * `understand-bitbucket-cloud-triggers/` and `understand-bitbucket-cloud-apis/`
 * answers 404), so the payload was recorded by the recon probe in the
 * **development** workspace on 2026-12-09. What it carries is:
 *
 * - `repository.uuid` — the uuid of the repository, **spelled with braces**;
 * - `repository.slug` — the slug of the repository;
 * - `workspace.uuid` — the uuid of the workspace the repository is in,
 *   spelled with braces;
 * - `context.cloudId` — the same workspace, under the name the site carries it
 *   by.
 *
 * The uuid of the repository is unwrapped **once**, here: the store refuses
 * the braces the platform spells it with, and the braces are put back on the
 * way out to the API.
 */

import { unwrapUuid } from '../../../../src/core/uuid';
import { readRecord, readString } from '../../../../src/api/http';
import type { RepositoryAddress } from '../../../../src/core/types';

/**
 * The repository a read is about.
 *
 * The UUID is the one thing every caller has. The workspace and the slug are
 * used when they are known, and the UUID is the fallback.
 */
export interface RepositoryRef {
  /** The repository's UUID — with or without the braces the platform spells it with. */
  uuid: string;
  /**
   * The workspace, when the caller knows it.
   *
   * The workspace is known under its slug and under its uuid, and the uuid is
   * the spelling the payload of an event carries it in.
   */
  workspace?: string;
  /** The repository slug, when the caller knows it. */
  slug?: string;
  /**
   * The spelling of the repository's path, when the caller knows it.
   *
   * A caller that reads more than one thing of the same repository resolves
   * the spelling once — `resolveRepository()` — and carries it here, so that
   * the other reads do not ask again for a spelling the platform has already
   * refused.
   *
   * The spelling is carried as **text** — the path of the repository under
   * `/2.0/repositories` — and not as a `Route`. A `Route` is an object the
   * platform's own tooling cannot carry: a spelling that came back from a
   * round trip through JSON is a plain object, and a plain object written
   * into a path becomes `[object Object]`. Text survives that trip, and the
   * path is written from the text here, where it is checked.
   */
  root?: string;
}

/**
 * The repository a read is about, with the address it was given.
 *
 * The address is carried **only where it is known**: a field that is not
 * known is absent, and a field that is present and empty is a name the
 * platform does not know — which is worse than a name that is missing.
 *
 * @param uuid the uuid of the repository
 * @param address where the repository lives, as far as the caller knows it
 * @returns the reference the API is asked with
 */
export function repositoryRefOf(uuid: string, address: RepositoryAddress = {}): RepositoryRef {
  const ref: RepositoryRef = { uuid };
  if (address.workspace !== undefined) ref.workspace = address.workspace;
  if (address.slug !== undefined) ref.slug = address.slug;
  if (address.root !== undefined) ref.root = address.root;
  return ref;
}

/**
 * The repository a Bitbucket event is about.
 *
 * The payload of a pull request event carries the repository under its uuid
 * and under its slug, and the workspace under its uuid; the context of the
 * call carries the same workspace id as the cloud id of the site.
 *
 * @param event the event the platform delivered
 * @returns the repository of the event, or `null` when it carries none
 */
export function repositoryRefOfEvent(event: unknown): RepositoryRef | null {
  const payload = readRecord(event);
  if (payload === null) return null;
  const repository = readRecord(payload.repository);
  if (repository === null) return null;
  const uuid = readString(repository.uuid);
  if (uuid === null || uuid.length === 0) return null;

  const ref: RepositoryRef = { uuid: unwrapUuid(uuid) };
  const workspace = workspaceOfEvent(payload);
  if (workspace !== null) ref.workspace = workspace;
  const slug = readString(repository.slug);
  if (slug !== null && slug.length > 0) ref.slug = slug;
  return ref;
}

/**
 * The workspace of an event.
 *
 * The payload carries the workspace under its uuid, and the context of the
 * call carries the same id as the cloud id of the site. The uuid is kept
 * with the braces the platform spells it with, because a path needs them.
 *
 * @param payload the event the platform delivered
 * @returns the workspace of the event, or `null` when it carries none
 */
function workspaceOfEvent(payload: Record<string, unknown>): string | null {
  const workspace = readRecord(payload.workspace);
  const uuid = workspace === null ? null : readString(workspace.uuid);
  if (uuid !== null && uuid.length > 0) return uuid;
  const context = readRecord(payload.context);
  const cloudId = context === null ? null : readString(context.cloudId);
  if (cloudId !== null && cloudId.length > 0) return `{${cloudId}}`;
  return null;
}
