import { describe, expect, it } from 'vitest';

import { decisionKeywords, FILLER_WORDS, MAX_KEYWORDS } from './decisionKeywords';

describe('the words a section of the decision page is matched against', () => {
  it('keeps the words of the texts it is given', () => {
    expect(decisionKeywords(['Export of the invoice', 'PROJ-114'])).toEqual([
      'export',
      'invoice',
      'proj',
      '114',
    ]);
  });

  it('leaves out the words that are in every sentence', () => {
    const words = decisionKeywords(['the export of the invoice']);

    expect(words).not.toContain('the');
    expect(words).not.toContain('of');
    expect(words).toContain('export');
  });

  it('names every filler word it leaves out', () => {
    // The list of the filler words is the contract: a word that is not on it
    // is kept, and a word that is on it is left out.
    for (const filler of FILLER_WORDS) {
      expect(decisionKeywords([filler])).not.toContain(filler);
    }
  });

  it('leaves out the words that are too short to mean anything', () => {
    expect(decisionKeywords(['a b abc'])).toEqual(['abc']);
  });

  it('keeps a word once, in the order the texts were read in', () => {
    expect(decisionKeywords(['export', 'export of the invoice'])).toEqual(['export', 'invoice']);
  });

  it('reads nothing out of a text that is not there', () => {
    expect(decisionKeywords([null, undefined, ''])).toEqual([]);
  });

  it('keeps at most the most keywords it is allowed to keep', () => {
    const source = Array.from({ length: MAX_KEYWORDS + 8 }, (_, index) => `word${index}`).join(' ');

    expect(decisionKeywords([source])).toHaveLength(MAX_KEYWORDS);
  });

  it('keeps the letters of every language', () => {
    expect(decisionKeywords(['Zürich exporter'])).toEqual(['zürich', 'exporter']);
  });
});
