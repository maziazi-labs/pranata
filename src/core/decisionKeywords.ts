/**
 * The words a section of the decision page is matched against.
 *
 * The page of the decisions is the page the ticket links to, so the words
 * that say what it is about are the words of its own title, the words of the
 * ticket's summary and the key of the ticket. A section whose heading holds
 * one of those words is a section about this work; a section that speaks
 * about anything is not.
 *
 * The rules live here, in the core, and not in the module that asks for the
 * words: they are rules about what a section of a page means, and every
 * caller of them has to follow the same ones.
 */

/**
 * The words that are in every sentence, and say nothing about the work.
 *
 * A section of a page whose heading holds one of these words is a section
 * about anything, and a keyword that matches every heading matches nothing.
 */
export const FILLER_WORDS = [
  'about', 'after', 'all', 'also', 'and', 'any', 'are', 'before', 'been', 'both',
  'but', 'can', 'could', 'did', 'does', 'doing', 'done', 'during', 'each', 'few',
  'for', 'from', 'had', 'has', 'have', 'here', 'how', 'into', 'its', 'just',
  'like', 'made', 'make', 'many', 'may', 'might', 'more', 'most', 'must', 'new',
  'not', 'now', 'off', 'old', 'one', 'only', 'other', 'others', 'our', 'out',
  'over', 'own', 'per', 'same', 'shall', 'should', 'some', 'such', 'than',
  'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'too', 'two', 'under', 'until', 'upon', 'use', 'used',
  'very', 'via', 'was', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'whom', 'why', 'will', 'with', 'would', 'your',
] as const;

/** The most keywords one page is matched by. */
export const MAX_KEYWORDS = 12;

/** The words that are in every sentence, as a set to look them up in. */
const FILLER_WORD_SET: ReadonlySet<string> = new Set<string>(FILLER_WORDS);

/**
 * The words a section of the decision page is matched against.
 *
 * A word of fewer than three letters, and a word that is in every sentence,
 * are left out: they match headings that are about anything. The same word
 * is kept once, and the order the words come in is the order the sources
 * were read in.
 *
 * @param sources the texts the words are taken from
 * @returns the words a section is matched against
 */
export function decisionKeywords(sources: readonly (string | null | undefined)[]): string[] {
  const words = new Set<string>();
  for (const source of sources) {
    if (typeof source !== 'string' || source.length === 0) continue;
    for (const word of source.split(/[^\p{L}\p{N}]+/u)) {
      const text = word.toLowerCase();
      if (text.length < 3) continue;
      if (FILLER_WORD_SET.has(text)) continue;
      words.add(text);
    }
  }
  return [...words].slice(0, MAX_KEYWORDS);
}
