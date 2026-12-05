/**
 * The Bridge envelope — the contract the two apps of Pranata share.
 *
 * The platform does not let one app hold a pull request scope and a site
 * scope at the same time, and `Runs on Atlassian` forbids external egress:
 * the app that reads Jira may not read Bitbucket, the app that reads
 * Bitbucket may not read Jira, and neither of them may call anything that
 * is not Atlassian. The two apps therefore share **nothing** but a piece of
 * text a person copies.
 *
 * That text is this envelope. The site app compiles a ticket into it — the
 * acceptance criteria, the architecture rules written down behind the ticket,
 * and what the ticket says is out of scope — and the pull request app parses
 * it out of the description of a pull request and audits the diff against it.
 *
 * The envelope is written to be **read by a human** as well: the header is
 * an HTML comment, so it does not show up in the rendered description, and
 * the body is plain Markdown with a checklist a reviewer can tick.
 *
 * The header carries the two things a parser needs and a reader does not:
 * the **key of the ticket** the brief was compiled from, and the **digest of
 * the criteria**. The digest is what makes the cache key of the audit
 * composite: the same diff audited against different criteria is a different
 * question, and it must not be answered from the answer of the first one.
 *
 * The format is a **published contract**. It travels in a pull request
 * description that people read, and a developer may write the criteria by
 * hand instead of using the builder — so the parser also reads a plain
 * `## Acceptance Criteria` section when the tag is absent. The tag carries a
 * version (`v1`) for the day the format changes.
 */

import { createHash } from 'node:crypto';

/**
 * The tag that opens the envelope, with its version.
 *
 * The version is part of the contract: a reader that does not know the
 * version does not read the envelope, and a writer writes the version it
 * knows.
 */
export const BRIEF_TAG = 'pranata:brief:v1';

/**
 * The tag that closes the envelope.
 */
export const BRIEF_END_TAG = '<!-- /pranata:brief -->';

/** How many characters the digest of the criteria has. */
const DIGEST_LENGTH = 12;

/**
 * The opening tag, with the attributes it carries.
 *
 * The attributes are read as `name=value` pairs. The order they are written
 * in is not fixed, and the tag is matched leniently: an envelope written by
 * an older builder, or by a person who typed the tag by hand, is still read
 * as long as the version is the one this module speaks.
 */
const OPENING_TAG = /<!--\s*pranata:brief:v1(?<attributes>[^>]*?)-->/;

/** One attribute of the opening tag: a name, an equals sign, and a value. */
const ATTRIBUTE = /(?<name>[a-z]+)=(?<value>[^\s]+)/g;

/** A section heading of the envelope: `## Name` or `## Name (a title)`. */
const HEADING = /^##\s+(?<name>[^(\n]+?)(?:\s*\((?<title>[^)\n]*)\))?\s*$/;

/** An item of a section: a dash, then the item. */
const ITEM = /^-\s+(?<item>.+)$/;

/** The checkbox of a checklist item, when it carries one. */
const CHECKBOX = /^\[(?: |x|X)\]\s*/;

/** The identifier of an item, when it carries one: `[AC-1]`, `[RULE-2]`. */
const ITEM_ID = /^\[[A-Za-z]+-\d+\]\s*/;

/**
 * One architecture rule, and the page it was written on.
 *
 * The title is the title of the Confluence page: a rule without its page
 * cannot be pointed at, and a finding that names a rule has to name the page
 * the rule lives on.
 */
export interface BriefRule {
  /** The title of the page the rule is on. */
  title: string;
  /** The rule itself, as the page spells it. */
  text: string;
}

/**
 * A brief, as it was read out of a pull request description.
 */
export interface PrBrief {
  /** The key of the ticket the brief was compiled from, when it names one. */
  issueKey: string | null;
  /**
   * The digest of the criteria, as the header of the envelope carried it.
   *
   * It is `null` for a brief that was written by hand: there is no header to
   * carry it. A caller that needs one computes it with
   * {@link criteriaDigest}.
   */
  digest: string | null;
  /** When the brief was compiled, as the header of the envelope carried it. */
  compiledAt: string | null;
  /** The acceptance criteria, in the order they were written. */
  acceptanceCriteria: string[];
  /** The architecture rules, with the page each of them is on. */
  rules: BriefRule[];
  /** What the ticket says is out of scope. */
  outOfScope: string[];
  /**
   * Where the brief was read from.
   *
   * `tag` is the envelope the builder wrote; `fallback` is a section a
   * person wrote by hand. A caller may tell the two apart, and both are read
   * the same way afterwards.
   */
  source: 'tag' | 'fallback';
}

/**
 * What the formatter needs to write an envelope.
 */
