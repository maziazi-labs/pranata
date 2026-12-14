/**
 * The compiler of the PR Criteria Brief.
 *
 * The module turns one Jira ticket into the **Bridge envelope** — the piece
 * of text a developer pastes into the description of a pull request, and the
 * only channel between the app that may read Jira and the app that may read
 * pull requests.
 *
 * **What it reads.** The ticket, its comments and its remote links are read
 * in **one** `Promise.all()` — they do not depend on one another. The
 * Confluence page the ticket links to is read in the batch that follows the
 * links, because the links are what name it.
 *
 * **What it keeps.** The acceptance criteria come from the field the ticket
 * keeps them in, from a section of the description that names them, and from
 * the comments that carry a checklist. The architecture rules come from the
 * sections of the Confluence page whose heading says they are about
 * architecture. The out-of-scope items come from the sections that name what
 * is out of scope. Everything else is boilerplate, and boilerplate is
 * dropped: the envelope is the contract, not the ticket.
 *
 * **What it never does.** It calls no model, it spends no credit, it writes
 * nothing to Jira and it keeps nothing: the brief is compiled on demand, and
 * the panel shows what was compiled.
 *
 * **What it says when it cannot tell.** A ticket that could not be read is
 * `unknown` — never an empty brief, and never a brief with nothing in it.
 * A ticket that carries no acceptance criteria is `empty`: there is nothing
 * to audit a diff against, and the panel says so instead of handing over an
 * envelope that promises nothing.
 *
 * The sentences are this module's (`./reasons.ts`) and the envelope format is
 * the core's (`src/core/pranataBrief.ts`).
 */

import { readJiraComments, readJiraIssue, readJiraRemoteLinks } from '../../api/jira';
import { isAccountNotReadable } from '../../api/permissions';
import { readConfluencePage } from '../../api/confluence';
import { readTextField } from '../../api/adf';
import {
  findConfluencePageInRemoteLinks,
  pickAcceptanceCriteriaField,
} from '../../../../../src/core/ticketLinks';
import { ACCEPTANCE_CRITERIA_FIELDS, sliceExternalContext } from '../../../../../src/core/contextSlice';
import type {
  ConfluencePagePayload,
  JiraCommentPayload,
  JiraIssuePayload,
} from '../../../../../src/core/contextSlice';
import { formatPrBrief } from '../../../../../src/core/pranataBrief';
import type { BriefBugRisk, BriefRule } from '../../../../../src/core/pranataBrief';
import type { Degradation } from '../../../../../src/core/types';
import type { BugHistoryEntry } from '../../../../../src/core/riskRank';
import {
  readBugHistory,
  readBugHistoryByPrefix,
  readTopBugHistory,
} from '../../../../../src/data/ownershipRepo';
import { extractBugScope } from '../trace/attribution';
import type { BugScope } from '../trace/attribution';
import {
  PANEL_BADGE_COMPILED,
  PANEL_BADGE_EMPTY,
  PANEL_BADGE_UNKNOWN,
  REASON_BUG_HISTORY_UNREADABLE,
  REASON_COMMENTS_NOT_READABLE,
  REASON_COMMENTS_PARTIAL,
  REASON_COMMENTS_UNREADABLE,
  REASON_CRITERIA_UNREADABLE,
  REASON_LINKS_NOT_READABLE,
  REASON_LINKS_UNREADABLE,
  REASON_PAGE_NOT_READABLE,
  REASON_PAGE_UNREADABLE,
  REASON_PAGE_UNKNOWN,
  REASON_PANEL_BRIEF_EMPTY,
  REASON_PANEL_BRIEF_READY,
  REASON_PANEL_STATE_UNREADABLE,
  REASON_TICKET_NOT_READABLE,
} from './reasons';

/**
 * The headings of a page that carry the architecture rules.
 *
 * The rules of a ticket are written down on the page the ticket links to, and
 * the page is written for people: the rules live under the heading that says
 * what they are. A section whose heading says nothing about architecture is
 * not a rule, and it is not carried into the envelope.
 */
