import { isRecord, safeStringify, truncate } from './guards';
import type { PayloadSummary } from './types';

/**
 * How a response body is read, so that what came back is recorded rather than
 * assumed.
 *
 * The pull request diff and diffstat endpoints are not documented to answer
 * with a list: the published OpenAPI spec (read 2026-11-30) documents both as
 * a 302 redirect to a repository-level endpoint, whose answers are a
 * paginated object for the diffstat and a raw `text/plain` diff for the diff.
 * A reader that only understands an array would report "no entries" for both,
 * which reads exactly like a pull request that touches no file. So this reader
 * records the shape it actually meets, and never claims a shape it did not
 * see.
 *
 * Nothing here keeps content: a long string is counted rather than kept, and
 * a raw diff keeps its header lines only.
 */

/** How many entries are inspected when the key sets are collected. */
const SAMPLE_ENTRIES = 5;

/** How much of a string value is kept in the sample before it is counted instead. */
const MAX_VALUE_CHARS = 60;

/** How deep the sample follows nested objects before it stops. */
const MAX_DEPTH = 3;

/** How many header lines of a raw diff are kept. */
const MAX_HEADER_LINES = 12;

/** How long a sample may be. */
const SAMPLE_MAX = 1500;

/**
 * The lines of a unified diff that describe the change rather than carry it:
 * the file names, the modes, the blob ids and the hunk headers. Everything
 * else is content, and is counted rather than kept.
 *
 * The file header lines are matched with their path, because a removed line
 * whose text begins with a dash is written `--- …` and would otherwise be
 * mistaken for a header.
 */
const DIFF_HEADER =
  /^(diff --git |index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |--- (a\/|b\/|\/dev\/null)|\+\+\+ (a\/|b\/|\/dev\/null)|@@ )/;

/**
 * Reads one response body and describes it.
 *
 * A body that parses as JSON is described by its shape: a list by how many
 * entries it holds and which keys each entry carries, an object by the keys
 * of the list it carries, and a plain object by its own top-level keys. A
 * body that is not JSON is described as text, and a diff keeps its header
 * lines only.
 */
export function summarizePayload(text: string): PayloadSummary {
  if (text.trim() === '') {
    return { kind: 'empty', keys: [], sample: '' };
  }

  const parsed = tryParseJson(text);
  if (!parsed.ok) {
    return { kind: 'text', keys: [], sample: summarizeDiffText(text) };
  }

  const value = parsed.value;
  if (Array.isArray(value)) {
    const list = summarizeEntries(value);
    return {
      kind: 'array',
      keys: list.keys,
      entries: list.entries,
      entriesFrom: 'body',
      entryKeys: list.entryKeys,
      sample: skeletonText(value[0]),
    };
  }

  if (isRecord(value)) {
    const carried = value.values;
    if (Array.isArray(carried)) {
      // A paginated body: the client reads the entries it carries, and the
      // envelope tells it that the list is one page of a larger one.
      const list = summarizeEntries(carried);
      return {
        kind: 'object',
        keys: list.keys,
        envelopeKeys: Object.keys(value).sort(),
        entries: list.entries,
        entriesFrom: 'values',
        entryKeys: list.entryKeys,
        sample: skeletonText(carried[0]),
      };
    }
    return { kind: 'object', keys: Object.keys(value).sort(), sample: skeletonText(value) };
  }

  if (typeof value === 'string') {
    // A body that is one JSON string: it is read the way a raw diff is read,
    // so that a diff sent as a string does not keep its patch.
    return { kind: 'scalar', keys: [], sample: summarizeDiffText(value) };
  }

  return {
    kind: 'scalar',
    keys: [],
    sample: truncate(safeStringify(value), MAX_VALUE_CHARS * 4),
  };
}

/**
 * The entries of a list: how many there are, the union of the keys they
 * carry, and the key set of each entry that was inspected. The key sets are
 * kept one by one, because a union alone cannot show that one entry — a
 * binary file, say — carries fewer fields than the others.
 */
