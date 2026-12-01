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
import { unwrapUuid } from './uuid';

/**
 * The pull request a panel is about.
 *
 * The repository UUID is **unwrapped** — no braces — because Forge storage
 * rejects the braced form, and the braces are taken off once, here, at the
 * boundary.
 */
export type PanelTarget = PrRef;

/**
 * What the page of a panel sends to the server.
 *
 * Every field is optional and every field is checked: the page is not
 * trusted, and a request that names no pull request is refused rather than
 * guessed at.
 *
 * It is a type and not an interface on purpose: the platform's own type for
 * a payload is an index signature, and only a type gets one implicitly.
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
  panelAction?: string | undefined;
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
 * The field of a payload that names the action that was pressed.
 *
 * It is the app's own name and not the platform's: the platform's markers
 * say that the platform ran an action, and this one says that the app's own
 * page was asked to do something.
 */
const PANEL_ACTION_FIELD = 'panelAction';

/**
 * Reads the pull request out of the context of a panel.
 *
 * The context carries the pull request and the repository under
 * `extension`, and the same two under their own names on some surfaces.
 * Both are read, and the first one that names a pull request wins.
 *
 * @param context the context the platform delivered
 * @returns the pull request, or `null` when the context names none
 */
export function readPanelContextTarget(context: unknown): PanelTarget | null {
  const root = isRecord(context) ? context : {};
  const extension = isRecord(root.extension) ? root.extension : {};

  const pullRequest = firstRecord(extension.pullRequest, root.pullRequest);
  const repository = firstRecord(extension.repository, root.repository);

  const prId = positiveIntOf(pullRequest.id);
  const uuid = stringOf(repository.uuid);
  if (prId === null || uuid === null) {
    return null;
  }
  return targetOf(uuid, prId);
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

/** The first of two values that is an object. */
function firstRecord(...values: unknown[]): Record<string, unknown> {
  for (const value of values) {
    if (isRecord(value)) return value;
  }
  return {};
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
