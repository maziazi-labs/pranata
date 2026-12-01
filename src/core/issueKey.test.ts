import { describe, expect, it } from 'vitest';

import { issueKeyIn } from './issueKey';

describe('the ticket a pull request is about', () => {
  it('reads the ticket out of the title', () => {
    expect(issueKeyIn('PROJ-114 export the invoice timezone')).toBe('PROJ-114');
  });

  it('reads the ticket out of the branch when the title names none', () => {
    expect(issueKeyIn('Export the invoice timezone', 'feature/PROJ-114-export')).toBe('PROJ-114');
  });

  it('reads the ticket out of the description when nothing else names one', () => {
    expect(issueKeyIn('Export the invoice', 'feature/export', 'Closes PROJ-114.')).toBe(
      'PROJ-114',
    );
  });

  it('takes the title over the branch and over the description', () => {
    expect(issueKeyIn('PROJ-1 from the title', 'feature/PROJ-2-branch', 'PROJ-3 in the text')).toBe(
      'PROJ-1',
    );
  });

  it('finds nothing when no text names a ticket', () => {
    expect(issueKeyIn('Export the invoice timezone', 'feature/export', '')).toBeNull();
  });

  it('finds nothing when a text is not a text at all', () => {
    expect(issueKeyIn(null, undefined, 'Export the invoice')).toBeNull();
  });

  it('does not read a key that is part of a longer word', () => {
    expect(issueKeyIn('SOME-FEATURE-12 is not a ticket')).toBeNull();
  });

  it('reads a key that ends the text', () => {
    expect(issueKeyIn('Closes PROJ-114')).toBe('PROJ-114');
  });

  it('does not read a lowercase word as a ticket', () => {
    expect(issueKeyIn('proj-114 is not a ticket')).toBeNull();
  });
});
