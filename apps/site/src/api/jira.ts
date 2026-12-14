/**
 * The Jira side of the boundary.
 *
 * Every read and the one write here run **as the user** (`api.asUser()`): the
 * issue, its comments, its remote links, the search of the issues that
 * mention a module, the access check of a ticket (`canReadJiraIssue`) and the
 * assignment of an issue to its author. Each of them is made from a panel a
 * developer is looking at, and each is made with their own permissions.
 *
 * The app's own grant is used by **nothing** here, and that is deliberate.
 * The checks run in the pull request app, not in this one, so there is no
 * trigger behind these reads — this app has no read that needs a person who
 * is not there. A read made with the app's own grant answers for everybody
 * and guards nothing: AMS-80761 was raised against exactly that, and the
 * reads that were named there are the reads of the workload, not these.
 *
 * The acceptance criteria are read from whichever field the ticket keeps them
 * in. Jira Cloud's own field is `customfield_10111`; a team that keeps them
 * in a field of its own names that field, and the caller says which fields
 * to ask for. A site that does not have one of them refuses the request, and
 * the fields are then asked for one at a time: a field the site does not have
 * must not take the other fields with it.
 *
 * The fields of a ticket are written in the **Atlassian Document Format**,
 * and the text of them is flattened here, at the boundary — see
 * `src/api/adf.ts`. Everything above the boundary reads text.
 */

import api, { route } from '@forge/api';
import type { APIResponse } from '@forge/api';

import type { JiraCommentPayload, JiraIssueFields, JiraIssuePayload } from '../../../../src/core/contextSlice';
import {
  ACCEPTANCE_CRITERIA_FIELDS,
  TICKET_FIELDS,
} from '../../../../src/core/contextSlice';
import {
  findConfluencePageInRemoteLinks,
  pickAcceptanceCriteriaField,
  readAddress,
} from '../../../../src/core/ticketLinks';
import type { ConfluencePageAnswer, JiraRemoteLink } from '../../../../src/core/ticketLinks';
import {
  failureOfStatus,
  isRecord,
  readArray,
  readJson,
  readNumber,
  readRecord,
  readString,
} from '../../../../src/api/http';
import type { ApiResult } from '../../../../src/api/http';
import { readTextField } from './adf';

// The pure reading of a ticket's links lives in the core, because the pull
// request app may not read Jira and still has to say what the links mean.
// The surface of this client does not change: the same names are exported
// from here.
export { findConfluencePageInRemoteLinks, pickAcceptanceCriteriaField };
export type { ConfluencePageAnswer, JiraRemoteLink };

/** How many comments one page holds. */
const COMMENT_PAGE_SIZE = 100;

/** How many pages of comments are read before the read is called incomplete. */
const MAX_COMMENT_PAGES = 20;

/**
 * How many links of one ticket are read.
 *
 * The endpoint answers with a plain list and names no page and no count, so
 * the list is read as the whole list it is given. The number of links this
 * client reads is bounded anyway, and a list that holds more than the bound
 * is a part of one: the links that were not read are not known to be there.
 */
const MAX_REMOTE_LINKS = 100;

/**
 * The fields the acceptance criteria may live in.
 *
 * The list is the one the slice in `src/core/contextSlice.ts` reads, so that
 * a read of an issue and a slice of it agree on where the criteria are. A
 * field that is not asked for is not returned, so a site that keeps the
 * criteria somewhere else needs its own id here.
 */
export { ACCEPTANCE_CRITERIA_FIELDS };

/** The fields every read of an issue asks for. */
const ISSUE_FIELDS = TICKET_FIELDS;

/**
 * The fields of the ticket that this client reads for itself.
 *
 * These are the fields the issue itself carries: the title, the description
 * and the labels. A field of this list is read into the shape the core
 * declares for it, and a field that cannot be read that way is named — see
 * `unreadableFields`.
 */
const TICKET_FIELD_NAMES = new Set<string>(TICKET_FIELDS);

/**
 * How many criteria fields one read of an issue may ask for.
 *
 * A site that has none of them refuses the request, and every field is then
 * asked for on its own: the reads of one issue are therefore **two** reads
 * — the request that was refused and the issue without the criteria — plus
 * **one** read per field. The number of fields is bounded here, so that the
 * reads of one issue stay bounded as well: two reads and two fields are
 * four, and a caller that names a long list of fields would otherwise make
 * as many calls as it names, and the calls of a trigger are the time of the
 * trigger.
 */
const MAX_CRITERIA_FIELDS = 2;

