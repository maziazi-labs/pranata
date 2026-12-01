/**
 * Slices the external context of a pull request out of plain Jira and
 * Confluence payloads.
 *
 * The module reads data that was handed to it. It makes no call, and it
 * imports nothing from the platform: the caller fetches, the core slices.
 * That keeps the slicing testable without a tunnel, a quota, or a fixture
 * that expires.
 *
 * Every input is optional and every output is empty rather than absent: a
 * Jira issue without acceptance criteria, a page without a body and a caller
 * that has no context at all all produce empty slices. A missing check is
 * never a passing check, and the caller is told "empty", not "passed".
 */

import { canonicalJson } from './diffHash';

/**
 * The fields of a Jira issue that the slice reads.
 *
 * The index signature is what lets a Jira custom field be read by name: a
 * team keeps its acceptance criteria in a field of its own, and the caller
 * says which one through
 * {@link SliceExternalContextOptions.acceptanceCriteriaField}.
 *
 * The shapes here are the shapes the boundary writes: a field the boundary
 * could not read is **not** in the bag, and it is named in the answer that
 * carries the issue.
 */
export interface JiraIssueFields {
  summary?: string;
  description?: string | null;
  labels?: string[];
  acceptanceCriteria?: string[] | string | null;
  [customField: string]: unknown;
}

/** A Jira issue, as the issue endpoint returns it. */
export interface JiraIssuePayload {
  key?: string;
  id?: string;
  fields?: JiraIssueFields | null;
}

/** The author of a Jira comment, in the shape the comment endpoint uses. */
export interface JiraCommentAuthor {
  displayName?: string;
  accountId?: string;
}

/** A Jira comment, as the comment endpoint returns it. */
export interface JiraCommentPayload {
  id?: string;
  created?: string;
  updated?: string;
  body?: string | null;
  author?: JiraCommentAuthor | null;
  authorAccountId?: string;
}

/** The body of a Confluence page, in the shape the page endpoint uses. */
export interface ConfluencePageBody {
  storage?: { value?: string } | null;
}

/** A Confluence page, as the page endpoint returns it. */
export interface ConfluencePagePayload {
  id?: string;
  title?: string;
  body?: ConfluencePageBody | null;
}

/** Everything the slice is allowed to read. */
export interface ExternalContextInput {
  /** The Jira issue the pull request belongs to. */
  jiraIssue?: JiraIssuePayload | null;
  /** The comments on that issue. */
  jiraComments?: readonly JiraCommentPayload[] | null;
  /** The Confluence page the pull request is checked against. */
  confluencePage?: ConfluencePagePayload | null;
  /** When the pull request was created, as an ISO timestamp. */
  prCreatedAt?: string | null;
  /** The words a Confluence heading is matched against. */
  confluenceKeywords?: readonly string[] | null;
}

/** One comment that was added after the pull request was created. */
export interface SlicedComment {
  author: string;
  createdAt: string;
  body: string;
}

/** One Confluence section whose heading matched a keyword. */
export interface SlicedSection {
  heading: string;
  body: string;
}

/** The context that was sliced out of the external payloads. */
export interface SlicedContext {
  /** The acceptance criteria of the issue. */
  acceptanceCriteria: string[];
  /** The comments added after the pull request was created. */
  comments: SlicedComment[];
  /** The Confluence sections whose headings matched a keyword. */
  confluenceSections: SlicedSection[];
}