export interface PrBriefInput {
  /** The key of the ticket the brief is compiled from, such as `KAN-1`. */
  issueKey: string;
  /** The acceptance criteria, in the order they are to be written. */
  acceptanceCriteria: readonly string[];
  /** The architecture rules, with the page each of them is on. */
  rules: readonly BriefRule[];
  /** What the ticket says is out of scope. */
  outOfScope?: readonly string[];
  /** When the brief was compiled, as an ISO 8601 timestamp. */
  compiledAt: string;
}

/**
 * Writes the envelope of a brief.
 *
 * The items are numbered by the order they are given in: the acceptance
 * criteria are `AC-1`, `AC-2`, and the architecture rules are `RULE-1`,
 * `RULE-2` and so on — one sequence across every page, so that a rule can be
 * named by one number whatever page it is on.
 *
 * The digest of the criteria is written into the header, so a reader can
 * tell one brief from another without reading the criteria, and so the cache
 * key of the audit can be built from the two.
 *
 * @param input the ticket, the criteria, the rules and the out-of-scope items
 * @returns the envelope, ready to be pasted into a pull request description
 */
export function formatPrBrief(input: PrBriefInput): string {
  const criteria = input.acceptanceCriteria
    .map((criterion) => oneLine(criterion))
    .filter((criterion) => criterion.length > 0);
  const digest = criteriaDigest(criteria);

  const lines: string[] = [
    `<!-- ${BRIEF_TAG} issue=${input.issueKey} digest=${digest} compiled=${input.compiledAt} -->`,
    `## Acceptance Criteria (${input.issueKey})`,
  ];

  criteria.forEach((criterion, index) => {
    lines.push(`- [ ] [AC-${index + 1}] ${criterion}`);
  });

  let ruleNumber = 0;
  for (const rule of input.rules) {
    const text = oneLine(rule.text);
    if (text.length === 0) continue;
    ruleNumber += 1;
    lines.push(`## Architecture Rules (${rule.title})`);
    lines.push(`- [RULE-${ruleNumber}] ${text}`);
  }

  const outOfScope = (input.outOfScope ?? [])
    .map((item) => oneLine(item))
    .filter((item) => item.length > 0);
  if (outOfScope.length > 0) {
    lines.push('## Out of Scope');
    for (const item of outOfScope) {
      lines.push(`- ${item}`);
    }
  }

  lines.push(BRIEF_END_TAG);
  return lines.join('\n');
}

/**
 * Reads the brief out of a pull request description.
 *
 * The envelope is read first. When the description carries none, the
 * acceptance criteria are looked for in a plain `## Acceptance Criteria`
 * section, so a developer who wrote the criteria by hand is audited as well
 * as one who pasted the envelope.
 *
 * A description that carries no criteria at all holds no brief, and `null` is
 * returned: there is nothing to audit against, and the caller says `unknown`
 * rather than auditing against an empty contract.
 *
 * @param description the description of the pull request
 * @returns the brief, or `null` when the description carries no criteria
 */
export function parsePrBrief(description: string | null | undefined): PrBrief | null {
  if (typeof description !== 'string' || description.length === 0) {
    return null;
  }

  const tagged = readTaggedBrief(description);
  if (tagged !== null && tagged.acceptanceCriteria.length > 0) {
    return tagged;
  }

  const fallback = readFallbackBrief(description);
  if (fallback !== null && fallback.acceptanceCriteria.length > 0) {
    return fallback;
  }

  return null;
}

/**
 * The digest of a set of acceptance criteria.
 *
 * The criteria are normalized before they are hashed: the surrounding
 * whitespace is dropped, the whitespace inside a criterion is folded into
 * single spaces, and the case is folded away — so a criterion that was only
 * retyped is the same criterion, and the digest does not change, and the
 * cache key with it does not change, and no credit is spent on it.
 *
 * The criteria are hashed **in the order of their normalized text, not in
 * the order they were written**: a brief whose criteria were reordered holds
 * the same contract, and it is audited against the same answer.
 *
 * @param criteria the acceptance criteria
 * @returns twelve lowercase hexadecimal characters
 */
export function criteriaDigest(criteria: readonly string[]): string {
  const normalized = criteria
    .map((criterion) => normalize(criterion))
    .filter((criterion) => criterion.length > 0)
    .sort();
  return sha256(normalized.join('\n')).slice(0, DIGEST_LENGTH);
}

/**
 * Reads the envelope out of a description.
 *
 * @param description the description of the pull request
 * @returns the brief the envelope carries, or `null` when there is no envelope
 */
