import { describe, expect, it } from 'vitest';

import { adfToText, readTextField } from './adf';

/** A document of one paragraph of words. */
function paragraph(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text }],
      },
    ],
  };
}

describe('the text of a field', () => {
  it('takes a field that is already text', () => {
    expect(readTextField('The export uses the ticket timezone.')).toBe(
      'The export uses the ticket timezone.',
    );
  });

  it('takes the words of a field that is a document', () => {
    const text = readTextField(paragraph('The export uses the ticket timezone.'));

    expect(text).toContain('The export uses the ticket timezone.');
  });

  it('says there is no text when the field is nothing', () => {
    expect(readTextField(null)).toBeNull();
    expect(readTextField(undefined)).toBeNull();
    expect(readTextField(42)).toBeNull();
    expect(readTextField([])).toBeNull();
  });

  it('says there is no text when the document is empty', () => {
    expect(readTextField({ type: 'doc', content: [] })).toBe('');
  });
});

describe('the words of a document', () => {
  it('writes one block per line', () => {
    const text = adfToText({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Timezone' }] },
        paragraph('The export uses the ticket timezone.'),
      ],
    });

    expect(text).toBe('Timezone\nThe export uses the ticket timezone.\n');
  });

  it('keeps the words of a node in one line', () => {
    const text = adfToText({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'The export ' },
        { type: 'text', text: 'uses the ticket timezone.' },
      ],
    });

    expect(text).toBe('The export uses the ticket timezone.\n');
  });

  it('names a person rather than dropping them', () => {
    const text = adfToText({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Asked ' },
        { type: 'mention', attrs: { text: '@Dita', id: 'acc-1' } },
      ],
    });

    expect(text).toBe('Asked @Dita\n');
  });

  it('keeps the address of a card', () => {
    const text = adfToText({
      type: 'paragraph',
      content: [
        {
          type: 'inlineCard',
          attrs: { url: 'https://site.atlassian.net/wiki/pages/98765' },
        },
      ],
    });

    expect(text).toBe('https://site.atlassian.net/wiki/pages/98765\n');
  });

  it('says there is no text when the value is not a document', () => {
    expect(adfToText('words')).toBeNull();
    expect(adfToText(null)).toBeNull();
    expect(adfToText({})).toBeNull();
  });

  it('gives a block card a line of its own', () => {
    const text = adfToText({
      type: 'doc',
      content: [
        {
          type: 'blockCard',
          attrs: { url: 'https://site.atlassian.net/wiki/pages/98765' },
        },
        {
          type: 'blockCard',
          attrs: { url: 'https://site.atlassian.net/wiki/pages/98766' },
        },
      ],
    });

    expect(text).toBe(
      'https://site.atlassian.net/wiki/pages/98765\nhttps://site.atlassian.net/wiki/pages/98766\n',
    );
  });

  it('gives a block of code a line of its own', () => {
    // A `code` node is a block: the words of the code are a line of their
    // own, and not the tail of the line before them.
    const text = adfToText({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'The export writes one file.' }],
        },
        {
          type: 'code',
          attrs: { language: 'javascript' },
          content: [{ type: 'text', text: 'const files = 1;' }],
        },
      ],
    });

    expect(text).toBe('The export writes one file.\nconst files = 1;\n');
  });

  it('refuses a document that is deeper than the bound', () => {
    let node: Record<string, unknown> = { type: 'text', text: 'the words' };
    for (let depth = 0; depth < 60; depth += 1) {
      node = { type: 'paragraph', content: [node] };
    }

    // The words below the bound would be missing, so the document is not read
    // at all: a field with missing words is a field that was not read.
    expect(adfToText(node)).toBeNull();
  });

  it('reads a document that is as deep as the bound allows', () => {
    let node: Record<string, unknown> = { type: 'text', text: 'the words' };
    for (let depth = 0; depth < 45; depth += 1) {
      node = { type: 'paragraph', content: [node] };
    }

    expect(adfToText(node)).toContain('the words');
  });

  it('refuses a document that holds a child it cannot read', () => {
    // A child that is not a record carries words this client cannot read:
    // the words of the document would be missing, so the document is not
    // read at all.
    expect(
      adfToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the words' }] }, 'not a node'],
      }),
    ).toBeNull();
  });

  it('refuses a document that holds a child with neither a type nor children', () => {
    expect(
      adfToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the words' }] }, {}],
      }),
    ).toBeNull();
  });

  it('refuses a document that holds a text node without words', () => {
    expect(
      adfToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text' }] }],
      }),
    ).toBeNull();
    expect(
      adfToText({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 42 }] }],
      }),
    ).toBeNull();
  });

  it('refuses a document that holds an inline node whose words cannot be read', () => {
    const withoutWords = (type: string): unknown => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type }] }],
    });

    expect(adfToText(withoutWords('mention'))).toBeNull();
    expect(adfToText(withoutWords('emoji'))).toBeNull();
    expect(adfToText(withoutWords('date'))).toBeNull();
    expect(adfToText(withoutWords('inlineCard'))).toBeNull();
    expect(adfToText(withoutWords('blockCard'))).toBeNull();
  });

  it('keeps a line break working', () => {
    // A hard break is a newline and no words: the document is read whole.
    const text = adfToText({
      type: 'paragraph',
      content: [{ type: 'text', text: 'The export ' }, { type: 'hardBreak' }, { type: 'text', text: 'uses the ticket timezone.' }],
    });

    expect(text).toBe('The export \nuses the ticket timezone.\n');
  });
});
