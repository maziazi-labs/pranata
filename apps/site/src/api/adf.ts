/**
 * The text of a Jira field.
 *
 * Jira Cloud writes the fields a person types in the **Atlassian Document
 * Format**: a tree of nodes, in which the words are leaves. A field that is
 * written in that format is not a string, and a client that reads it as one
 * finds nothing where the decision was written.
 *
 * The text of such a field is flattened here, once, at the boundary: the
 * words of the document, one block per line. Everything above the boundary
 * reads text, and the slice in `src/core/contextSlice.ts` reads a criterion
 * out of a line.
 *
 * Nothing here is a `@forge` call: the format is a shape of data, and a
 * shape of data is read by a pure function.
 */

import { readArray, readRecord, readString } from '../../../../src/api/http';

/**
 * The nodes that carry words rather than a block.
 *
 * A node that is not in this list ends a line: a paragraph, a heading, a
 * list item and a block of code each start a new line of the text, and the
 * text of a document is read as one line per block.
 *
 * A `code` node is a **block**: the words of a block of code are a line of
 * their own, and not the tail of the line before them. The inline code of a
 * run of words is a text node with a mark, and it is read as such.
 */
const INLINE_NODES = new Set([
  'text',
  'hardBreak',
  'mention',
  'emoji',
  'date',
  'inlineCard',
  'link',
  'underline',
  'textColor',
]);

/**
 * The nodes that hold other nodes and hold nothing of their own.
 *
 * A document is a list of blocks, and the blocks are what the lines are: the
 * document itself does not end a line, or the text of every document would
 * end with an empty one.
 */
const CONTAINER_NODES = new Set(['doc']);

/**
 * How deep a document may be.
 *
 * A document is a tree, and a tree that is very deep is a tree nobody wrote.
 * The depth is bounded so that a document cannot make this reader work
 * forever.
 */
const MAX_DEPTH = 50;

/**
 * The text of a field that may be written in the document format.
 *
 * A field that is a string is that string. A field that is a document is the
 * words of the document, one block per line. A field that is neither is
 * `null`: there is no text to read, and a field with no text is not a field
 * with an empty text.
 *
 * @param value the value of the field
 * @returns the text of the field, or `null` when there is none
 */
export function readTextField(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return adfToText(value);
}

/**
 * The words of a document, one block per line.
 *
 * A document that is deeper than the depth bound is **not** read: the words
 * below the bound would be missing, and a field that is missing words is a
 * field that was not read.
 *
 * A document that holds a node this client cannot read is not read either:
 * the words of that node would be missing, and the same rule holds for them.
 *
 * @param value the value to read
 * @returns the text of the document, or `null` when the value is not one or is not read whole
 */
export function adfToText(value: unknown): string | null {
  const words = adfText(value, 0);
  if (words === null) return null;
  return words.cut ? null : words.text;
}

/**
 * The words of a document, one block per line.
 *
 * A node this client cannot read is a node whose words are missing: the
 * node is not left out, it cuts the document short. A node that is not a
 * record, a node that carries neither a type nor children, a **text** node
 * whose text is not a text and an inline node whose words cannot be read are
 * all such nodes.
 *
 * @param value the value to read
 * @param depth how deep this node is
 * @returns the words of the document, and whether the document was cut short
 */
function adfText(value: unknown, depth: number): AdfWords | null {
  // The depth bound is reached: the words below it are left out, and the
  // document is not read whole.
  if (depth > MAX_DEPTH) return { text: '', cut: true };

  const node = readRecord(value);
  if (node === null) return null;

  const type = readString(node['type']);
  const children = readArray(node['content']);
  if (type === null && children === null) return null;

  if (type === 'text') {
    // A text node holds the words: a node whose text is not a text holds
    // words this client cannot read.
    const text = readString(node['text']);
    if (text === null) return { text: '', cut: true };
    return { text, cut: false };
  }
  if (type === 'hardBreak') return { text: '\n', cut: false };
  if (type === 'mention' || type === 'emoji') {
    const words = readString(readRecord(node['attrs'])?.['text']);
    if (words === null) return { text: '', cut: true };
    return { text: words, cut: false };
  }
  if (type === 'date') {
    const words = readString(readRecord(node['attrs'])?.['timestamp']);
    if (words === null) return { text: '', cut: true };
    return { text: words, cut: false };
  }
  if (type === 'inlineCard') {
    const words = readString(readRecord(node['attrs'])?.['url']);
    if (words === null) return { text: '', cut: true };
    return { text: words, cut: false };
  }
  if (type === 'blockCard') {
    // A block card is a block: it has a line of its own.
    const words = readString(readRecord(node['attrs'])?.['url']);
    if (words === null) return { text: '', cut: true };
    return { text: `${words}\n`, cut: false };
  }

  let text = '';
  let cut = false;
  for (const child of children ?? []) {
    const part = adfText(child, depth + 1);
    // A child this client cannot read is a child whose words are missing:
    // the document is not read whole, and the field is named.
    if (part === null) {
      cut = true;
      continue;
    }
    text += part.text;
    if (part.cut) cut = true;
  }

  // A node that carries words rather than a block does not end a line; every
  // other node does. A block card is a block, and it ends a line of its own.
  if (type !== null && (INLINE_NODES.has(type) || CONTAINER_NODES.has(type))) {
    return { text, cut };
  }
  return { text: `${text}\n`, cut };
}

/** The words of a document, and whether the depth bound cut them short. */
interface AdfWords {
  /** The words that were read. */
  text: string;
  /** Whether a part of the document was left out because it was too deep. */
  cut: boolean;
}