function readTaggedBrief(description: string): PrBrief | null {
  const opening = OPENING_TAG.exec(description);
  if (opening === null) {
    return null;
  }
  const attributes = readAttributes(opening.groups?.['attributes'] ?? '');

  const start = opening.index + opening[0].length;
  const end = description.indexOf(BRIEF_END_TAG, start);
  const body = end === -1 ? description.slice(start) : description.slice(start, end);

  const sections = readSections(body);

  return {
    issueKey: attributes['issue'] ?? null,
    digest: attributes['digest'] ?? null,
    compiledAt: attributes['compiled'] ?? null,
    acceptanceCriteria: sections.criteria,
    rules: sections.rules,
    outOfScope: sections.outOfScope,
    source: 'tag',
  };
}

/**
 * Reads the criteria of a section a person wrote by hand.
 *
 * The section is the one whose heading is `Acceptance Criteria`, with or
 * without the key of the ticket in brackets. The items are read until the
 * next heading, because a checklist that runs on is still a checklist.
 *
 * @param description the description of the pull request
 * @returns the brief, or `null` when the description carries no such section
 */
function readFallbackBrief(description: string): PrBrief | null {
  const lines = description.split(/\r?\n/);
  const criteria: string[] = [];
  let reading = false;
  let issueKey: string | null = null;

  for (const line of lines) {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const name = (heading.groups?.['name'] ?? '').trim().toLowerCase();
      reading = name === 'acceptance criteria';
      if (reading) {
        // The heading of the section may name the ticket it belongs to:
        // `## Acceptance Criteria (KAN-1)`.
        const title = (heading.groups?.['title'] ?? '').trim();
        if (title.length > 0 && looksLikeIssueKey(title)) {
          issueKey = title;
        }
      }
      continue;
    }
    if (!reading) continue;
    const item = readItem(line);
    if (item !== null) criteria.push(item);
  }

  if (criteria.length === 0) {
    return null;
  }

  return {
    issueKey,
    digest: null,
    compiledAt: null,
    acceptanceCriteria: criteria,
    rules: [],
    outOfScope: [],
    source: 'fallback',
  };
}

/**
 * The sections of the body of an envelope.
 */
interface BriefSections {
  /** The acceptance criteria. */
  criteria: string[];
  /** The architecture rules, with the page each of them is on. */
  rules: BriefRule[];
  /** The out-of-scope items. */
  outOfScope: string[];
}

/**
 * Reads the sections of the body of an envelope.
 *
 * @param body the text between the opening tag and the closing tag
 * @returns the criteria, the rules and the out-of-scope items
 */
function readSections(body: string): BriefSections {
  const sections: BriefSections = { criteria: [], rules: [], outOfScope: [] };
  let section: 'criteria' | 'rules' | 'out-of-scope' | null = null;
  let title = '';

  for (const line of body.split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const name = (heading.groups?.['name'] ?? '').trim().toLowerCase();
      title = (heading.groups?.['title'] ?? '').trim();
      if (name === 'acceptance criteria') {
        section = 'criteria';
      } else if (name === 'architecture rules') {
        section = 'rules';
      } else if (name === 'out of scope') {
        section = 'out-of-scope';
      } else {
        section = null;
      }
      continue;
    }

    const item = readItem(line);
    if (item === null) continue;

    if (section === 'criteria') {
      sections.criteria.push(item);
    } else if (section === 'rules') {
      sections.rules.push({ title, text: item });
    } else if (section === 'out-of-scope') {
      sections.outOfScope.push(item);
    }
  }

  return sections;
}

/**
 * Reads one item of a section.
 *
 * The item is a dash and the text. The text may carry a checkbox and an
 * identifier — `[ ] [AC-1] The timestamps must use the user's timezone` — and
 * both are read off: the checklist is for the human, and the identifier is
 * the number the model refers to.
 *
 * @param line the line of the item
 * @returns the text of the item, or `null` when the line carries none
 */
function readItem(line: string): string | null {
  const match = ITEM.exec(line.trim());
  if (match === null) {
    return null;
  }
  let item = (match.groups?.['item'] ?? '').trim();
  item = item.replace(CHECKBOX, '');
  item = item.replace(ITEM_ID, '');
  item = item.trim();
  return item.length > 0 ? item : null;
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
 * Whether a text is shaped like the key of a ticket.
 *
 * @param value the text to look at
 * @returns whether it is a key
 */
function looksLikeIssueKey(value: string): boolean {
  return /^[A-Z][A-Z0-9]{1,9}-\d+$/.test(value);
}

/**
 * The text of an item on one line.
 *
 * An item that was written over several lines is written over one line in the
 * envelope, because an item of a section is one line of Markdown — and a
 * line that runs on is read as the next item.
 *
 * @param text the text of the item
 * @returns the text on one line
 */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim();
}

/**
 * The normalized text of a criterion.
 *
 * @param text the text of the criterion
 * @returns the text, folded
 */
function normalize(text: string): string {
  return oneLine(text).replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The digest of a UTF-8 string.
 *
 * @param text the text to hash
 * @returns the SHA-256 digest, 64 hexadecimal characters
 */
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
