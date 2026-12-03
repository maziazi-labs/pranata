/**
 * The Jira client of the pull request app — a client that reads nothing.
 *
 * The platform does not let one app hold a pull request scope and a site
 * scope at the same time: an app that reads Bitbucket may not read Jira, and
 * an app that reads Jira may not read Bitbucket. Pranata is therefore two
 * apps, and this is the Jira client of the one that reads pull requests.
 *
 * This client exists because the Check module asks about the ticket of a
 * pull request, and the question has to be asked in the same shape in both
 * apps — but in this app the ticket may not be read at all. Every read here
 * ends in the same failure, and the caller reports `unknown` with the reason
 * the failure carries: a ticket this app may not read is not a ticket without
 * criteria.
 *
 * The pure reading of a ticket — which field carries its acceptance
 * criteria, and which Confluence page its links name — lives in the core and
 * is exported from here unchanged, because it is the same rule in both apps.
 */

import { ACCEPTANCE_CRITERIA_FIELDS } from '../../../../src/core/contextSlice';
import type { JiraIssuePayload } from '../../../../src/core/contextSlice';
import {
  findConfluencePageInRemoteLinks,
  pickAcceptanceCriteriaField,
} from '../../../../src/core/ticketLinks';
import type { ConfluencePageAnswer, JiraRemoteLink } from '../../../../src/core/ticketLinks';
import type { ApiResult } from '../../../../src/api/http';
import type { JiraCommentPayload } from '../../../../src/core/contextSlice';

export { ACCEPTANCE_CRITERIA_FIELDS };
export { findConfluencePageInRemoteLinks, pickAcceptanceCriteriaField };
export type { ConfluencePageAnswer, JiraRemoteLink };

/**
 * The failure every read of Jira ends in here.
 *
 * The code is `forbidden`: the app may not read this. It is not `not_found`
 * and not `unreachable` — the platform was never asked, because this app
 * holds no scope that would let it ask.
 */
const NO_JIRA_SCOPE: ApiResult<never> = {
  ok: false,
  failure: { code: 'forbidden', status: null },
};

/** An issue that was read, and what the site refused to answer. */
export interface JiraIssueRead {
  /** The issue, as the platform spells it. */
  issue: JiraIssuePayload;
  /** The acceptance-criteria fields the site does not have. */
  refusedCriteriaFields: string[];
  /** The acceptance-criteria fields the site has but this client cannot read. */
  unreadableCriteriaFields: string[];
  /** The fields of the ticket that this client could not read. */
  unreadableFields: string[];
  /** The host of the site the ticket lives on. */
  siteHost: string | null;
}

/**
 * Reads one issue.
 *
 * @param issueKey the key of the issue
 * @param criteriaFields the fields the acceptance criteria may live in
 * @returns the failure this app always ends in
 */
export async function readJiraIssue(
  issueKey: string,
  criteriaFields: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): Promise<ApiResult<JiraIssueRead>> {
  void issueKey;
  void criteriaFields;
  return NO_JIRA_SCOPE;
}

/**
 * Reads the comments of one issue.
 *
 * @param issueKey the key of the issue
 * @returns the failure this app always ends in
 */
export async function readJiraComments(
  issueKey: string,
): Promise<ApiResult<{ comments: JiraCommentPayload[]; complete: boolean }>> {
  void issueKey;
  return NO_JIRA_SCOPE;
}

/**
 * Reads the remote links of one issue.
 *
 * @param issueKey the key of the issue
 * @returns the failure this app always ends in
 */
export async function readJiraRemoteLinks(
  issueKey: string,
): Promise<ApiResult<{ links: JiraRemoteLink[]; complete: boolean }>> {
  void issueKey;
  return NO_JIRA_SCOPE;
}