/** An issue that was read, and what the site refused to answer. */
export interface JiraIssueRead {
  /** The issue, as the platform spells it. */
  issue: JiraIssuePayload;
  /**
   * The acceptance-criteria fields the site does not have.
   *
   * A refused field is not a ticket without criteria: it is a ticket whose
   * criteria this client could not read. The caller says `unknown` when **no**
   * field that carries criteria could be read — when another field carries
   * them, the criteria are known and the refused field is nothing.
   */
  refusedCriteriaFields: string[];
  /**
   * The acceptance-criteria fields the site has but this client cannot read.
   *
   * A field that is there and that cannot be read is a field whose criteria
   * are not known. So is a field the site **answered for without carrying**
   * it: whether the field is there is not known. So is a field this client
   * did not ask for, because it asks for a bounded number of them. The
   * caller says `unknown` when no field that carries criteria could be read.
   */
  unreadableCriteriaFields: string[];
  /**
   * The fields of the ticket that this client could not read.
   *
   * The summary, the description and the labels are asked for with the issue,
   * and a site that answers 200 without one of them did not send it: whether
   * the field is empty is not known. So is a field the site sent in a shape
   * this client cannot read — a summary that is not a text, a description
   * that is neither a text nor a document, labels that are not a list of
   * texts. Such a field is named here, so that a caller does not read a
   * ticket without a title as a ticket that has one.
   *
   * A field of the site that this client **did not ask for** is named here
   * as well: it was not read, and it is not carried either. A field nobody
   * looked for may not travel in the answer in a shape nobody read — and
   * the shape of the acceptance criteria is read by name.
   *
   * A field the site sent as **empty** is not named: an empty description is
   * a ticket with no description, and that is known, and so are no labels.
   * A title is not empty — a ticket always has one — so a summary that is
   * not a text, and a summary that is empty, are named even when the site
   * sent them.
   */
  unreadableFields: string[];
  /**
   * The host of the site the ticket lives on.
   *
   * The platform answers an issue with the address of the issue itself, and
   * that address names the site. The host is what says whether a remote
   * link is a page of **this** site or of another one — see
   * `findConfluencePageInRemoteLinks`.
   *
   * `null` is not the same as a site without links: it is a site this client
   * could not name, and a caller that cannot name the site cannot say that
   * the ticket links to no page.
   */
  siteHost: string | null;
}

/**
 * Reads one issue.
 *
 * A site that does not have one of the acceptance-criteria fields refuses the
 * request that asks for it. The issue is then read without the criteria, and
 * each criteria field is asked for on its own — in one batch — so that one
 * field the site does not have does not take the other fields with it, and so
 * that a field the site does have is not lost behind the first field it
 * accepts. The fields the site refused are named in the answer, because a
 * caller that is told nothing would report a ticket without criteria where
 * the truth is that they could not be read.
 *
 * A field the site **answered for without carrying** is named as well: a
 * field that is not known to be there is not a ticket without criteria. The
 * number of fields that are asked for is bounded, and a field beyond the
 * bound is named too — it was not read, and the criteria may live in it.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @param criteriaFields the fields the acceptance criteria may live in
 * @returns the issue and the refused fields, or the reason there is no answer
 */