const ARCHITECTURE_KEYWORDS: readonly string[] = [
  'architecture',
  'rule',
  'convention',
  'guideline',
  'principle',
  'standard',
];

/**
 * The headings that name what is **not** part of the work.
 *
 * A ticket that says what is out of scope is a ticket that says what the
 * diff may not touch, and that belongs in the envelope: a diff that changes
 * something out of scope is a diff that broke the contract.
 */
const OUT_OF_SCOPE_HEADINGS: readonly string[] = [
  'out of scope',
  'not in scope',
  'out of this pr',
  'non-goals',
  'non goals',
];

/**
 * The headings that name the acceptance criteria.
 *
 * A team that keeps its criteria in the description instead of in a field of
 * its own writes them under a heading, and the envelope carries them.
 */
const ACCEPTANCE_CRITERIA_HEADINGS: readonly string[] = [
  'acceptance criteria',
  'acceptance criterias',
  'criteria',
  'definition of done',
];

/**
 * How many files of the historical bug risk the envelope carries.
 *
 * The bound is the one the format fixes: the envelope names the files that
 * carried the most bugs, and ten of them are enough to point a reviewer at
 * the hot part of a repository.
 */
const MAX_HISTORY_FILES = 10;

/**
 * How many modules of a ticket are looked for in the history of the bugs.
 *
 * A ticket may name many modules, and every module of them is another read
 * of the database. The bound keeps the read of one brief bounded.
 */
const MAX_HISTORY_MODULES = 3;

/** The state a compiled brief is in. */
export type BriefState = 'compiled' | 'empty' | 'unknown';

/** What the panel shows about the brief of a ticket. */
export interface BriefView {
  /** What the compilation found. */
  state: BriefState;
  /** The badge that names the state in a few words. */
  badge: string;
  /** The sentence that says it in a few words. */
  headline: string;
  /** The ticket the brief is about, such as `PROJ-114`. */
  issueKey: string;
  /** The envelope, or `null` when there is none to copy. */
  brief: string | null;
  /** How many acceptance criteria the envelope carries. */
  criteriaCount: number;
  /** How many architecture rules the envelope carries. */
  rulesCount: number;
  /** How many out-of-scope items the envelope carries. */
  outOfScopeCount: number;
}

/** The answer of the compilation: what the panel shows, and what it could not tell. */
export interface BriefAnswer {
  /** What the panel shows. */
  view: BriefView;
  /** The sentences that name what could not be read. */
  degradations: Degradation[];
}

/**
 * What the reads of one ticket found.
 *
 * The reading and the compiling are kept apart: the compiler is a pure
 * function over these payloads, so the rules of the brief are tested without
 * a platform, and the reads are the only part that talks to one.
 */
