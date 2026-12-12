/**
 * The envelope of the Trail module — the second contract the two apps of
 * Pranata share.
 *
 * The first one is the brief (`./pranataBrief.ts`): the site app compiles a
 * ticket into it, a person pastes it into a pull request description, and the
 * pull request app audits the diff against it. The envelope here is the way
 * back.
 *
 * The **trail** (`pranata:trail:v1`) carries the ownership of a merged pull
 * request: who wrote it, who approved it, the ticket it carried, when it
 * landed, and the files it changed. A person pastes it into the bug ticket,
 * and the site app writes **its own** candidate rows into **its own**
 * database, so that the attribution of the bug finds the pull request that
 * probably caused it.
 *
 * **The person is the carrier.** The platform does not let one app hold a
 * pull request scope and a site scope at the same time, and there is no
 * cross-app storage: the copy of the trail exists only where a person put
 * it. A pull request nobody traced leaves no candidates, and the panel says
 * `unknown` — never a guess.
 *
 * The format is a **published contract**, like the brief: it travels in text
 * that people read, and a person may paste a part of it by hand. So it is
 * written to be read by a human (the header is an HTML comment, so it does
 * not show up in a rendered ticket, and the body is plain Markdown), and it
 * is read leniently — an envelope inside a longer text is still found, and a
 * half-written envelope is not read at all rather than read as something
 * else.
 *
 * This module is **pure**: no `@forge/*`, no platform, no store. It is the
 * same contract on both sides of the split, and it is tested without a
 * tunnel and without a quota.
 */

/**
 * The tag that opens the trail, with its version.
 *
 * The version is part of the contract: a reader that does not know the
 * version does not read the envelope, and a writer writes the version it
 * knows.
 */
export const TRAIL_TAG = 'pranata:trail:v1';

/** The tag that closes the trail. */
export const TRAIL_END_TAG = '<!-- /pranata:trail -->';

/**
 * The opening tag of the trail, with the attributes it carries.
 *
 * The attributes are read as `name=value` pairs. The order they are written
 * in is not fixed, and the tag is matched leniently: an envelope written by
 * hand is still read as long as the version is the one this module speaks.
 */
const TRAIL_OPENING = /<!--\s*pranata:trail:v1(?<attributes>[^>]*?)-->/g;

/** One attribute of the opening tag: a name, an equals sign, and a value. */
const ATTRIBUTE = /(?<name>[a-z]+)=(?<value>[^\s]+)/g;

/** The line of the title of the trail. */
const TITLE_LINE = /^\*\*Title:\*\*\s*(?<title>.*)$/;

/** The line that opens the list of the files of the trail. */
const FILES_LINE = /^\*\*Files:\*\*\s*$/;

/** One file of the trail: a dash, and the path in backticks. */
const FILE_ITEM = /^-\s+`(?<path>[^`]+)`\s*$/;

/**
 * The trail of a merged pull request, as it is carried from one app to the
 * other.
 */
export interface TrailEnvelope {
  /** The pull request, as `{repoUuid}:{prId}`. */
  prKey: string;
  /** The account that wrote the pull request, when the platform named one. */
  authorId: string;
  /** The account that approved the pull request, when there was one. */
  approverId: string | null;
  /** The tickets the pull request carried. */
  jiraKeys: string[];
  /** When the pull request landed, as an ISO 8601 timestamp. */
  mergedAt: string;
  /** The title of the pull request. */
  title: string;
  /** The files the pull request changed. */
  files: string[];
}

/**
 * Writes the envelope of a trail.
 *
 * The facts of the pull request that are not one word each — the title, the
 * files — are written in the body, and the facts that are one word each are
 * written in the header, where a parser reads them without reading the body.
 *
 * @param trail the trail of the merged pull request
 * @returns the envelope, ready to be pasted into a bug ticket
 */
export function formatTrailEnvelope(trail: TrailEnvelope): string {
  const attributes: string[] = [`pr=${trail.prKey}`];
  if (trail.authorId.length > 0) attributes.push(`author=${trail.authorId}`);
  if (trail.approverId !== null && trail.approverId.length > 0) {
    attributes.push(`approver=${trail.approverId}`);
  }
  if (trail.jiraKeys.length > 0) attributes.push(`jira=${trail.jiraKeys.join(',')}`);
  attributes.push(`merged=${trail.mergedAt}`);

  const lines: string[] = [
    `<!-- ${TRAIL_TAG} ${attributes.join(' ')} -->`,
    '## The trail of the pull request',
    '',
    `**Title:** ${oneLine(trail.title).trim()}`,
    '',
    '**Files:**',
  ];
  for (const file of trail.files) {
    lines.push(`- \`${file}\``);
  }
  lines.push(TRAIL_END_TAG);
  return lines.join('\n');
}