/** Settings for a single slicing pass. */
export interface SliceExternalContextOptions {
  /**
   * The field of the Jira issue that holds the acceptance criteria.
   *
   * A team that keeps them in a field of its own names that field. When the
   * caller names none, the criteria are read from the first of
   * {@link ACCEPTANCE_CRITERIA_FIELDS} that carries them.
   *
   * A named field that carries no criteria does not hide the field that
   * does: the list of fields is read then, the same way the picker reads it.
   *
   * A field of the ticket itself is never the field of the criteria: the
   * title, the description and the labels are the ticket's own fields, and a
   * ticket that keeps its criteria in its title keeps its title there.
   */
  acceptanceCriteriaField?: string;
  /**
   * The fields the acceptance criteria may live in.
   *
   * A caller that knows where its team keeps the criteria names the fields
   * to look at, and the slice reads the first of them that carries them. The
   * fields are the ones the boundary was asked for, so that a slice does
   * not read a field the boundary never carried.
   *
   * The list is the way back when the named field carries nothing: the two
   * layers then agree on the same payload, and the picker and the slice name
   * the same field.
   */
  acceptanceCriteriaFields?: readonly string[];
}

/**
 * The fields of a ticket itself: the title, the description and the labels.
 *
 * A field of this list is the ticket's own field and never the field of the
 * acceptance criteria. The boundary reads them into the shape they are
 * declared with, and the criteria of such a field are not read as criteria.
 */
export const TICKET_FIELDS = ['summary', 'description', 'labels'] as const;

/**
 * Whether the name is the name of a field of the ticket.
 *
 * @param name the name to check
 * @returns whether the name is a field of the ticket
 */
export function isTicketField(name: string): boolean {
  return (TICKET_FIELDS as readonly string[]).includes(name);
}

/**
 * Whether the value carries at least one criterion — the rule both layers use.
 *
 * The bullet is stripped before the question is asked: a field that holds a
 * bullet and nothing else holds no criterion. The boundary and the slice
 * ask the same question of the same value, so that a field one of them
 * calls empty the other one calls empty as well.
 *
 * @param value the value of the field
 * @returns whether the value carries the acceptance criteria
 */
export function carriesAcceptanceCriteria(value: unknown): boolean {
  return criteriaLines(value).some((line) => line !== '');
}

/**
 * The fields the acceptance criteria may live in.
 *
 * The first is Jira Cloud's own field; the second is the name this app's
 * fixtures use. The boundary asks for these fields, and the slice reads
 * them, so that a read of an issue and a slice of it agree on where the
 * criteria are: a slice that read a field the boundary never carried would
 * answer that the ticket has no criteria.
 *
 * A team that keeps the criteria in a field of its own names that field
 * through {@link SliceExternalContextOptions.acceptanceCriteriaField}.
 */
export const ACCEPTANCE_CRITERIA_FIELDS = ['customfield_10111', 'acceptanceCriteria'] as const;

/**
 * Slices the external context of a pull request.
 *
 * @param input the payloads to slice, all of them optional
 * @param options the settings for this pass
 * @returns the acceptance criteria, the later comments and the matching sections
 */
export function sliceExternalContext(
  input: ExternalContextInput | null | undefined,
  options?: SliceExternalContextOptions,
): SlicedContext {
  if (input === null || input === undefined) {
    return { acceptanceCriteria: [], comments: [], confluenceSections: [] };
  }

  return {
    acceptanceCriteria: sliceAcceptanceCriteria(input.jiraIssue, options),
    comments: sliceComments(input.jiraComments, input.prCreatedAt),
    confluenceSections: sliceConfluenceSections(input.confluencePage, input.confluenceKeywords),
  };
}

/**
 * The canonical text of a slice, for hashing.
 *
 * The text is canonical JSON, so the digest follows the content of the slice
 * and not the order in which its parts were read.
 */
export function slicedContextText(slice: SlicedContext): string {
  return canonicalJson(slice);
}

/**
 * The acceptance criteria of an issue.
 *
 * The criteria are read from one field, which may hold a list of strings or
 * one string with one criterion per line. A list that is empty, a field that
 * is absent and an issue that is absent all yield an empty list.
 *
 * The caller names the field when the team keeps the criteria in one of its
 * own. A field that is named and that carries no criterion does not hide the
 * field that does: the list of fields is the way back, and it is read the
 * same way the picker reads it. A slice that read one field only, and that
 * field is not the one the boundary carried, would answer that the ticket has
 * no criteria.
 */