export interface BriefInput {
  /** The ticket the brief is about, such as `PROJ-114`. */
  issueKey: string;
  /** The ticket, or `null` when it could not be read. */
  issue: JiraIssuePayload | null;
  /**
   * Whether the ticket could not be read because this account may not read
   * it.
   *
   * The read runs as the person who is looking at the panel, so a refusal is
   * a ticket this account may not read — and the panel says that, rather
   * than that the ticket could not be read at all.
   */
  ticketNotReadable?: boolean;
  /** The field the acceptance criteria live in, when one was found. */
  criteriaField: string | null;
  /** The criteria fields that could not be read. */
  unreadableCriteriaFields: readonly string[];
  /** The fields of the ticket that could not be read. */
  unreadableFields: readonly string[];
  /** The comments of the ticket. */
  comments: readonly JiraCommentPayload[];
  /** Whether the comments could be read at all. */
  commentsReadable: boolean;
  /**
   * Whether the comments could not be read because this account may not read
   * them.
   *
   * The comments are read as the person who is looking at the panel, so a
   * refusal is about that account — and the panel says that, rather than
   * that the comments could not be read at all.
   */
  commentsNotReadable?: boolean;
  /** Whether every comment of the ticket was read. */
  commentsComplete: boolean;
  /** Whether the links of the ticket could be read at all. */
  linksReadable: boolean;
  /**
   * Whether the links could not be read because this account may not read
   * them.
   *
   * The links are read as the person who is looking at the panel, so a
   * refusal is about that account — and the page is not known because of it.
   */
  linksNotReadable?: boolean;
  /** The Confluence page the ticket links to, when it could be read. */
  page: ConfluencePagePayload | null;
  /** Whether the page of the ticket could be named. */
  pageKnown: boolean;
  /**
   * Whether the ticket links to a Confluence page at all.
   *
   * A ticket that links to no page is not a ticket whose page could not be
   * read: there is no page to read. The two are kept apart, because a ticket
   * that links to no page carries no warning — and a warning about a page
   * that was never there is a warning about nothing.
   */
  pageLinked: boolean;
  /** Whether the page could be read. */
  pageReadable: boolean;
  /**
   * Whether the page could not be read because this account may not read it.
   *
   * The page is read as the person who is looking at the panel, so a refusal
   * is about that account — and the panel says that, rather than that the
   * page could not be read at all.
   */
  pageNotReadable?: boolean;
  /** The moment the brief was compiled, as an ISO timestamp. */
  compiledAt: string;
  /**
   * The files that carried bugs before, as the history of the app knows them.
   *
   * The list is empty when the history holds nothing about the files of the
   * ticket: an empty history is an answer, and the envelope carries no
   * section of the historical bug risk.
   */
  bugHistory?: readonly BriefBugRisk[];
  /**
   * Whether the history of the files could be read.
   *
   * A history that could not be read is **not** a history of no bugs: the
   * panel says that it does not know, and the envelope carries no section of
   * the historical bug risk.
   */
  bugHistoryReadable?: boolean;
}

/**
 * Reads a ticket and compiles its brief.
 *
 * @param issueKey the key of the ticket, such as `PROJ-114`
 * @returns what the panel shows, and what it could not tell
 */
export async function readBrief(issueKey: string): Promise<BriefAnswer> {
  // The three reads do not depend on one another, so they are asked at once.
  const [ticket, comments, links] = await Promise.all([
    readJiraIssue(issueKey, ACCEPTANCE_CRITERIA_FIELDS),
    readJiraComments(issueKey),
    readJiraRemoteLinks(issueKey),
  ]);

  if (!ticket.ok) {
    console.warn(`pranata: ${issueKey} could not be read: ${ticket.failure.code}`);
    return compileBrief({
      issueKey,
      issue: null,
      // The read runs as the person who is looking, so a refusal is a ticket
      // this account may not read — and the panel says that. A ticket that
      // is not there and a ticket that may not be read look the same from
      // the outside, and both are told the same way.
      ticketNotReadable: isAccountNotReadable(ticket.failure),
      criteriaField: null,
      unreadableCriteriaFields: [],
      unreadableFields: [],
      comments: [],
      commentsReadable: false,
      commentsComplete: false,
      linksReadable: false,
      page: null,
      pageKnown: false,
      pageLinked: false,
      pageReadable: false,
      compiledAt: new Date().toISOString(),
    });
  }

  // The links are what name the page, so the page is read in the batch that
  // follows them.
  let page: ConfluencePagePayload | null = null;
  let pageKnown = false;
  let pageLinked = false;
  let pageReadable = false;
  let pageNotReadable = false;
  if (links.ok) {
    const answer = findConfluencePageInRemoteLinks(
      links.value.links,
      ticket.value.siteHost,
      links.value.complete,
    );
    pageKnown = answer.known;
    // A link that was read names a page, and the id of it is a fact: the
    // ticket links to a page. A ticket that links to no page has no page to
    // read, and nothing to warn about.
    pageLinked = answer.pageId !== null;
    if (answer.pageId !== null) {
      const read = await readConfluencePage(answer.pageId);
      if (read.ok) {
        page = read.value;
        pageReadable = true;
      } else {
        console.warn(`pranata: the page of ${issueKey} could not be read: ${read.failure.code}`);
        // The page is read as the person who is looking, so a refusal is a
        // page this account may not read — and the panel says that.
        pageNotReadable = isAccountNotReadable(read.failure);
      }
    }
  } else {
    console.warn(`pranata: the links of ${issueKey} could not be read: ${links.failure.code}`);
  }

  // The history of the files is read out of **this app's own** database, and
  // it does not depend on the links: the ticket names the files, and the
  // database knows what they carried.
  const history = await readHistoryOf(issueKey, ticket.value.issue);

  return compileBrief({
    issueKey,
    issue: ticket.value.issue,
    criteriaField: pickAcceptanceCriteriaField(ticket.value.issue, ACCEPTANCE_CRITERIA_FIELDS),
    unreadableCriteriaFields: ticket.value.unreadableCriteriaFields,
    unreadableFields: ticket.value.unreadableFields,
    comments: comments.ok ? comments.value.comments : [],
    commentsReadable: comments.ok,
    // The comments are read as the person who is looking, so a refusal is
    // about that account.
    commentsNotReadable: comments.ok ? false : isAccountNotReadable(comments.failure),
    commentsComplete: comments.ok ? comments.value.complete : false,
    linksReadable: links.ok,
    // The links are read as the person who is looking, so a refusal is about
    // that account.
    linksNotReadable: links.ok ? false : isAccountNotReadable(links.failure),
    page,
    pageKnown,
    pageLinked,
    pageReadable,
    pageNotReadable,
    bugHistory: history.entries,
    bugHistoryReadable: history.readable,
    compiledAt: new Date().toISOString(),
  });
}

