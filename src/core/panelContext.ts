/**
 * Reading the pull request a panel is about.
 *
 * The panel of a pull request and the card in its sidebar are told which
 * pull request they are showing by the **context** of the platform. The
 * context was measured on the development site on 2026-12-01: it carries
 * `extension.pullRequest.id` and `extension.repository.uuid`, the uuid
 * **wrapped in braces**, and it carries `accountId` of the person looking.
 * The context of a card is not measured, so the shape is read defensively:
 * a field that is there is used, and a field that is not is simply absent.
 *
 * The panel's own page also sends what it read, because a page that cannot
 * read its context should still be able to ask. What the **server** knows is
 * the truth, though: the server reads its own context first, and the page's
 * words are only a fallback.
 *
 * The rules here are pure functions over plain data, so they are unit-tested
 * without a tunnel, a dev site or a quota.
 */

import type { PrRef } from './types';
import { isUuidShape, unwrapUuid, wrapUuid } from './uuid';

/**
 * The pull request a panel is about.
 *
 * The repository UUID is **unwrapped** — no braces — because Forge storage
 * rejects the braced form, and the braces are taken off once, here, at the
 * boundary.
 */
export type PanelTarget = PrRef;

/**
 * The field of a payload that names the action that was pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 *
 * It is **exported**, because the store that hands out the scope of a press
 * and the resolver that refuses a foreign action have to name the same
 * field: two spellings of it would refuse every press, and nothing would say
 * why.
 */
export const PANEL_ACTION_FIELD = 'panelAction';

/**
 * What the page of a panel sends to the server.
 *
 * Every field is optional and every field is checked: the page is not
 * trusted, and a request that names no pull request is refused rather than
 * guessed at.
 *
 * It is a type and not an interface on purpose: the platform's own type for
 * a payload is an index signature, and only a type gets one implicitly.
 *
 * The field that names the pressed action is **computed**, so that the type
 * and the reader name it the same way.
 */
export type PanelPayload = {
  /** The UUID of the repository, with or without the braces it may carry. */
  repositoryUuid?: string | undefined;
  /** The number of the pull request. */
  prId?: number | undefined;
  /**
   * The name of the action that was pressed.
   *
   * It is there only when a person pressed a button, and it is what tells
   * the write path that a person asked.
   */
  [PANEL_ACTION_FIELD]?: string | undefined;
};

/**
 * The name of the action the button of the panel presses.
 *
 * It is the one name the write path accepts. A request that names another
 * action is refused: the page names the action it pressed, and a name the
 * app does not know is not a press of its button.
 */
export const PANEL_ACTION_RUN_CHECK = 'runCheck';

/**
 * The actions the panel's own buttons press.
 *
 * It is the **closed set** of them: a request that names another action is
 * not a press of the panel's button, and the store that takes the scope of a
 * press knows the set as well as the resolver that refuses the request does.
 */
export const PANEL_PRESS_ACTIONS: readonly string[] = [PANEL_ACTION_RUN_CHECK];

/**
 * Whether an action is one of the panel's own buttons.
 *
 * @param action the name of the action
 * @returns whether the panel has a button that presses it
 */
export function isPanelPressAction(action: string): boolean {
  return PANEL_PRESS_ACTIONS.includes(action);
}

/**
 * Reads the name of the action that was pressed out of the payload.
 *
 * @param payload the payload the page sent
 * @returns the name of the action, or `null` when the payload names none
 */
export function readPanelAction(payload: unknown): string | null {
  const root = isRecord(payload) ? payload : {};
  const value = root[PANEL_ACTION_FIELD];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Reads the pull request out of the context of a panel.
 *
 * The context carries the pull request and the repository under
 * `extension`, and the same two under their own names on some surfaces.
 *
 * The two halves are read **independently**: the number comes from the
 * first spelling that names one, and the repository from the first spelling
 * that names one. They are not taken from one spelling together, because a
 * context that names the pull request under `extension` and the repository
 * only under its own name would then name no pull request at all — and a
 * panel that could have named it would not. The pairing is the context's
 * own: the platform delivers one context, and the two halves in it belong
 * to the same pull request.
 *
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when the context names none
 */
export function readPanelContextTarget(context: unknown): PanelTarget | null {
  const root = isRecord(context) ? context : {};
  const extension = isRecord(root.extension) ? root.extension : {};

  const prId = firstPositiveInt(
    idOf(extension.pullRequest),
    idOf(root.pullRequest),
  );
  if (prId === null) {
    return null;
  }

  const workspace = workspaceOf(root, extension);

  for (const uuid of [uuidOf(extension.repository), uuidOf(root.repository)]) {
    const spelled = stringOf(uuid);
    if (spelled === null) {
      continue;
    }
    const target = targetOf(spelled, prId);
    if (target !== null) {
      return workspace === null ? target : { ...target, workspace };
    }
  }
  return null;
}

/**
 * The workspace the context names.
 *
 * The context of a panel carries the workspace under `workspaceId` — the
 * uuid of the workspace, spelled with the braces the platform spells it
 * with (measured on the development site on 2026-12-01) — and the trigger
 * context carries the same id under `cloudId`, unbraced. The extension may
 * carry the workspace as an object of its own. The first spelling that names
 * one wins, and a context that names none names no workspace: a panel that
 * knows only the repository is still a panel that knows its pull request.
 *
 * The name is **canonicalised** before it is handed back: a uuid that lost
 * its braces is put back into them, because the platform answers a path
 * under the slug of a workspace and under the uuid of one under two
 * different paths, and a uuid that is read as a slug is a read of a
 * repository that is not there.
 *
 * @param root the context the platform delivered
 * @param extension the extension of the context
 * @returns the workspace, or `null` when the context names none
 */
function workspaceOf(root: Record<string, unknown>, extension: Record<string, unknown>): string | null {
  const candidates = [
    stringOf(root.workspaceId),
    stringOf(root.cloudId),
    stringOf(uuidOf(extension.workspace)),
    stringOf(uuidOf(root.workspace)),
    stringOf(root.workspace),
  ];
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const trimmed = candidate.trim();
    if (trimmed.length === 0) continue;
    return canonicalWorkspace(trimmed);
  }
  return null;
}

