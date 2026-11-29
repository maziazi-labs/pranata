import { describe, expect, it } from 'vitest';
import { unwrapUuid, wrapUuid } from './uuid';

describe('uuid helpers', () => {
  const raw = '12345678-1234-1234-1234-1234567890ab';

  it('unwraps Bitbucket curly-braced UUIDs', () => {
    expect(unwrapUuid(`{${raw}}`)).toBe(raw);
    expect(unwrapUuid(raw)).toBe(raw);
  });

  it('wraps bare UUIDs without double-wrapping', () => {
    expect(wrapUuid(raw)).toBe(`{${raw}}`);
    expect(wrapUuid(`{${raw}}`)).toBe(`{${raw}}`);
  });
});
