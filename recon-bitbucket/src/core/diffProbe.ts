import { isRecord, safeStringify, truncate } from './guards';

/** What one array-shaped response looks like, recorded without keeping all of it. */
export interface ArrayShape {
  /** How many entries the array holds. */
  entries: number;
  /** The union of the keys the entries carry. */
  keys: string[];
  /** The first entry as JSON, truncated so a page can show it. */
  sample: string;
}

/** How many entries are looked at when the keys are collected. */
const SAMPLE_ENTRIES = 5;

/**
 * Summarises an array-shaped response: how many entries it holds, which keys
 * its entries carry, and the first entry as text.
 *
 * The pull request diff and diffstat endpoints answer with arrays, and the
 * shape of those arrays is what the plan needs recorded. The content is far
 * too large to keep: the diff of one pull request is measured in kilobytes of
 * patch text, and the shape answers the question the plan asks — which fields
 * a client has to read, and which of them are absent for a binary file.
 */
export function summarizeArrayPayload(value: unknown): ArrayShape {
  if (!Array.isArray(value)) {
    return { entries: 0, keys: [], sample: '' };
  }

  const keys = new Set<string>();
  for (const entry of value.slice(0, SAMPLE_ENTRIES)) {
    if (!isRecord(entry)) continue;
    for (const key of Object.keys(entry)) keys.add(key);
  }

  const first = value[0];
  return {
    entries: value.length,
    keys: [...keys].sort(),
    sample: first === undefined ? '' : truncate(safeStringify(first, 2)),
  };
}