/**
 * What the history of the files of a ticket held.
 */
interface HistoryRead {
  /** The files that carried bugs, the worst first. */
  entries: BriefBugRisk[];
  /** Whether the history could be read at all. */
  readable: boolean;
}

/**
 * Reads the history of the files a ticket is about.
 *
 * The ticket names the files, and the history of the files is read from the
 * database of this app. A ticket that names no file but names modules is
 * read by its modules, and a ticket that names neither is read by the hot
 * files of the installation — the risk a reviewer of it should know about.
 *
 * The read never throws: a history that could not be read is a history the
 * brief says nothing about, and the panel says that it does not know.
 *
 * @param issueKey the key of the ticket, such as `PROJ-114`
 * @param issue the ticket
 * @returns what the history held, and whether it could be read
 */
async function readHistoryOf(issueKey: string, issue: JiraIssuePayload): Promise<HistoryRead> {
  const text = [
    typeof issue.fields?.summary === 'string' ? issue.fields.summary : '',
    readTextField(issue.fields?.description) ?? '',
  ].join('\n');
  const scope = extractBugScope(text);

  try {
    const entries = await readEntriesOf(scope);
    return { entries, readable: true };
  } catch (error) {
    console.warn(`pranata: the bug history of ${issueKey} could not be read: ${messageOf(error)}`);
    return { entries: [], readable: false };
  }
}

/**
 * The files that carried bugs, for the scope of a ticket.
 *
 * The files the ticket names are read first: they are the files the ticket
 * is about. The modules are read when the ticket names no file, and the hot
 * files of the installation are read when the ticket names neither.
 *
 * @param scope the files and the modules the ticket names
 * @returns the entries of the history, the worst first
 */
async function readEntriesOf(scope: BugScope): Promise<BriefBugRisk[]> {
  if (scope.paths.length > 0) {
    const found = await readBugHistory(scope.paths.slice(0, MAX_HISTORY_FILES));
    return entriesOf(found);
  }

  if (scope.modulePrefixes.length > 0) {
    // The modules are independent of one another, so they are asked at once.
    const reads = await Promise.all(
      scope.modulePrefixes
        .slice(0, MAX_HISTORY_MODULES)
        .map(async (prefix) => await readBugHistoryByPrefix(prefix, MAX_HISTORY_FILES)),
    );
    return entriesOf(reads.flat());
  }

  const found = await readTopBugHistory(MAX_HISTORY_FILES);
  return entriesOf(found);
}