export async function readJiraIssue(
  issueKey: string,
  criteriaFields: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): Promise<ApiResult<JiraIssueRead>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  // Only so many fields are asked for: a field beyond the bound is not read,
  // and it is named, because the criteria may live in it and this client
  // did not look.
  const asked = criteriaFields.slice(0, MAX_CRITERIA_FIELDS);
  const notAsked = criteriaFields.slice(MAX_CRITERIA_FIELDS);

  // A field is asked for once: a query that names the same field twice is
  // not a shape the API documents, and a site that answers 400 for it would
  // turn a readable ticket into an unreadable one.
  const wanted = [...new Set([...ISSUE_FIELDS, ...asked])];
  const first = await readIssue(key, wanted);
  if (first.ok) {
    const bodyFields = readRecord(readRecord(first.value)?.['fields']);
    const criteriaValues = new Map<string, unknown>();
    const unreadable = new Set<string>(notAsked);
    for (const candidate of asked) {
      // Only a field of its own is a field: the name of a field that the
      // prototype of the body carries is not a field of the ticket.
      if (bodyFields !== null && Object.hasOwn(bodyFields, candidate)) {
        criteriaValues.set(candidate, bodyFields[candidate]);
        continue;
      }
      // The site answered 200 and the answer does not carry the field that
      // was asked for. Whether the field is there is not known, and a field
      // that is not known to be there is not a ticket without criteria.
      unreadable.add(candidate);
    }
    const read = readIssueFields(first.value, asked, criteriaValues, criteriaFields);
    for (const name of read.unreadableCriteriaFields) unreadable.add(name);
    const criteria = orderedFields(unreadable, criteriaFields);
    return {
      ok: true,
      value: {
        issue: read.issue,
        refusedCriteriaFields: [],
        unreadableCriteriaFields: criteria,
        unreadableFields: withoutNames(read.unreadableFields, criteria),
        siteHost: siteHostOf(first.value),
      },
      status: first.status,
    };
  }
  if (first.failure.code !== 'refused' || asked.length === 0) {
    return { ok: false, failure: first.failure };
  }

  // The site refused the request. The issue is read without the criteria,
  // and each criteria field is asked for on its own — all of them at once,
  // because none of them depends on another: a field the site does not have
  // must not take the other fields with it, and one round trip is one round
  // trip.
  const [base, ...probes] = await Promise.all([
    readIssue(key, ISSUE_FIELDS),
    ...asked.map((candidate) => readIssue(key, [candidate])),
  ]);
  if (!base.ok) return { ok: false, failure: base.failure };

  const refusedCriteriaFields: string[] = [];
  const unreadable = new Set<string>(notAsked);
  const criteriaValues = new Map<string, unknown>();
  // The fields the site volunteered to a probe: the probe asked for one
  // field, and the answer may carry more. They are named, like the fields
  // the site volunteers to the batch — one read of one issue answers in one
  // way, whatever the shape of the answer was.
  const volunteered = new Set<string>();
  for (const [index, candidate] of asked.entries()) {
    const probe = probes[index];
    if (probe === undefined) {
      // The probe never arrived: whether the field is there is not known.
      unreadable.add(candidate);
      continue;
    }
    if (!probe.ok) {
      if (probe.failure.code === 'refused') {
        // The site refused to answer for this field: the site does not have
        // it.
        refusedCriteriaFields.push(candidate);
      } else {
        // The probe could not be read — the site answered with an error, or
        // the call never arrived. One field that could not be read does not
        // take the other fields with it: the field is named, and the read of
        // the ticket goes on.
        unreadable.add(candidate);
      }
      continue;
    }
    const probeFields = readRecord(readRecord(probe.value)?.['fields']);
    if (probeFields === null) {
      // The site answered, but the answer carries no fields at all: whether
      // the field is there is not known, and the field is named.
      unreadable.add(candidate);
      continue;
    }
    for (const name of Object.keys(probeFields)) {
      // The field the probe asked for is the one that is read; the fields of
      // the ticket are read from the issue itself; a field the caller named
      // is named already.
      if (name === candidate) continue;
      if (TICKET_FIELD_NAMES.has(name)) continue;
      if (criteriaFields.includes(name)) continue;
      volunteered.add(name);
    }
    if (!Object.hasOwn(probeFields, candidate)) {
      // The site answered for the field and did not carry it: the field is
      // not known to be there, and it is named.
      unreadable.add(candidate);
      continue;
    }
    criteriaValues.set(candidate, probeFields[candidate]);
  }

  const read = readIssueFields(base.value, asked, criteriaValues, criteriaFields, [
    ...volunteered,
  ]);
  for (const name of read.unreadableCriteriaFields) unreadable.add(name);
  const criteria = orderedFields(unreadable, criteriaFields);
  return {
    ok: true,
    value: {
      issue: read.issue,
      refusedCriteriaFields,
      unreadableCriteriaFields: criteria,
      unreadableFields: withoutNames(read.unreadableFields, [
        ...refusedCriteriaFields,
        ...criteria,
      ]),
      siteHost: siteHostOf(base.value),
    },
    status: base.status,
  };
}

/**
 * The names of one list, without the names another list already carries.
 *
 * A name is in one list: one field that went wrong is one thing that went
 * wrong. A field of the ticket that the caller also named as a field of the
 * criteria is named among the criteria — the check asks about the criteria
 * first — and it is not named again among the fields of the ticket.
 *
 * @param names the names of the first list
 * @param excluded the names the other list already carries
 * @returns the names of the first list, without the names of the other
 */
function withoutNames(names: readonly string[], excluded: readonly string[]): string[] {
  const taken = new Set(excluded);
  return names.filter((name) => !taken.has(name));
}

/**
 * The names that are to be reported, in the order the caller gave them.
 *
 * @param names the names that are to be reported
 * @param fields the fields the caller named, in the order it named them
 * @returns the names, in the order of the caller
 */
function orderedFields(names: ReadonlySet<string>, fields: readonly string[]): string[] {
  return fields.filter((name) => names.has(name));
}

/**
 * The host of the site the issue lives on.
 *
 * The platform answers an issue with the address of the issue itself, and
 * that address names the site the ticket is on.
 *
 * @param body the body of the answer
 * @returns the host, or `null` when the body does not name one
 */
function siteHostOf(body: unknown): string | null {
  const record = readRecord(body);
  const self = readString(record?.['self']);
  if (self === null) return null;

  const address = readAddress(self);
  return address === null ? null : address.hostname;
}

/**
 * Reads the issue with the fields that were asked for.
 *
 * @param key the key of the issue
 * @param fields the fields to ask for
 * @returns the body of the answer, or the reason there is none
 */
async function readIssue(
  key: string,
  fields: readonly string[],
): Promise<ApiResult<unknown>> {
  const query = new URLSearchParams({ fields: fields.join(',') });
  return readJson(
    () => api.asUser().requestJira(route`/rest/api/3/issue/${key}?${query}`),
    isRecord,
  );
}

/** The fields of an issue, and the fields that could not be read. */
interface IssueFieldsRead {
  /** The issue, as the platform spells it. */
  issue: JiraIssuePayload;
  /** The criteria fields that were there but could not be read. */
  unreadableCriteriaFields: string[];
  /** The fields of the ticket that could not be read. */
  unreadableFields: string[];
}