function sliceAcceptanceCriteria(
  issue: JiraIssuePayload | null | undefined,
  options?: SliceExternalContextOptions,
): string[] {
  const fields = issue?.fields;
  if (fields === null || fields === undefined) return [];

  const named = options?.acceptanceCriteriaField;
  const candidates = options?.acceptanceCriteriaFields;

  // A field of the ticket is never the field of the criteria: the title is
  // the title, and the labels are the labels. A named field that carries no
  // criteria does not hide the field of the list that does — and the list
  // refuses a field of the ticket as well.
  const namedValue = named !== undefined && !isTicketField(named) ? fields[named] : undefined;
  const value =
    namedValue !== undefined && carriesAcceptanceCriteria(namedValue)
      ? namedValue
      : firstCriteriaField(fields, candidates);
  if (value === null || value === undefined) return [];

  const criteria: string[] = [];
  for (const line of criteriaLines(value)) {
    const text = line.trim();
    if (text === '') continue;
    if (!criteria.includes(text)) criteria.push(text);
  }

  return criteria;
}

/**
 * The value of the first known field that carries criteria.
 *
 * A field that is there but empty does not carry criteria: the criteria of
 * the ticket are the ones of the field that has them. The list of fields is
 * the one the caller named, when it named one, and the list this module
 * reads otherwise.
 */
function firstCriteriaField(
  fields: JiraIssueFields,
  candidates: readonly string[] = ACCEPTANCE_CRITERIA_FIELDS,
): unknown {
  for (const candidate of candidates) {
    // A field of the ticket is never the field of the criteria.
    if (isTicketField(candidate)) continue;
    if (!Object.hasOwn(fields, candidate)) continue;
    const value = fields[candidate];
    if (carriesAcceptanceCriteria(value)) return value;
  }
  return undefined;
}

/**
 * The lines of an acceptance criteria value.
 *
 * A list is read entry by entry; a string is read line by line, because Jira
 * checklists and Confluence-style bullets arrive as one block of text. Both
 * carry the same markup, so both are stripped the same way.
 */
function criteriaLines(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => stripBullet(entry));
  }
  if (typeof value === 'string') {
    return value.split('\n').map((line) => stripBullet(line));
  }
  return [];
}

/**
 * Removes the bullet or checkbox a criterion may carry.
 *
 * The text of the criterion is what the check compares against, so the
 * markup that says how it was written is dropped. A checkbox is dropped
 * **whole**: what is left of a checkbox that was cut in half is a bracket,
 * and a bracket is not a criterion.
 */
function stripBullet(line: string): string {
  const text = line
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .trim();
  // A line that holds nothing but brackets carries no criterion.
  return /^[\][]+$/.test(text) ? '' : text;
}

/**
 * The comments that were added after the pull request was created.
 *
 * A comment is kept when it carries a timestamp that is later than the one
 * the pull request was created at. A comment without a usable timestamp
 * cannot be placed in time and is left out; when the pull request carries no
 * usable timestamp either, every comment that has one is kept, because there
 * is no point in time to cut at.
 */
function sliceComments(
  comments: readonly JiraCommentPayload[] | null | undefined,
  prCreatedAt: string | null | undefined,
): SlicedComment[] {
  if (!Array.isArray(comments)) return [];

  const cutoff = parseTimestamp(prCreatedAt);
  const sliced: SlicedComment[] = [];

  for (const comment of comments) {
    if (comment === null || comment === undefined) continue;

    const createdAt = parseTimestamp(comment.created);
    if (createdAt === undefined) continue;
    if (cutoff !== undefined && createdAt <= cutoff) continue;

    sliced.push({
      author: commentAuthor(comment),
      // The moment in one form, so that two spellings of the same moment do
      // not give two digests of the same context.
      createdAt: new Date(createdAt).toISOString(),
      body: typeof comment.body === 'string' ? comment.body : '',
    });
  }

  return sliced;
}