/**
 * The entries of the history, the worst first.
 *
 * The order is the order of the risk: the most bugs first, and the most
 * recent bug of the two first when the counts are the same.
 *
 * @param found the entries the database held
 * @returns the entries, the worst first
 */
function entriesOf(found: readonly BugHistoryEntry[]): BriefBugRisk[] {
  return found
    .map((entry) => ({
      path: entry.path,
      bugCount: entry.bugCount,
      lastBugAt: entry.lastBugAt,
    }))
    .sort((left, right) => {
      if (left.bugCount !== right.bugCount) return right.bugCount - left.bugCount;
      return (right.lastBugAt ?? '').localeCompare(left.lastBugAt ?? '');
    })
    .slice(0, MAX_HISTORY_FILES);
}

/**
 * The message of what was thrown.
 *
 * @param error what the platform threw
 * @returns the message, or a short line when there is none
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'the failure was not a message';
}

/**
 * Compiles the brief of a ticket out of what was read.
 *
 * @param input what the reads of the ticket found
 * @returns what the panel shows, and what it could not tell
 */
export function compileBrief(input: BriefInput): BriefAnswer {
  if (input.issue === null) {
    // The ticket itself could not be read: nothing else is worth saying, and
    // the brief is not compiled.
    const reason =
      input.ticketNotReadable === true ? REASON_TICKET_NOT_READABLE : REASON_PANEL_STATE_UNREADABLE;
    return {
      view: {
        state: 'unknown',
        badge: PANEL_BADGE_UNKNOWN,
        headline: reason,
        issueKey: input.issueKey,
        brief: null,
        criteriaCount: 0,
        rulesCount: 0,
        outOfScopeCount: 0,
      },
      degradations: [{ status: 'unknown', reason }],
    };
  }

  const degradations = degradationsOf(input);

  const slice = sliceExternalContext(
    {
      jiraIssue: input.issue,
      jiraComments: input.comments,
      confluencePage: input.page,
      confluenceKeywords: ARCHITECTURE_KEYWORDS,
    },
    input.criteriaField === null
      ? { acceptanceCriteriaFields: ACCEPTANCE_CRITERIA_FIELDS }
      : {
          acceptanceCriteriaField: input.criteriaField,
          acceptanceCriteriaFields: ACCEPTANCE_CRITERIA_FIELDS,
        },
  );

  const description = textOf(input.issue.fields?.description);
  const criteria = criteriaOf(slice.acceptanceCriteria, description, input.comments);
  const rules = rulesOf(slice.confluenceSections);
  const outOfScope = outOfScopeOf(description, input.comments);

  if (criteria.length === 0) {
    // There is nothing to audit a diff against: the panel says so instead of
    // handing over an envelope that promises nothing.
    return {
      view: {
        state: 'empty',
        badge: PANEL_BADGE_EMPTY,
        headline: REASON_PANEL_BRIEF_EMPTY,
        issueKey: input.issueKey,
        brief: null,
        criteriaCount: 0,
        rulesCount: 0,
        outOfScopeCount: 0,
      },
      degradations,
    };
  }

  const brief = formatPrBrief({
    issueKey: input.issueKey,
    acceptanceCriteria: criteria,
    rules,
    outOfScope,
    bugHistory: input.bugHistory ?? [],
    compiledAt: input.compiledAt,
  });

  return {
    view: {
      state: 'compiled',
      badge: PANEL_BADGE_COMPILED,
      headline: REASON_PANEL_BRIEF_READY,
      issueKey: input.issueKey,
      brief,
      criteriaCount: criteria.length,
      rulesCount: rules.length,
      outOfScopeCount: outOfScope.length,
    },
    degradations,
  };
}

/**
 * What the compilation could not tell.
 *
 * @param input what the reads of the ticket found
 * @returns the sentences that name what was missing
 */