/**
 * Reads the fields of an issue.
 *
 * The fields of a ticket are read into the shapes they are declared with:
 * the title, the description and the labels here, and the fields of the
 * criteria in the shape the slice in `src/core/contextSlice.ts` reads. A
 * field of the site that nobody asked for is **not** carried: the caller
 * names it, and a caller that needs a field names it.
 *
 * An answer that carries no fields at all names every field of the ticket and
 * goes on: one shape of answer has one answer, whichever read it came from.
 *
 * @param body the body of the answer
 * @param asked the criteria fields that were asked for
 * @param criteriaValues the values of the criteria fields, wherever they were read
 * @param named every field the caller named, asked for or not
 * @param volunteered the fields the site volunteered to a probe
 * @returns the issue and the criteria fields that could not be read
 */
function readIssueFields(
  body: unknown,
  asked: readonly string[],
  criteriaValues: ReadonlyMap<string, unknown>,
  named: readonly string[],
  volunteered: readonly string[] = [],
): IssueFieldsRead {
  const record = readRecord(body);
  const issueFields = readRecord(record?.['fields']);

  // The fields are carried in an object of **no** prototype: a name that
  // every object carries — `toString`, `constructor` — is a name of the
  // prototype and not a field of the ticket, and a caller that reads one
  // must not be handed the function of the prototype.
  const fields = Object.create(null) as JiraIssueFields;

  // The fields of the ticket itself are read into the shape they are
  // declared with, and a field this client cannot read that way is named —
  // see `unreadableFields`.
  const unreadableFields: string[] = [];

  if (issueFields === null) {
    // The site answered, and the answer carries no fields at all: none of
    // the fields of the ticket is known to be there, and each of them is
    // named. One shape of answer has one answer: the probe path names the
    // field it asked for and goes on, and so does the batch path.
    for (const name of ISSUE_FIELDS) nameUnread(unreadableFields, name);
  } else {
    const summary = readString(issueFields['summary']);
    if (summary !== null && summary.trim().length > 0) {
      fields.summary = summary;
    } else {
      // A title is not empty: a site that answered without a title, with a
      // title that is not a text, or with an empty one, has not told this
      // client what the ticket is about.
      nameUnread(unreadableFields, 'summary');
    }

    if (!Object.hasOwn(issueFields, 'description')) {
      // The site did not carry the description: whether the ticket has one is
      // not known.
      nameUnread(unreadableFields, 'description');
    } else if (issueFields['description'] === null) {
      // The site carried an empty description: the ticket has no description,
      // and that is known.
      fields.description = null;
    } else {
      const description = readTextField(issueFields['description']);
      if (description === null) {
        // The site carried a description in a shape this client cannot read.
        nameUnread(unreadableFields, 'description');
      } else {
        fields.description = description;
      }
    }

    if (!Object.hasOwn(issueFields, 'labels')) {
      // The site did not carry the labels: whether the ticket has any is not
      // known.
      nameUnread(unreadableFields, 'labels');
    } else {
      const labels = readLabels(issueFields['labels']);
      if (labels === null) {
        // The site carried the labels in a shape this client cannot read: a
        // list of anything else is not a list of labels, and `null` is not a
        // list of labels either.
        nameUnread(unreadableFields, 'labels');
      } else {
        fields['labels'] = labels;
      }
    }
  }

  // The fields the site volunteered to a probe are named: the probe asked
  // for one field, and the fields that came with it are named like the
  // fields the site volunteers to the batch. A field is named once, however
  // many times it came by.
  for (const name of volunteered) nameUnread(unreadableFields, name);

  const unreadableCriteriaFields: string[] = [];
  for (const candidate of asked) {
    const value = criteriaValues.get(candidate);
    if (value === undefined || value === null) continue;

    if (TICKET_FIELD_NAMES.has(candidate)) {
      // A field of the ticket that the caller also named as a field of the
      // criteria: the ticket's own field is the one that is read, and the
      // criteria of that field are not read as criteria.
      unreadableCriteriaFields.push(candidate);
      continue;
    }

    const criteria = readCriteriaValue(value);
    if (criteria === null) {
      // The field is there and this client cannot read it: the criteria are
      // not known, and the field is named.
      unreadableCriteriaFields.push(candidate);
      continue;
    }
    fields[candidate] = criteria;
  }

  for (const name of Object.keys(issueFields ?? {})) {
    // The fields that were read are not read again: a field that is not a
    // text — a summary that is `null`, say — must not be carried against
    // the type it is declared with.
    if (TICKET_FIELD_NAMES.has(name)) continue;
    // Every field the caller named is left out, and not only the ones that
    // were asked for: a field beyond the bound of the read is named as one
    // this client could not read, and the answer may not carry it as well.
    if (named.includes(name)) continue;
    if (Object.hasOwn(fields, name)) continue;
    // A field of the site that this client did not ask for is **not**
    // carried: it would travel in the answer in a shape nobody read, and the
    // shape of the acceptance criteria is read by name — a field nobody
    // looked for may not become the criteria of the ticket. It is named
    // instead, like every other field this client could not read.
    nameUnread(unreadableFields, name);
  }

  const payload: JiraIssuePayload = { fields };
  const issueKey = readString(record?.['key']);
  if (issueKey !== null) payload.key = issueKey;
  const numericId = readString(record?.['id']);
  if (numericId !== null) payload.id = numericId;

  return { issue: payload, unreadableCriteriaFields, unreadableFields };
}