/** The name a comment is attributed to. */
function commentAuthor(comment: JiraCommentPayload): string {
  const displayName = comment.author?.displayName;
  if (typeof displayName === 'string' && displayName !== '') return displayName;
  const accountId = comment.authorAccountId ?? comment.author?.accountId;
  return typeof accountId === 'string' ? accountId : '';
}

/**
 * The Confluence sections whose heading matches a keyword.
 *
 * A heading matches when it holds one of the keywords, compared without
 * regard to case: the keyword is what the caller knows the page by, and the
 * heading is what the page writes. The keyword has to start a word, so that
 * "api" does not match "Capitalisation" — but it may run on into a longer
 * word, so that "timezone" matches "Timezones". Without a keyword there is
 * nothing to match against, and no section is returned.
 */
function sliceConfluenceSections(
  page: ConfluencePagePayload | null | undefined,
  keywords: readonly string[] | null | undefined,
): SlicedSection[] {
  const storage = page?.body?.storage?.value;
  if (typeof storage !== 'string' || storage === '') return [];
  if (!Array.isArray(keywords)) return [];

  const wanted = keywords
    .filter((keyword): keyword is string => typeof keyword === 'string')
    .map((keyword) => keyword.trim().toLowerCase())
    .filter((keyword) => keyword !== '');
  if (wanted.length === 0) return [];

  const sections: SlicedSection[] = [];
  for (const section of readSections(storage)) {
    const heading = section.heading.toLowerCase();
    if (!wanted.some((keyword) => startsAWord(heading, keyword))) continue;
    sections.push({ heading: section.heading, body: section.body });
  }

  return sections;
}

/**
 * Whether a text holds a keyword that starts a word.
 *
 * The keyword may run on into a longer word — "timezone" is found in
 * "Timezones" — but it may not start in the middle of one, so that "api" is
 * not found in "Capitalisation".
 */
function startsAWord(text: string, keyword: string): boolean {
  let index = text.indexOf(keyword);
  while (index !== -1) {
    const before = index === 0 ? '' : (text[index - 1] ?? '');
    if (before === '' || !/[a-z0-9]/i.test(before)) return true;
    index = text.indexOf(keyword, index + 1);
  }

  return false;
}

/** One section of a stored Confluence page: its heading and its text. */
interface PageSection {
  heading: string;
  body: string;
}

/**
 * The sections of a stored Confluence page.
 *
 * A heading opens a section, and the section runs until the next heading of
 * any level. The markup is stripped from both, because the slice is read by
 * a model and by a hash: what matters is the words, not the tags around them.
 */
function readSections(storage: string): PageSection[] {
  const heading = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  const matches: { heading: string; start: number; end: number }[] = [];

  for (const match of storage.matchAll(heading)) {
    const index = match.index;
    if (index === undefined) continue;
    matches.push({
      heading: stripTags(match[2] ?? ''),
      start: index,
      end: index + match[0].length,
    });
  }

  const sections: PageSection[] = [];
  for (const [position, match] of matches.entries()) {
    const next = matches[position + 1];
    const end = next?.start ?? storage.length;
    sections.push({ heading: match.heading, body: stripTags(storage.slice(match.end, end)) });
  }

  return sections;
}

/**
 * Removes the markup from a piece of stored HTML and decodes the few
 * entities that carry meaning in the text that is left.
 */
function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The moment a timestamp names, in milliseconds since the epoch.
 *
 * Jira writes its timestamps with an offset that carries no colon, which
 * `Date.parse` reads on some platforms and not on others; the colon is put
 * back before the timestamp is read, so the same moment is read everywhere.
 */
function parseTimestamp(value: string | null | undefined): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;

  const normalized = value.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? undefined : parsed;
}