/**
 * The workspace, in the spelling the platform answers a path under.
 *
 * A uuid is spelled with the braces the platform spells it with, and a slug
 * is left alone.
 *
 * @param workspace the name of the workspace
 * @returns the name in the spelling a path is written from
 */
function canonicalWorkspace(workspace: string): string {
  if (workspace.startsWith('{') && workspace.endsWith('}')) return workspace;
  if (isUuidShape(workspace)) return wrapUuid(workspace);
  return workspace;
}

/**
 * The workspace the context names, on its own.
 *
 * A context names the workspace even when it names no pull request: the
 * workspace is a property of the site the panel is on, and a caller that
 * knows the pull request from somewhere else still needs the workspace to
 * address the repository.
 *
 * @param context the context the platform delivered
 * @returns the workspace, or `null` when the context names none
 */
export function readPanelWorkspace(context: unknown): string | null {
  const root = isRecord(context) ? context : {};
  const extension = isRecord(root.extension) ? root.extension : {};
  return workspaceOf(root, extension);
}

/**
 * Reads the pull request out of the payload the page sent.
 *
 * The page sends the two things it read from its own context: the uuid of
 * the repository and the number of the pull request. Both are checked, and
 * the uuid is unwrapped once.
 *
 * @param payload the payload the page sent
 * @returns the pull request, or `null` when the payload names none
 */
export function readPanelPayloadTarget(payload: unknown): PanelTarget | null {
  const root = isRecord(payload) ? payload : {};
  const uuid = stringOf(root.repositoryUuid);
  const prId = positiveIntOf(root.prId);
  if (uuid === null || prId === null) {
    return null;
  }
  return targetOf(uuid, prId);
}

/**
 * The pull request of a repository and a number.
 *
 * The braces are taken off once, and a repository that is nothing but
 * braces and spaces is refused: it would name a key that no pull request can
 * own. A repository that still carries braces after the one unwrap is
 * refused as well — it is not a spelling of a uuid, and guessing at it would
 * name a pull request that does not exist.
 *
 * @param uuid the uuid of the repository, with or without braces
 * @param prId the number of the pull request
 * @returns the pull request, or `null` when the repository cannot be read
 */
function targetOf(uuid: string, prId: number): PanelTarget | null {
  const repoUuid = unwrapUuid(uuid).trim();
  if (repoUuid.length === 0 || repoUuid.includes('{') || repoUuid.includes('}')) {
    return null;
  }
  return { repoUuid, prId };
}

/**
 * The id of a pull request, when the value is an object that names one.
 *
 * @param value the value to look at
 * @returns the id it carries, or `undefined` when it carries none
 */
function idOf(value: unknown): unknown {
  return isRecord(value) ? value.id : undefined;
}

/**
 * The uuid of a repository, when the value is an object that names one.
 *
 * @param value the value to look at
 * @returns the uuid it carries, or `undefined` when it carries none
 */
function uuidOf(value: unknown): unknown {
  return isRecord(value) ? value.uuid : undefined;
}

/**
 * The first of several values that is the number of a pull request.
 *
 * The candidates are read one after the other, and the first that names a
 * pull request wins — a candidate that names nothing is not the end of the
 * search.
 *
 * @param values the values to look at, in order
 * @returns the number of the pull request, or `null` when none names one
 */
function firstPositiveInt(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = positiveIntOf(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

/** Whether a value is an object and not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A number of a pull request, when the value is one. */
function positiveIntOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/** A text, when the value is one and it is not empty. */
function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