/**
 * Reads the trail out of a text.
 *
 * The envelope is looked for inside the text, so a trail pasted into a bug
 * report that has prose around it is still read. A text that carries no
 * envelope, or one that carries a half-written envelope, holds no trail:
 * `null` is returned, and the caller says `unknown` rather than attributing
 * a bug to a pull request nobody carried.
 *
 * @param text the text of a ticket, a comment, or a pull request
 * @returns the trail the text carries, or `null` when it carries none
 */
export function parseTrailEnvelope(text: string | null | undefined): TrailEnvelope | null {
  const found = findTrailEnvelopes(text);
  return found.length > 0 ? (found[0] as TrailEnvelope) : null;
}

/**
 * Reads every trail a text carries.
 *
 * @param text the text of a ticket, a comment, or a pull request
 * @returns the trails the text carries, in the order they are written
 */
export function findTrailEnvelopes(text: string | null | undefined): TrailEnvelope[] {
  if (typeof text !== 'string' || text.length === 0) return [];

  const trails: TrailEnvelope[] = [];
  for (const opening of text.matchAll(TRAIL_OPENING)) {
    const trail = readTrail(opening, text);
    if (trail !== null) trails.push(trail);
  }
  return trails;
}

/**
 * Reads one trail out of the text that follows an opening tag.
 *
 * @param opening the match of the opening tag
 * @param text the whole text the opening tag was found in
 * @returns the trail, or `null` when the envelope is not one
 */
function readTrail(opening: RegExpMatchArray, text: string): TrailEnvelope | null {
  const body = bodyOf(opening, text, TRAIL_END_TAG);
  if (body === null) return null;

  const attributes = readAttributes(opening.groups?.['attributes'] ?? '');
  const prKey = attributes['pr'] ?? '';
  const mergedAt = attributes['merged'] ?? '';
  if (prKey.length === 0 || mergedAt.length === 0) return null;
  if (Number.isNaN(Date.parse(mergedAt))) return null;

  const jiraKeys = (attributes['jira'] ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length > 0);

  let title = '';
  const files: string[] = [];
  let readingFiles = false;
  for (const line of body.split(/\r?\n/)) {
    const titleLine = TITLE_LINE.exec(line.trim());
    if (titleLine !== null) {
      title = (titleLine.groups?.['title'] ?? '').trim();
      continue;
    }
    if (FILES_LINE.test(line.trim())) {
      readingFiles = true;
      continue;
    }
    if (!readingFiles) continue;
    const file = FILE_ITEM.exec(line.trim());
    if (file === null) continue;
    files.push(file.groups?.['path'] ?? '');
  }

  return {
    prKey,
    authorId: attributes['author'] ?? '',
    approverId: attributes['approver'] ?? null,
    jiraKeys,
    mergedAt,
    title,
    files,
  };
}

/**
 * The body of an envelope: the text between the opening tag and the closing
 * one.
 *
 * **A closing tag that is not there is a closing tag that is missing.** An
 * envelope that was cut in half is not read as the half that is there: the
 * facts of a pull request that was cut in half are not known either.
 *
 * @param opening the match of the opening tag
 * @param text the whole text the opening tag was found in
 * @param endTag the tag that closes the envelope
 * @returns the body of the envelope, or `null` when the envelope is not closed
 */
function bodyOf(opening: RegExpMatchArray, text: string, endTag: string): string | null {
  const start = (opening.index ?? 0) + opening[0].length;
  const end = text.indexOf(endTag, start);
  if (end === -1) return null;
  return text.slice(start, end);
}

/**
 * The attributes of the opening tag.
 *
 * @param attributes the text of the attributes
 * @returns the attributes, by name
 */
function readAttributes(attributes: string): Record<string, string> {
  const read: Record<string, string> = {};
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const name = match.groups?.['name'];
    const value = match.groups?.['value'];
    if (name === undefined || value === undefined) continue;
    read[name] = value;
  }
  return read;
}

/**
 * The text of a value on one line.
 *
 * A title that was written over several lines is written over one line in the
 * envelope, because a line of the envelope is one line of Markdown.
 *
 * @param text the text to write on one line
 * @returns the text on one line
 */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ');
}
