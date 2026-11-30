import { isRecord, safeStringify } from './guards';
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

/** How many items of a nested array are kept in the sample. */
const MAX_ARRAY_ITEMS = 3;

/** How many header lines of a raw diff are kept. */
const MAX_HEADER_LINES = 12;

/** How long a sample may be. */
const SAMPLE_MAX = 1500;

/**
 * The lines of a unified diff that describe the change rather than carry it:
 * the file names, the modes, the blob ids and the hunk headers. Everything
 * else is content, and is counted rather than kept.
 *
 * The two file marker lines are matched separately, because a removed line
 * whose text begins with two dashes is written `--- …` and would otherwise be
 * mistaken for a header. A marker counts as a header only when it is the
 * first half of a `---`/`+++` pair.
 */
const DIFF_HEADER =
  /^(diff --git |index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |@@ )/;

/** The two file marker lines of a unified diff, with the path they carry. */
const DIFF_FILE_MARKER = /^(---|\+\+\+) (a\/|b\/|\/dev\/null)/;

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
      const envelopeNumbers = numericFields(value);
      return {
        kind: 'object',
        keys: list.keys,
        envelopeKeys: Object.keys(value).sort(),
        ...(Object.keys(envelopeNumbers).length > 0 ? { envelopeNumbers } : {}),
        ...(hasNextLink(value) ? { envelopeHasNext: true } : {}),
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
    sample: hardCap(safeStringify(value), MAX_VALUE_CHARS * 4),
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
 * The numbers the envelope of a paginated body carries. They are kept because
 * the key names alone do not say how large the whole list is: a body of ten
 * entries may be one page of forty-two, and only the number that carries the
 * total says so.
 */
function numericFields(envelope: Record<string, unknown>): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const [key, value] of Object.entries(envelope)) {
    if (typeof value === 'number' && Number.isFinite(value)) numbers[key] = value;
  }
  return numbers;
}

/** Whether the envelope carries a link to the next page. */
function hasNextLink(envelope: Record<string, unknown>): boolean {
  const next = envelope.next;
  return typeof next === 'string' && next.trim() !== '';
}

/**
 * The shape of one entry as JSON, with every long string counted rather than
 * kept. The field names and the short values survive, so a sample shows the
 * structure of an entry rather than the patch it carries.
 *
 * A sample is capped by dropping whole trailing fields and naming how many
 * were dropped, so a field name is never cut in half. A field that does not
 * fit keeps its name and has its value counted, so the name survives too.
 */
function skeletonText(value: unknown): string {
  if (value === undefined) return '';
  const shaped = skeleton(value);
  if (!isRecord(shaped)) return hardCap(safeStringify(shaped, 2), SAMPLE_MAX);

  const entries = Object.entries(shaped);
  const kept: Record<string, unknown> = {};
  let text = '';
  for (const [index, [key, entry]] of entries.entries()) {
    const candidate = safeStringify({ ...kept, [key]: entry }, 2);
    if (candidate.length <= SAMPLE_MAX - 80) {
      kept[key] = entry;
      text = candidate;
      continue;
    }

    // The value does not fit. The name is kept and the value is counted, so
    // the reader still learns which field it was.
    const counted = countValue(entry);
    const countedCandidate = safeStringify({ ...kept, [key]: counted }, 2);
    if (countedCandidate.length <= SAMPLE_MAX - 80) {
      kept[key] = counted;
      text = countedCandidate;
      continue;
    }

    kept['…more fields…'] = `${entries.length - index} more`;
    text = safeStringify(kept, 2);
    break;
  }
  return hardCap(text, SAMPLE_MAX);
}

/**
 * A value replaced by what it is, not by what it holds: how many characters,
 * items or fields it had. It is what a field that does not fit carries
 * instead of its value.
 */
function countValue(value: unknown): string {
  if (typeof value === 'string') return `…${value.length} chars…`;
  if (Array.isArray(value)) return `…${value.length} items…`;
  if (isRecord(value)) return `…${Object.keys(value).length} fields…`;
  return safeStringify(value);
}

/** One value reduced to what says something about its shape. */
function skeleton(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_VALUE_CHARS ? `…${value.length} chars…` : value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return shallowArray(value);
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((entry) => skeleton(entry, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) items.push(`…${value.length - MAX_ARRAY_ITEMS} more items…`);
    return items;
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
 * A list that is too deep to follow, written out when it holds plain values.
 *
 * A list of one name — the scope an answer asks for, the one it was given —
 * says more than its length does, so a short list of plain values is kept and
 * a longer one, or one that holds objects, is only counted.
 */
function shallowArray(value: unknown[]): string {
  const plain = value.every((entry) => entry === null || typeof entry !== 'object');
  if (!plain || value.length > MAX_ARRAY_ITEMS) return `[${value.length} items]`;

  const text = value.map((entry) => (typeof entry === 'string' ? entry : safeStringify(entry))).join(', ');
  return text.length > MAX_VALUE_CHARS ? `[${value.length} items]` : `[${text}]`;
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

  const recordHeader = (line: string) => {
    if (headers.length < MAX_HEADER_LINES) headers.push(line);
    else moreHeaders += 1;
  };
  const recordContent = (line: string) => {
    if (line.trim() !== '') content += 1;
  };

  // The two file marker lines of a unified diff are a pair: the `---` line
  // names the file before the change and the `+++` line names it after. A
  // removed line whose text begins with two dashes is written `--- …`, so the
  // `---` line is only a header when the next line is its counterpart.
  let pendingMarker: string | undefined;

  const iterator = iterateLines(text);
  let current = iterator.next();
  while (!current.done) {
    const line = current.value;
    const next = iterator.next();

    if (pendingMarker !== undefined) {
      if (line.startsWith('+++ ')) {
        recordHeader(pendingMarker);
        recordHeader(line);
        pendingMarker = undefined;
        current = next;
        continue;
      }
      recordContent(pendingMarker);
      pendingMarker = undefined;
    }

    if (DIFF_FILE_MARKER.test(line) && line.startsWith('--- ')) {
      pendingMarker = line;
    } else if (DIFF_HEADER.test(line)) {
      recordHeader(line);
    } else {
      recordContent(line);
    }

    current = next;
  }

  if (pendingMarker !== undefined) recordContent(pendingMarker);

  if (headers.length === 0) return hardCap(text, MAX_VALUE_CHARS * 4);

  const notes: string[] = [];
  if (moreHeaders > 0) notes.push(`…${moreHeaders} more header lines…`);
  if (content > 0) notes.push(`(${content} content ${content === 1 ? 'line' : 'lines'} omitted)`);

  const noteText = notes.join('\n');
  // The header lines are capped so that the counters still fit: how much was
  // dropped is as much a part of the answer as what was kept.
  const budget = Math.max(0, SAMPLE_MAX - noteText.length - 1);
  const kept = hardCap(headers.join('\n'), budget);
  return hardCap(`${kept}\n${noteText}`, SAMPLE_MAX);
}

/**
 * Walks the lines of a body without holding them all at once: a diff is
 * measured in kilobytes and can be far larger.
 */
function* iterateLines(text: string): Generator<string> {
  let start = 0;
  while (start <= text.length) {
    const end = text.indexOf('\n', start);
    if (end === -1) {
      yield text.slice(start);
      return;
    }
    yield text.slice(start, end);
    start = end + 1;
  }
}

/** Caps a sample without a marker, so the sample never exceeds its limit. */
function hardCap(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

/** Parses a body, telling a body that is not JSON apart from one that is `null`. */
function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}