/**
 * Names a field that could not be read.
 *
 * A field is named once, however many times it came by: a field the site
 * volunteered to the batch and to a probe is one field that was not read, and
 * a list that names it twice says that two things went wrong.
 *
 * @param names the names that were given so far
 * @param name the field to name
 */
function nameUnread(names: string[], name: string): void {
  if (names.includes(name)) return;
  names.push(name);
}

/**
 * Reads the labels of a ticket.
 *
 * The labels are a list of texts, and a list of anything else is not a list
 * of labels: a list this client cannot read is not an empty list, and the
 * labels are then not known.
 *
 * @param value the value of the field
 * @returns the labels, or `null` when they cannot be read
 */
function readLabels(value: unknown): string[] | null {
  const list = readArray(value);
  if (list === null) return null;

  const labels: string[] = [];
  for (const entry of list) {
    if (typeof entry !== 'string') return null;
    labels.push(entry);
  }
  return labels;
}

/**
 * Reads the value of a field the acceptance criteria may live in.
 *
 * A list of criteria is carried as a list: the slice in the core reads a
 * list of criteria, and a document is flattened into text. A field that is
 * empty is empty — it is not a field this client cannot read — and a field
 * that is neither a text, a document nor a list of texts is one this client
 * cannot read.
 *
 * @param value the value of the field
 * @returns the value as the core reads it, or `null` when it cannot be read
 */
function readCriteriaValue(value: unknown): string | string[] | null {
  const list = readArray(value);
  if (list !== null) {
    const texts: string[] = [];
    for (const entry of list) {
      if (typeof entry !== 'string') return null;
      texts.push(entry);
    }
    return texts;
  }

  return readTextField(value);
}

/**
 * Reads the comments of one issue.
 *
 * The comments are read in pages. The platform answers with a page of
 * entries under `comments`; a body that is a plain list of comments is read
 * as well, because the shape of the answer is not something this client may
 * assume. A plain list holds no address of a page after it, so a list of as
 * many comments as one page may hold is a list the platform may have cut
 * short — and the read says so.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @returns the comments, and whether every page of them was read
 */
