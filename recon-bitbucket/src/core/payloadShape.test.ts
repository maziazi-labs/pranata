import { describe, expect, it } from 'vitest';

import { summarizePayload } from './payloadShape';

describe('summarizePayload', () => {
  it('records a list body as a list', () => {
    const summary = summarizePayload(JSON.stringify([{ status: 'modified' }, { status: 'added' }]));
    expect(summary.kind).toBe('array');
    expect(summary.entries).toBe(2);
    expect(summary.entriesFrom).toBe('body');
    expect(summary.keys).toEqual(['status']);
  });

  it('records the key set of every entry it inspected, not only their union', () => {
    const summary = summarizePayload(
      JSON.stringify([
        { status: 'modified', diff: 'patch' },
        { status: 'modified' },
      ]),
    );
    expect(summary.keys).toEqual(['diff', 'status']);
    expect(summary.entryKeys).toEqual([['diff', 'status'], ['status']]);
  });

  it('inspects the first entries only', () => {
    const entries = Array.from({ length: 8 }, (_, index) => ({ status: 'modified', index }));
    const summary = summarizePayload(JSON.stringify(entries));
    expect(summary.entries).toBe(8);
    expect(summary.entryKeys).toHaveLength(5);
    expect(summary.entryKeys?.[4]).toEqual(['index', 'status']);
  });

  it('records a paginated body as an object and reads the list it carries', () => {
    const summary = summarizePayload(
      JSON.stringify({
        pagelen: 500,
        size: 3,
        values: [
          { type: 'diffstat', status: 'modified', lines_added: 2 },
          { type: 'diffstat', status: 'added' },
        ],
      }),
    );
    expect(summary.kind).toBe('object');
    expect(summary.entries).toBe(2);
    expect(summary.entriesFrom).toBe('values');
    expect(summary.keys).toEqual(['lines_added', 'status', 'type']);
    expect(summary.envelopeKeys).toEqual(['pagelen', 'size', 'values']);
  });

  it('records a plain object by its top-level keys', () => {
    const summary = summarizePayload(JSON.stringify({ type: 'error', error: { message: 'nope' } }));
    expect(summary.kind).toBe('object');
    expect(summary.keys).toEqual(['error', 'type']);
    expect(summary.entries).toBeUndefined();
    expect(summary.entriesFrom).toBeUndefined();
  });

  it('records a body that is not JSON as text', () => {
    const summary = summarizePayload('not json at all');
    expect(summary.kind).toBe('text');
    expect(summary.keys).toEqual([]);
    expect(summary.entries).toBeUndefined();
    expect(summary.sample).toContain('not json at all');
  });

  it('tells a body that is null apart from one that is not JSON', () => {
    expect(summarizePayload('null').kind).toBe('scalar');
    expect(summarizePayload('nonsense').kind).toBe('text');
  });

  it('keeps the header lines of a raw diff and counts the content it drops', () => {
    const diff = [
      'diff --git a/src/a.js b/src/a.js',
      'index 1111111..2222222 100644',
      '--- a/src/a.js',
      '+++ b/src/a.js',
      '@@ -1,3 +1,4 @@',
      ' const kept = true;',
      '-const removed = true;',
      '+const added = true;',
    ].join('\n');

    const summary = summarizePayload(diff);
    expect(summary.kind).toBe('text');
    expect(summary.sample).toContain('diff --git a/src/a.js b/src/a.js');
    expect(summary.sample).toContain('@@ -1,3 +1,4 @@');
    expect(summary.sample).not.toContain('const removed = true;');
    expect(summary.sample).toContain('3 content lines omitted');
  });

  it('counts a long string instead of keeping it', () => {
    const summary = summarizePayload(JSON.stringify([{ diff: 'x'.repeat(5000), status: 'modified' }]));
    expect(summary.sample).toContain('…5000 chars…');
    expect(summary.sample).not.toContain('xxxx');
  });

  it('keeps the field names of an entry whose value is long', () => {
    const summary = summarizePayload(
      JSON.stringify([{ diff: 'x'.repeat(4000), status: 'modified', new: { path: 'src/a.js' } }]),
    );
    expect(summary.sample).toContain('status');
    expect(summary.sample).toContain('src/a.js');
  });

  it('records an entry that is not an object as carrying no keys', () => {
    const summary = summarizePayload(JSON.stringify(['x', 'y']));
    expect(summary.kind).toBe('array');
    expect(summary.entries).toBe(2);
    expect(summary.keys).toEqual([]);
    expect(summary.entryKeys).toEqual([[], []]);
  });

  it('records an empty list as a list with no entries', () => {
    const summary = summarizePayload('[]');
    expect(summary.kind).toBe('array');
    expect(summary.entries).toBe(0);
    expect(summary.sample).toBe('');
  });

  it('records an empty body as empty rather than as text', () => {
    expect(summarizePayload('').kind).toBe('empty');
    expect(summarizePayload('   ').kind).toBe('empty');
  });

  it('does not mistake a removed line for a file header', () => {
    const diff = [
      'diff --git a/src/a.js b/src/a.js',
      '--- a/src/a.js',
      '+++ b/src/a.js',
      '@@ -1,2 +1,2 @@',
      '--- this line was removed and begins with two dashes',
      '+added line',
    ].join('\n');

    const summary = summarizePayload(diff);
    expect(summary.sample).not.toContain('this line was removed');
    expect(summary.sample).toContain('2 content lines omitted');
  });

  it('keeps the counters when the header lines fill the sample', () => {
    const headers = Array.from({ length: 12 }, (_, index) => `diff --git a/file-${index}.js b/file-${index}.js`);
    const diff = [...headers, '@@ -1 +1 @@', '+a content line'].join('\n');

    const summary = summarizePayload(diff);
    expect(summary.sample).toContain('1 content line omitted');
  });

  it('says how many header lines it dropped', () => {
    const headers = Array.from({ length: 15 }, (_, index) => `diff --git a/file-${index}.js b/file-${index}.js`);
    const summary = summarizePayload(headers.join('\n'));
    expect(summary.sample).toContain('…3 more header lines…');
  });

  it('caps a sample that would be too long by dropping whole fields', () => {
    const wide: Record<string, unknown> = {};
    for (let index = 0; index < 300; index += 1) wide[`field_${index}`] = 'value';
    const summary = summarizePayload(JSON.stringify([wide]));

    expect(summary.sample.length).toBeLessThanOrEqual(1500);
    expect(summary.sample).toContain('more fields');

    // Every field name that survived is whole: none was cut in half.
    const kept = JSON.parse(summary.sample) as Record<string, unknown>;
    for (const key of Object.keys(kept)) {
      expect(key === '…more fields…' || /^field_\d+$/.test(key)).toBe(true);
    }
  });

  it('does not keep the patch of a body sent as one JSON string', () => {
    const diff = 'diff --git a/a.js b/a.js\n+secret content';
    const summary = summarizePayload(JSON.stringify(diff));
    expect(summary.kind).toBe('scalar');
    expect(summary.sample).not.toContain('secret content');
  });
});
