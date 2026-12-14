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

describe('the lists of a document', () => {
  /**
   * A list of the given type, with the given items.
   *
   * @param type the type of the list
   * @param items the words of the items
   * @returns the node of the list
   */
  function list(type: string, items: readonly string[]): Record<string, unknown> {
    return {
      type,
      content: items.map((item) => ({
        type: type === 'taskList' ? 'taskItem' : 'listItem',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: item }] }],
      })),
    };
  }

  it('keeps the mark of a bullet', () => {
    // A bullet list is read as a list: the mark of the item is what says that
    // the line is an item of a list.
    const text = adfToText({
      type: 'doc',
      content: [list('bulletList', ['The summary names the tenant.'])],
    });

    expect(text).toBe('- The summary names the tenant.\n');
  });

  it('keeps the mark of an ordered item', () => {
    const text = adfToText({
      type: 'doc',
      content: [list('orderedList', ['The summary names the tenant.'])],
    });

    expect(text).toBe('1. The summary names the tenant.\n');
  });

  it('keeps the mark of a task that is not done', () => {
    const text = adfToText({
      type: 'doc',
      content: [list('taskList', ['The export runs in the timezone of the request.'])],
    });

    expect(text).toBe('[ ] The export runs in the timezone of the request.\n');
  });

  it('keeps the mark of a task that is done', () => {
    const node = list('taskList', ['The export runs in the timezone of the request.']);
    const items = node['content'] as { attrs?: unknown }[];
    items[0] = { ...items[0], attrs: { state: 'DONE' } };

    const text = adfToText({ type: 'doc', content: [node] });

    expect(text).toBe('[x] The export runs in the timezone of the request.\n');
  });

  it('writes one item per line, and no blank line between them', () => {
    const text = adfToText({
      type: 'doc',
      content: [
        list('bulletList', ['The summary names the tenant.', 'The export runs in the timezone.']),
      ],
    });

    expect(text).toBe(
      '- The summary names the tenant.\n- The export runs in the timezone.\n',
    );
  });

  it('keeps the mark of a list that sits in a list', () => {
    const text = adfToText({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'The export writes one file.' }] },
                list('bulletList', ['The file is named after the ticket.']),
              ],
            },
          ],
        },
      ],
    });

    expect(text).toBe(
      '- The export writes one file.\n- The file is named after the ticket.\n',
    );
  });
});

describe('the people and the faces of a document', () => {
  it('names a person by the short name when there is no text', () => {
    // Some mentions carry no text: the name of the person is in the short
    // name, and the words of the document are all there.
    const text = adfToText({
      type: 'paragraph',
      content: [{ type: 'mention', attrs: { shortName: '@Dita', id: 'acc-1' } }],
    });

    expect(text).toBe('@Dita\n');
  });

  it('names a person by the id when there is no short name', () => {
    const text = adfToText({
      type: 'paragraph',
      content: [{ type: 'mention', attrs: { id: 'acc-1' } }],
    });

    expect(text).toBe('acc-1\n');
  });

  it('reads a document that holds a mention with no name at all', () => {
    // A node that carries no name is empty, not unreadable: cutting the
    // document short over it would lose the whole ticket over nothing. A
    // mention that carries no attributes at all is that node.
    const text = adfToText({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Asked ' },
            { type: 'mention' },
            { type: 'text', text: 'for the export.' },
          ],
        },
      ],
    });

    expect(text).toBe('Asked for the export.\n');
  });

  it('reads a document that holds an empty mention', () => {
    const text = adfToText({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Asked ' },
            { type: 'mention', attrs: {} },
            { type: 'text', text: 'for the export.' },
          ],
        },
      ],
    });

    expect(text).toBe('Asked for the export.\n');
  });

  it('names a face by the short name when there is no text', () => {
    const text = adfToText({
      type: 'paragraph',
      content: [{ type: 'emoji', attrs: { shortName: ':thumbsup:', id: '1f642' } }],
    });

    expect(text).toBe(':thumbsup:\n');
  });
});