export async function readJiraComments(
  issueKey: string,
): Promise<ApiResult<{ comments: JiraCommentPayload[]; complete: boolean }>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const comments: JiraCommentPayload[] = [];
  let complete = true;
  let seen = 0;
  let status = 200;
  let query = commentQuery(0);

  for (let round = 0; round < MAX_COMMENT_PAGES; round += 1) {
    const body = await readJson(
      () => api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment?${query}`),
      isCommentPage,
    );
    if (!body.ok) return body;
    status = body.status;

    const envelope = readRecord(body.value);
    const values = readCommentValues(body.value);
    if (envelope === null && values.length >= COMMENT_PAGE_SIZE) {
      // A plain list of as many comments as one page may hold is a list the
      // platform may have cut short: a list that says where it goes on is
      // read, and this one does not.
      complete = false;
    }
    seen += values.length;
    for (const value of values) {
      const comment = readComment(value);
      if (comment === null) {
        // A comment that cannot be read is a comment that is not known to be
        // there: the list is a part of one.
        complete = false;
        continue;
      }
      comments.push(comment);
    }

    const next = nextPageOf(envelope, seen, values.length);
    if (next === null) {
      return { ok: true, value: { comments, complete }, status: body.status };
    }
    query = next;
  }

  return { ok: true, value: { comments, complete: false }, status };
}

/**
 * Assigns one issue to one person.
 *
 * The write runs **as the person who is looking** (`api.asUser()`): the
 * assignment is something a developer asks for in Jira, and it is made with
 * their own permissions and not with the ones of the app. A trigger has no
 * person to run as, so a write like this belongs to a panel and to nothing
 * else.
 *
 * The body of the answer is not read — for a write, the **status** is the
 * fact, and a body that cannot be parsed does not unwrite what the platform
 * already did.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @param accountId the Atlassian account id of the person to assign it to
 * @returns whether the issue was assigned, and the reason it was not
 */
export async function assignJiraIssue(
  issueKey: string,
  accountId: string,
): Promise<ApiResult<null>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };
  if (!isAccountId(accountId)) {
    return { ok: false, failure: { code: 'unreadable', status: null } };
  }

  return writeJira(() =>
    api.asUser().requestJira(route`/rest/api/3/issue/${key}/assignee`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId }),
    }),
  );
}

/**
 * How many issues one search for a module asks for.
 *
 * The bound is the one the other read of Jira holds, and a list that holds
 * more than the bound is a part of one.
 */
const MODULE_SEARCH_MAX_RESULTS = 25;

/**
 * One issue that mentions a module, and the person it is assigned to.
 */
export interface JiraModuleMention {
  /** The Atlassian account id of the assignee — how Jira names the person. */
  accountId: string;
  /** The name the person is shown under, when the platform shows one. */
  displayName: string | null;
  /** When the issue was last changed, as an ISO 8601 instant, when it was carried. */
  updated: string;
}

/**
 * Reads the issues that mention a module.
 *
 * The search is a **phrase search over the text of the issues**: the issues
 * whose text carries the module the bug names. The people those issues are
 * assigned to are the candidates the panel ranks.
 *
 * The read runs **as the person who is looking** (`api.asUser()`): it is a
 * read of the panel a developer is looking at, and it is made with their own
 * permissions.
 *
 * **The bug that is being looked at is left out of the search.** The panel
 * ranks the people whose issues name the module, and the bug itself is one
 * of those issues: it names the module, and it is assigned to the person who
 * reported it. Counting it would make the reporter the likely owner of
 * their own bug.
 *
 * A failure is never an empty list: a search that could not be read is a
 * failure, and an empty list is a list of issues nobody carries.
 *
 * @param prefix the module to search for, such as `src/core`
 * @param excludeKey the key of the issue to leave out, such as `PROJ-114`
 * @returns the issues that mention it, or the reason there is no answer
 */
export async function readIssuesMentioningModule(
  prefix: string,
  excludeKey?: string,
): Promise<ApiResult<JiraModuleMention[]>> {
  const phrase = jqlPhrase(prefix);
  if (phrase === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  // The key of the bug is left out of the search, so that the bug itself
  // does not make its own reporter the likely owner of it. A key that cannot
  // be written is refused the same way a phrase that cannot be written is:
  // the search that leaves the bug in would rank the wrong owner, and
  // saying so is better than ranking the wrong owner quietly.
  let exclusion = '';
  if (excludeKey !== undefined) {
    const key = jqlPhrase(excludeKey);
    if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };
    exclusion = ` AND key != "${key}"`;
  }

  const query = new URLSearchParams({
    // The phrase goes into the query as a quoted text, and the quotes of the
    // phrase are escaped: the query reads `text ~ "\"src/core\""`.
    jql: `text ~ "\\"${phrase}\\""${exclusion} ORDER BY updated DESC`,
    fields: 'assignee,summary,updated',
    maxResults: String(MODULE_SEARCH_MAX_RESULTS),
  });

  const body = await readJson(
    () => api.asUser().requestJira(route`/rest/api/3/search/jql?${query}`),
    isRecord,
  );
  if (!body.ok) return body;

  const issues = readArray(readRecord(body.value)?.['issues']);
  if (issues === null) {
    // The site answered and the answer carries no list of issues: whether
    // there are any is not known.
    return { ok: false, failure: { code: 'unreadable', status: body.status } };
  }

  const mentions: JiraModuleMention[] = [];
  for (const issue of issues) {
    const mention = readModuleMention(issue);
    // An issue that cannot be read is an issue that is not known to be
    // there: it is left out of the list.
    if (mention === null) continue;
    mentions.push(mention);
  }

  return { ok: true, value: mentions, status: body.status };
}

/**
 * The phrase of a JQL string literal.
 *
 * A phrase that cannot be written at all is refused: there is no query to
 * send, and there is no list to return.
 *
 * @param prefix the module to search for
 * @returns the phrase, or `null` when it cannot be written
 */
function jqlPhrase(prefix: string): string | null {
  if (prefix.length === 0 || prefix.length > 128) return null;

  for (const character of prefix) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }

  return jqlText(prefix);
}

/**
 * The text of a JQL string literal.
 *
 * The quote and the backslash are escaped, because a text goes into a query
 * as a quoted text and a text that carries either of them would end it. The
 * rule is one rule in this app: every text that goes into a JQL as a
 * literal is escaped here.
 *
 * @param value the text to write
 * @returns the text as the literal carries it
 */
export function jqlText(value: string): string {
  let text = '';
  for (const character of value) {
    if (character === '"' || character === '\\') {
      text += `\\${character}`;
      continue;
    }
    text += character;
  }
  return text;
}

/**
 * Reads one issue of a search into the mention it carries.
 *
 * An issue with no assignee carries no mention: nobody owns it, and an issue
 * that is not assigned to anybody is not a candidate for anything.
 *
 * @param issue the issue of the answer
 * @returns the mention, or `null` when the issue carries none
 */
function readModuleMention(issue: unknown): JiraModuleMention | null {
  const fields = readRecord(readRecord(issue)?.['fields']);
  const assignee = readRecord(fields?.['assignee']);
  if (assignee === null) return null;

  const accountId = readString(assignee['accountId']);
  if (accountId === null || accountId.length === 0) return null;

  return {
    accountId,
    displayName: readString(assignee['displayName']),
    updated: readString(fields?.['updated']) ?? '',
  };
}

/**
 * Makes a write and reads nothing but its status.
 *
 * @param call the write to make
 * @returns whether the write happened, and the reason it did not
 */
async function writeJira(call: () => Promise<APIResponse>): Promise<ApiResult<null>> {
  let response: APIResponse;
  try {
    response = await call();
  } catch {
    // The call never arrived. The platform said nothing, so there is no
    // status to report.
    return { ok: false, failure: { code: 'unreachable', status: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: failureOfStatus(response.status) };
  }

  return { ok: true, value: null, status: response.status };
}

/**
 * Whether a text is an Atlassian account id.
 *
 * The account id is what Jira names a person by. The platform writes it in
 * its own shape, so the check refuses only what cannot be one: an empty
 * text, a text that is too long to be one, and a text that carries a space
 * or a control character.
 *
 * The characters are looked at one by one rather than with a pattern: a
 * pattern that names the control characters is a pattern the linter of the
 * repository refuses, and the check is about the text, not about the
 * pattern.
 *
 * The account id comes in more than one shape: the platform writes the
 * modern one as `<digits>:<uuid>`, and the older Atlassian Cloud accounts
 * carry a 24-character hexadecimal id. The check does not name a shape, so
 * that an account of either shape is asked about.
 *
 * @param accountId the account id to check
 * @returns whether it is one
 */
export function isAccountId(accountId: string): boolean {
  if (accountId.length === 0 || accountId.length > 128) return false;
  for (const character of accountId) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Reads the links of an issue that point outside Jira.
 *
 * A Confluence page is attached to a ticket as a **remote link**, not as an
 * issue link: an issue link is a relation between two tickets. This is the
 * read that finds the page a ticket is checked against.
 *
 * The endpoint answers with a plain list of links: it names no page and no
 * count, so this client knows nothing of a list the platform may have cut
 * short, and a list of links is read as the whole list it is given. The
 * number of links this client reads is bounded, and a list that holds more
 * than the bound is a part of one — the links that were not read are not
 * known to be there.
 *
 * A link this client cannot read is a link that is not known to be there:
 * the answer says that the list is a part of one, and a caller that got a
 * part of one may not say that the ticket links to no page — the page may
 * be in the link that was not read.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @returns the links and whether all of them were read, or the reason there is no answer
 */
export async function readJiraRemoteLinks(
  issueKey: string,
): Promise<ApiResult<{ links: JiraRemoteLink[]; complete: boolean }>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const body = await readJson(
    () => api.asUser().requestJira(route`/rest/api/3/issue/${key}/remotelink`),
    isList,
  );
  if (!body.ok) return body;

  const entries = readArray(body.value) ?? [];
  const links: JiraRemoteLink[] = [];
  let complete = entries.length <= MAX_REMOTE_LINKS;
  for (const entry of entries.slice(0, MAX_REMOTE_LINKS)) {
    const object = readRecord(readRecord(entry)?.['object']);
    const url = readString(object?.['url']);
    if (url === null) {
      // A link that could not be read is a link that is not known to be
      // there: the list is a part of one.
      complete = false;
      continue;
    }
    const title = readString(object?.['title']);
    links.push({ url, ...(title === null ? {} : { title }) });
  }

  return { ok: true, value: { links, complete }, status: body.status };
}



/**
 * Where the next page of comments begins.
 *
 * The platform says how many comments there are in all, and where the next
 * page begins. A page that says no more comments are left is the last page; a
 * page that holds fewer entries than were asked for is the last page as
 * well — unless the platform said that there is more, in which case the read
 * goes on. Neither is guessed from the size of the page that was asked for.
 *
 * The platform's word comes first: a page that says there is more is never
 * the last page, however few entries it holds and whatever the count says.
 *
 * The count and the page length come next, and they both keep the reading
 * going: a platform that says there are more comments than were read is not
 * finished, and a page that holds as many comments as one page may hold is a
 * page the platform may have cut short.
 *
 * @param envelope the page of the answer
 * @param seen how many entries have been read so far
 * @param count how many entries the page held
 * @returns the query of the next page, or `null` when the reading ends
 */
function nextPageOf(
  envelope: Record<string, unknown> | null,
  seen: number,
  count: number,
): URLSearchParams | null {
  if (envelope === null) return null;

  const isLast = envelope['isLast'];
  if (isLast === true) return null;

  const next = readNextPage(envelope['nextPage']);
  if (next !== null) return next;

  if (isLast === false) {
    // The platform says that there is more and did not say where: the read
    // goes on by the number of entries it has read.
    return commentQuery(seen);
  }

  const total = readNumber(envelope['total']);
  if (total !== null) {
    // The platform says how many comments there are in all: the reading goes
    // on until all of them were read.
    if (seen >= total) return null;
    return commentQuery(seen);
  }

  const maxResults = readNumber(envelope['maxResults']);
  if (maxResults !== null) {
    // The platform says how many comments one page may hold: a page that
    // holds as many is a page the platform may have cut short.
    if (count < maxResults) return null;
    return commentQuery(seen);
  }

  if (count < COMMENT_PAGE_SIZE) return null;
  return commentQuery(seen);
}

/**
 * The query of one page of comments.
 *
 * @param startAt where the page begins
 * @returns the query, ready to be put into a path
 */
function commentQuery(startAt: number): URLSearchParams {
  return new URLSearchParams({ maxResults: String(COMMENT_PAGE_SIZE), startAt: String(startAt) });
}

/**
 * Where the platform says the next page begins.
 *
 * The next page is named either as an object with a `startAt` or a `cursor`,
 * or as the address of the next page, which carries the way of asking for it
 * in its query. The query of the address is carried as it is: the platform
 * named the page, and a name this client does not know is still the name the
 * platform gave.
 *
 * @param value what the platform said
 * @returns the query of the next page, or `null` when nothing was said
 */
function readNextPage(value: unknown): URLSearchParams | null {
  const record = readRecord(value);
  if (record !== null) {
    const startAt = readNumber(record['startAt']);
    if (startAt !== null) return commentQuery(startAt);
    const cursor = readString(record['cursor']);
    if (cursor !== null) {
      return new URLSearchParams({ maxResults: String(COMMENT_PAGE_SIZE), cursor });
    }
    return null;
  }

  const address = readString(value);
  if (address === null) return null;

  return queryOfAddress(address);
}

/**
 * The query of an address.
 *
 * The path of the address is not carried: the address is asked for on this
 * endpoint, and only the way of asking for it is carried over.
 *
 * @param address the address of the next page
 * @returns the query of the address, or `null` when it carries none
 */
function queryOfAddress(address: string): URLSearchParams | null {
  const index = address.indexOf('?');
  if (index === -1) return null;

  const named = new URLSearchParams(address.slice(index + 1));
  const names = [...named.keys()];
  if (names.length === 0) return null;

  const query = new URLSearchParams();
  if (!names.includes('maxResults')) query.set('maxResults', String(COMMENT_PAGE_SIZE));
  for (const [name, value] of named) query.append(name, value);
  return query;
}

/**
 * The comments of one page of the answer.
 *
 * @param body the body of the answer
 * @returns the entries of the page
 */
function readCommentValues(body: unknown): unknown[] {
  const values = readArray(readRecord(body)?.['comments']);
  if (values !== null) return values;
  const alternative = readArray(readRecord(body)?.['values']);
  if (alternative !== null) return alternative;
  return readArray(body) ?? [];
}

/**
 * Reads one comment.
 *
 * A comment whose body this client cannot read is a comment this client
 * cannot read: it is left out and the list says that it is a part of one.
 * A comment without a body is such a comment — what a reader would act on is
 * the text of the comment, and a comment without one says nothing.
 *
 * @param value the entry of the answer
 * @returns the comment, or `null` when the entry cannot be read
 */
function readComment(value: unknown): JiraCommentPayload | null {
  const record = readRecord(value);
  if (record === null) return null;

  const body = readTextField(record['body']);
  if (body === null) return null;

  const comment: JiraCommentPayload = { body };
  const id = readString(record['id']);
  if (id !== null) comment.id = id;
  const created = readString(record['created']);
  if (created !== null) comment.created = created;
  const updated = readString(record['updated']);
  if (updated !== null) comment.updated = updated;

  const author = readRecord(record['author']);
  if (author !== null) {
    const displayName = readString(author['displayName']);
    const accountId = readString(author['accountId']);
    comment.author = {
      ...(displayName === null ? {} : { displayName }),
      ...(accountId === null ? {} : { accountId }),
    };
  }
  const authorAccountId = readString(record['authorAccountId']);
  if (authorAccountId !== null) comment.authorAccountId = authorAccountId;

  return comment;
}

/**
 * Whether a body is a page of comments.
 *
 * @param value the body of the answer
 * @returns whether the body carries a list of comments
 */
function isCommentPage(value: unknown): boolean {
  if (readArray(value) !== null) return true;
  const envelope = readRecord(value);
  if (envelope === null) return false;
  return readArray(envelope['comments']) !== null || readArray(envelope['values']) !== null;
}

/**
 * Whether a body is a list.
 *
 * @param value the body of the answer
 * @returns whether the body carries a list
 */
function isList(value: unknown): boolean {
  return readArray(value) !== null;
}

/**
 * Whether the caller may read the ticket.
 *
 * The read runs **as the person who is asking** (`api.asUser()`): the point
 * of the check is to learn what the caller may see, and the permissions of
 * the app would say nothing about that.
 *
 * Only the title of the ticket is asked for, and the answer is thrown away:
 * the check is about the permission, not about the ticket. A key that is not
 * an issue key is refused here, without a request — a key goes into the path
 * as one segment, and a key that is not one may not go into it.
 *
 * @param issueKey the key of the issue, such as `PROJ-114`
 * @returns `true` when the caller may read the ticket, or the reason it may not
 */
export async function canReadJiraIssue(issueKey: string): Promise<ApiResult<true>> {
  const key = safeIssueKey(issueKey);
  if (key === null) return { ok: false, failure: { code: 'unreadable', status: null } };

  const query = new URLSearchParams({ fields: 'summary' });
  const body = await readJson(
    () => api.asUser().requestJira(route`/rest/api/3/issue/${key}?${query}`),
    isRecord,
  );
  if (!body.ok) return body;

  return { ok: true, value: true, status: body.status };
}

/**
 * Whether a text is an issue key.
 *
 * A project key may hold an underscore, so the key is `PROJ_1-114` as well
 * as `PROJ-114`. Everything the key may not hold is refused: a key goes into
 * the path as one segment, and a character that has a meaning in a path
 * would change the path that is called.
 *
 * @param issueKey the key to check
 * @returns the key, or `null` when it is not one
 */
function safeIssueKey(issueKey: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(issueKey)) return null;
  return issueKey;
}