function degradationsOf(input: BriefInput): Degradation[] {
  const degradations: Degradation[] = [];

  if (input.unreadableCriteriaFields.length > 0 || input.unreadableFields.length > 0) {
    degradations.push({ status: 'unknown', reason: REASON_CRITERIA_UNREADABLE });
  }
  if (!input.commentsReadable) {
    degradations.push({
      status: 'unknown',
      reason: input.commentsNotReadable === true
        ? REASON_COMMENTS_NOT_READABLE
        : REASON_COMMENTS_UNREADABLE,
    });
  } else if (!input.commentsComplete) {
    degradations.push({ status: 'unknown', reason: REASON_COMMENTS_PARTIAL });
  }
  if (!input.linksReadable) {
    degradations.push({
      status: 'unknown',
      reason: input.linksNotReadable === true
        ? REASON_LINKS_NOT_READABLE
        : REASON_LINKS_UNREADABLE,
    });
  }
  if (!input.pageKnown) {
    degradations.push({ status: 'unknown', reason: REASON_PAGE_UNKNOWN });
  } else if (input.pageLinked && !input.pageReadable) {
    // A page that could not be read is a page that **is** there: the ticket
    // links to it, and the words of it are missing. A ticket that links to no
    // page at all has no page to miss, and the panel says nothing about it.
    degradations.push({
      status: 'unknown',
      reason: input.pageNotReadable === true
        ? REASON_PAGE_NOT_READABLE
        : REASON_PAGE_UNREADABLE,
    });
  }
  if (input.bugHistoryReadable === false) {
    // The history of the files could not be read. The brief carries no
    // section of the historical bug risk, and the panel says that it does
    // not know — the brief is not a promise that no file carried a bug.
    degradations.push({ status: 'unknown', reason: REASON_BUG_HISTORY_UNREADABLE });
  }

  return degradations;
}

/**
 * The acceptance criteria of the ticket.
 *
 * Three places hold them: the field the team keeps them in, a section of the
 * description that names them, and the comments that carry a checklist. A
 * criterion that is written twice is one criterion, and it is carried once.
 *
 * @param fromField the criteria the slice read out of the ticket
 * @param description the description of the ticket
 * @param comments the comments of the ticket
 * @returns the criteria, in the order they were written
 */
function criteriaOf(
  fromField: readonly string[],
  description: string,
  comments: readonly JiraCommentPayload[],
): string[] {
  const criteria: string[] = [];

  const add = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    if (criteria.some((criterion) => criterion.toLowerCase() === trimmed.toLowerCase())) return;
    criteria.push(trimmed);
  };

  for (const criterion of fromField) add(criterion);
  for (const item of itemsOfSection(description, ACCEPTANCE_CRITERIA_HEADINGS)) add(item);
  for (const comment of comments) {
    for (const item of checklistOf(textOf(comment.body))) add(item);
  }

  return criteria;
}

/**
 * The architecture rules of the page.
 *
 * @param sections the sections of the page whose heading says they are about
 *   architecture
 * @returns the rules, one per section
 */
function rulesOf(sections: readonly { heading: string; body: string }[]): BriefRule[] {
  const rules: BriefRule[] = [];
  for (const section of sections) {
    const text = section.body.trim();
    if (text === '') continue;
    rules.push({ title: section.heading, text });
  }
  return rules;
}

/**
 * The items that are out of scope.
 *
 * @param description the description of the ticket
 * @param comments the comments of the ticket
 * @returns the out-of-scope items, in the order they were written
 */
function outOfScopeOf(
  description: string,
  comments: readonly JiraCommentPayload[],
): string[] {
  const items: string[] = [];

  const add = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    if (items.some((item) => item.toLowerCase() === trimmed.toLowerCase())) return;
    items.push(trimmed);
  };

  for (const item of itemsOfSection(description, OUT_OF_SCOPE_HEADINGS)) add(item);
  for (const comment of comments) {
    for (const item of itemsOfSection(textOf(comment.body), OUT_OF_SCOPE_HEADINGS)) add(item);
  }

  return items;
}

