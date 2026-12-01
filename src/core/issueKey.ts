/**
 * Finding the ticket a pull request is about.
 *
 * A pull request names its ticket in one of three places: its title, the
 * branch it comes from, or its description. The three are read in that order,
 * and the first one that names a ticket is the ticket — the title is what a
 * person wrote for this pull request, so it comes before the branch, which is
 * written by a tool, and before the description, which is the freest text of
 * the three.
 *
 * The key is looked for as a **word**: a key is letters and digits, a dash
 * and a number, and it has to stand on its own. A key inside a longer word is
 * not a key — `FEATURE-12` inside `SOME-FEATURE-12` is not a ticket, and a
 * key that ends the text is one.
 */

/**
 * The shape of a Jira issue key: letters, a dash and a number.
 *
 * The key has to **stand on its own**: the character in front of it may not
 * be a letter, a digit, a dash or an underscore. A dash is a word of its own
 * to the platform, and `FEATURE-12` inside `SOME-FEATURE-12` is the tail of
 * a branch name, not a ticket.
 */
const ISSUE_KEY = /(?<![A-Za-z0-9_-])([A-Z][A-Z0-9]{1,9}-\d+)\b/;

/**
 * The ticket a text names, if it names one.
 *
 * @param texts the texts to look in, in the order they are to be read
 * @returns the key of the ticket, or `null` when no text names one
 */
export function issueKeyIn(...texts: readonly (string | null | undefined)[]): string | null {
  for (const text of texts) {
    if (typeof text !== 'string' || text.length === 0) continue;

    const match = ISSUE_KEY.exec(text);
    if (match === null) continue;

    const key = match[1];
    if (key !== undefined) return key;
  }
  return null;
}