function summarizeEntries(entries: unknown[]): {
  keys: string[];
  entries: number;
  entryKeys: string[][];
} {
  const union = new Set<string>();
  const entryKeys: string[][] = [];
  for (const entry of entries.slice(0, SAMPLE_ENTRIES)) {
    if (!isRecord(entry)) {
      entryKeys.push([]);
      continue;
    }
    const own = Object.keys(entry).sort();
    entryKeys.push(own);
    for (const key of own) union.add(key);
  }
  return { keys: [...union].sort(), entries: entries.length, entryKeys };
}

/**
 * The shape of one entry as JSON, with every long string counted rather than
 * kept. The field names and the short values survive, so a sample shows the
 * structure of an entry rather than the patch it carries.
 *
 * A sample is capped by dropping whole trailing fields and naming how many
 * were dropped, so a field name is never cut in half.
 */
function skeletonText(value: unknown): string {
  if (value === undefined) return '';
  const shaped = skeleton(value);
  if (!isRecord(shaped)) return truncate(safeStringify(shaped, 2), SAMPLE_MAX);

  const entries = Object.entries(shaped);
  const kept: Record<string, unknown> = {};
  let text = '';
  for (const [index, [key, entry]] of entries.entries()) {
    const candidate = safeStringify({ ...kept, [key]: entry }, 2);
    if (candidate.length > SAMPLE_MAX - 80) {
      kept['…more fields…'] = `${entries.length - index} more`;
      text = safeStringify(kept, 2);
      break;
    }
    kept[key] = entry;
    text = candidate;
  }
  return truncate(text, SAMPLE_MAX);
}

/** One value reduced to what says something about its shape. */
function skeleton(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_VALUE_CHARS ? `…${value.length} chars…` : value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `[${value.length} items]`;
    return value.slice(0, 3).map((entry) => skeleton(entry, depth + 1));
  }
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) return '{…}';
    const shaped: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) shaped[key] = skeleton(entry, depth + 1);
    return shaped;
  }
  return value;
}

/**
 * A body that is not JSON, described as text. A unified diff keeps its header
 * lines — the file names, the modes and the hunk headers — and counts the
 * content lines it drops, so the patch itself is never kept. A body that
 * carries no diff header is kept as it is, shortened.
 *
 * The counters are appended after the header lines, so they survive the cap:
 * how much was dropped is as much a part of the answer as what was kept.
 */
function summarizeDiffText(text: string): string {
  const headers: string[] = [];
  let content = 0;
  let moreHeaders = 0;

  forEachLine(text, (line) => {
    if (DIFF_HEADER.test(line)) {
      if (headers.length < MAX_HEADER_LINES) headers.push(line);
      else moreHeaders += 1;
      return;
    }
    if (line.trim() !== '') content += 1;
  });

  if (headers.length === 0) return truncate(text, MAX_VALUE_CHARS * 4);

  const notes: string[] = [];
  if (moreHeaders > 0) notes.push(`…${moreHeaders} more header lines…`);
  if (content > 0) notes.push(`(${content} content ${content === 1 ? 'line' : 'lines'} omitted)`);

  const noteText = notes.join('\n');
  const kept = headers.join('\n');
  return `${truncate(kept, SAMPLE_MAX - noteText.length - 1)}\n${noteText}`;
}

/**
 * Walks the lines of a body without holding them all at once: a diff is
 * measured in kilobytes and can be far larger.
 */
function forEachLine(text: string, visit: (line: string) => void): void {
  let start = 0;
  while (start <= text.length) {
    const end = text.indexOf('\n', start);
    if (end === -1) {
      visit(text.slice(start));
      return;
    }
    visit(text.slice(start, end));
    start = end + 1;
  }
}

/** Parses a body, telling a body that is not JSON apart from one that is `null`. */
function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}
