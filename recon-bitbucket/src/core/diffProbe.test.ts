import { describe, expect, it } from 'vitest';

import { summarizeArrayPayload } from './diffProbe';

describe('summarizeArrayPayload', () => {
  it('records nothing for a body that is not an array', () => {
    expect(summarizeArrayPayload({ status: 'modified' })).toEqual({
      entries: 0,
      keys: [],
      sample: '',
    });
    expect(summarizeArrayPayload(null)).toEqual({ entries: 0, keys: [], sample: '' });
  });

  it('counts the entries of an array', () => {
    const shape = summarizeArrayPayload([{ status: 'modified' }, { status: 'added' }]);
    expect(shape.entries).toBe(2);
  });

  it('collects the keys of the entries', () => {
    const shape = summarizeArrayPayload([{ status: 'modified', old: { path: 'a' } }]);
    expect(shape.keys).toEqual(['old', 'status']);
  });

  it('collects the keys of the first entries only', () => {
    const entries = [
      { status: 'modified' },
      { status: 'added', new: { path: 'b' } },
      { status: 'removed' },
      { status: 'modified' },
      { status: 'added' },
      { status: 'removed', hidden: true },
    ];
    expect(summarizeArrayPayload(entries).keys).toEqual(['new', 'status']);
  });

  it('keeps the first entry as the sample', () => {
    const shape = summarizeArrayPayload([{ status: 'modified', new: { path: 'src/a.js' } }]);
    expect(shape.sample).toContain('src/a.js');
  });

  it('truncates a sample that would not fit on the page', () => {
    const shape = summarizeArrayPayload([{ diff: 'x'.repeat(5000) }]);
    expect(shape.sample.length).toBeLessThan(2000);
    expect(shape.sample).toContain('chars]');
  });

  it('says nothing about an empty array', () => {
    expect(summarizeArrayPayload([])).toEqual({ entries: 0, keys: [], sample: '' });
  });
});