/**
 * The items of the sections of a text that carry one of the headings.
 *
 * A heading is a line of its own, and the items are the marked lines that
 * follow it. A line that carries no mark ends the section: a heading that
 * follows a section is not one of its items, and a paragraph is not one
 * either.
 *
 * @param text the text to read
 * @param headings the headings of the sections to read
 * @returns the items of those sections
 */
function itemsOfSection(text: string, headings: readonly string[]): string[] {
  const items: string[] = [];
  let inSection = false;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;

    if (namesHeading(trimmed, headings)) {
      inSection = true;
      // A heading may carry its first item on its own line: "Out of scope:
      // do not refactor the renderer."
      const inline = itemAfterColon(trimmed);
      if (inline !== null) items.push(inline);
      continue;
    }

    if (!inSection) continue;

    const item = itemOf(trimmed);
    if (item === null) {
      // The section ended: what follows is something else.
      inSection = false;
      continue;
    }
    items.push(item);
  }

  return items;
}

/**
 * The item a line of a section carries.
 *
 * A line of a section carries its item in one of three marks: the mark of a
 * bullet (`- `), the mark of an ordered item (`1. `) and the mark of a
 * checklist (`[ ] `, or `[x] ` for a task that is done). These are the marks
 * the rich text of Jira carries, and a section that was written in rich text
 * keeps them.
 *
 * @param line the line to read
 * @returns the text of the item, or `null` when the line carries none
 */
function itemOf(line: string): string | null {
  return bulletOf(line) ?? orderedOf(line) ?? checkboxOf(line);
}

/**
 * The checklist items of a text.
 *
 * A comment that carries a checklist carries criteria: a person wrote them
 * down as things that have to be true.
 *
 * @param text the text to read
 * @returns the items of the checklists
 */
function checklistOf(text: string): string[] {
  const items: string[] = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const item = checkboxOf(trimmed);
    if (item === null) continue;
    items.push(item);
  }

  return items;
}

/**
 * Whether a line names one of the headings.
 *
 * A heading may be written with the marks of a heading in front of it, and
 * it may carry its first item on its own line: "Out of scope: do not
 * refactor the renderer."
 *
 * @param line the line to read
 * @param headings the headings to look for
 * @returns whether the line names one of them
 */
function namesHeading(line: string, headings: readonly string[]): boolean {
  const text = line.replace(/^#+\s*/, '').trim();
  const colon = text.indexOf(':');
  const head = (colon === -1 ? text : text.slice(0, colon)).trim().toLowerCase();
  return headings.includes(head);
}

/**
 * The item a heading carries on its own line.
 *
 * @param line the line to read
 * @returns the item, or `null` when the line carries none
 */
function itemAfterColon(line: string): string | null {
  const colon = line.indexOf(':');
  if (colon === -1) return null;
  const item = line.slice(colon + 1).trim();
  return item === '' ? null : item;
}

/**
 * The text of a bullet.
 *
 * @param line the line to read
 * @returns the text of the bullet, or `null` when the line carries none
 */
function bulletOf(line: string): string | null {
  const match = /^[-*+]\s+(.*)$/.exec(line);
  if (match === null) return null;
  const text = (match[1] ?? '').trim();
  return text === '' ? null : text;
}

/**
 * The text of an ordered item.
 *
 * @param line the line to read
 * @returns the text of the item, or `null` when the line carries none
 */
function orderedOf(line: string): string | null {
  const match = /^\d+\.\s+(.*)$/.exec(line);
  if (match === null) return null;
  const text = (match[1] ?? '').trim();
  return text === '' ? null : text;
}

/**
 * The text of a checkbox.
 *
 * @param line the line to read
 * @returns the text of the checkbox, or `null` when the line carries none
 */
function checkboxOf(line: string): string | null {
  const match = /^[-*+]?\s*\[(?:[ xX]|\u2610)\]\s*(.*)$/.exec(line);
  if (match === null) return null;
  const text = (match[1] ?? '').trim();
  return text === '' ? null : text;
}

/**
 * The text of a field, when it carries some.
 *
 * @param value the value of the field
 * @returns the text, or an empty text when the field carries none
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
