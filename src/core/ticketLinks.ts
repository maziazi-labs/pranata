/**
 * The pure reading of a ticket's links.
 *
 * These rules live in the core because two apps need them and only one of
 * them may read Jira: the site app reads the links of a ticket from the
 * platform, and the pull request app may not read Jira at all — it still has
 * to say what the links of a ticket mean when it is asked about them.
 *
 * Nothing here touches the platform: a link, a field and a page id are read
 * out of plain data, and the same answer is given for the same data in both
 * apps.
 */

import {
  ACCEPTANCE_CRITERIA_FIELDS,
  carriesAcceptanceCriteria,
  isTicketField,
} from './contextSlice';
import type { JiraIssuePayload } from './contextSlice';

/** A link from a ticket to something outside Jira. */
export interface JiraRemoteLink {
  /** The address of the thing the link points at. */
  url: string;
  /** Its title, when the platform gave one. */
  title?: string;
}

/**
 * Picks the field the acceptance criteria of an issue live in.
 *
 * A field of the ticket is never picked: the title, the description and the
 * labels are the ticket's own fields, and a picker that handed the title to
 * the model as the acceptance criteria would answer with the title.
 *
 * A field that carries a bullet and nothing else carries no criteria: the
 * rule is the one the core reads, so that the two layers do not disagree
 * about the same value.
 *
 * @param issue the issue that was read
 * @param candidates the fields to look at
 * @returns the field that carries criteria, or `null` when none of them does
 */
export function pickAcceptanceCriteriaField(
  issue: JiraIssuePayload,
  candidates: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): string | null {
  const fields = issue.fields;
  if (fields === null || fields === undefined) return null;

  for (const candidate of candidates) {
    if (isTicketField(candidate)) continue;
    if (!Object.hasOwn(fields, candidate)) continue;
    if (carriesAcceptanceCriteria(fields[candidate])) return candidate;
  }

  return null;
}

/**
 * What the links of a ticket say about the Confluence page it is checked against.
 */
export interface ConfluencePageAnswer {
  /**
   * The id of the page, when a link that was read names one.
   *
   * The id is carried even when the answer may not be trusted: the link that
   * was read names a page, and the id of it is a fact. What is not known is
   * whether it is **the** page of the ticket — the links may be a part of
   * one, and the page the ticket is checked against may be in a link that
   * was not read.
   */
  pageId: string | null;
  /**
   * Whether the answer may be trusted.
   *
   * It may not be when the links are a part of one — the page may be in a
   * link that was not read — or when the site of the ticket could not be
   * named. A page that was not looked for is not a page the ticket does not
   * link to, and a caller that got such an answer may not say that the
   * ticket links to no page.
   */
  known: boolean;
}

/**
 * Finds the Confluence page among the remote links of a ticket.
 *
 * The link has to name a page of **this** site: a link to another site that
 * happens to carry the same shape is not a page of this one, and the check
 * would be made against a page of another team.
 *
 * The answer says whether it may be trusted, because "no link names a page"
 * and "the page was not looked for" are two different things: the first is
 * a ticket that links to no page, and the second is a ticket whose page is
 * not known. The id of a page that a link **that was read** names is carried
 * all the same — the id is a fact, and only the trust of the answer is in
 * doubt.
 *
 * @param links the links the ticket carries
 * @param siteHost the host of the site the ticket lives on, from `readJiraIssue`
 * @param complete whether all the links of the ticket were read
 * @returns the page the ticket links to, and whether the answer may be trusted
 */
export function findConfluencePageInRemoteLinks(
  links: readonly JiraRemoteLink[],
  siteHost: string | null,
  complete: boolean,
): ConfluencePageAnswer {
  // The site of the ticket is not known: no link can be read as a page of
  // it, and the page is not known either.
  if (siteHost === null) return { pageId: null, known: false };

  let pageId: string | null = null;
  for (const link of links) {
    const id = pageIdOf(link.url, siteHost);
    if (id !== null) {
      pageId = id;
      break;
    }
  }

  // The links are a part of one: the id that was found is carried, but the
  // answer may not be trusted — the page may be in a link that was not read.
  return { pageId, known: complete };
}

/**
 * The page id a Confluence link names.
 *
 * The link has to name a page of the site the ticket lives on: the shape of
 * a page link is not enough, and the host of the link is what says whose
 * page it is. A site this client could not name names no page — the caller
 * that cannot name the site may not say that the ticket links to no page.
 *
 * @param url the link the issue carries
 * @param siteHost the host of the site the ticket lives on
 * @returns the id of the page, or `null` when the link names no page of it
 */
function pageIdOf(url: string, siteHost: string | null): string | null {
  if (siteHost === null) return null;

  const address = readAddress(url);
  if (address === null) return null;

  // A page of this site, under its wiki.
  if (address.hostname !== siteHost) return null;
  if (!address.pathname.includes('/wiki/')) return null;

  const match =
    /\/pages\/(\d+)/.exec(address.pathname) ??
    /\/content\/(\d+)/.exec(address.pathname) ??
    /[?&]pageId=(\d+)/.exec(address.search);
  if (match === null) return null;
  const id = match[1];
  return id === undefined ? null : id;
}

/**
 * The address a link carries.
 *
 * @param url the link the issue carries
 * @returns the address, or `null` when it is not one
 */
export function readAddress(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
