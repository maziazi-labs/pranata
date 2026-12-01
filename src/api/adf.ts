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

import { readArray, readRecord, readString } from './http';

/**
 * The nodes that carry words rather than a block.
 *
 * A node that is not in this list ends a line: a paragraph, a heading, a
 * list item and a block of code each start a new line of the text, and the
 * text of a document is read as one line per block.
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
  'code',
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
 * @param value the value to read
 * @returns the text of the document, or `null` when the value is not one
 */
export function adfToText(value: unknown): string | null {
  return adfText(value, 0);
}

/**
 * The words of a document, one block per line.
 *
 * @param value the value to read
 * @param depth how deep this node is
 * @returns the text of the document, or `null` when the value is not one
 */
function adfText(value: unknown, depth: number): string | null {
  if (depth > MAX_DEPTH) return '';

  const node = readRecord(value);
  if (node === null) return null;

  const type = readString(node['type']);
  const children = readArray(node['content']);
  if (type === null && children === null) return null;

  if (type === 'text') return readString(node['text']) ?? '';
  if (type === 'hardBreak') return '\n';
  if (type === 'mention' || type === 'emoji') {
    return readString(readRecord(node['attrs'])?.['text']) ?? '';
  }
  if (type === 'date') {
    return readString(readRecord(node['attrs'])?.['timestamp']) ?? '';
  }
  if (type === 'inlineCard') {
    return readString(readRecord(node['attrs'])?.['url']) ?? '';
  }
  if (type === 'blockCard') {
    // A block card is a block: it has a line of its own.
    return `${readString(readRecord(node['attrs'])?.['url']) ?? ''}\n`;
  }

  let text = '';
  for (const child of children ?? []) {
    const part = adfText(child, depth + 1);
    if (part !== null) text += part;
  }

  // A node that carries words rather than a block does not end a line; every
  // other node does. A block card is a block, and it ends a line of its own.
  if (type !== null && (INLINE_NODES.has(type) || CONTAINER_NODES.has(type))) return text;
  return `${text}\n`;
}
