import { describe, expect, it } from 'vitest';

import { formatTrailEnvelope, findTrailEnvelopes, parseTrailEnvelope } from './traceEnvelope';
import type { TrailEnvelope } from './traceEnvelope';

/**
 * The trail of a pull request, as the pull request app writes it down.
 */
const trail: TrailEnvelope = {
  prKey: 'repo-uuid-1:42',
  authorId: 'account-author',
  approverId: 'account-approver',
  jiraKeys: ['PROJ-114', 'PROJ-115'],
  mergedAt: '2026-12-01T10:00:00.000Z',
  title: 'The export writes one file per invoice',
  files: ['src/export/report.ts', 'src/export/index.ts'],
};

describe('the trail of a pull request', () => {
  it('is read back as it was written', () => {
    expect(parseTrailEnvelope(formatTrailEnvelope(trail))).toEqual(trail);
  });

  it('is read back as it was written when it names nobody', () => {
    const bare: TrailEnvelope = {
      ...trail,
      authorId: '',
      approverId: null,
      jiraKeys: [],
      files: [],
    };

    expect(parseTrailEnvelope(formatTrailEnvelope(bare))).toEqual(bare);
  });

  it('is found in a longer text', () => {
    const text = [
      'It happens in the export.',
      '',
      formatTrailEnvelope(trail),
      '',
      'Thanks for looking.',
    ].join('\n');

    expect(parseTrailEnvelope(text)).toEqual(trail);
  });

  it('is nothing when the text carries no trail', () => {
    expect(parseTrailEnvelope('The export writes one file per invoice.')).toBeNull();
    expect(parseTrailEnvelope('')).toBeNull();
    expect(parseTrailEnvelope(null)).toBeNull();
    expect(parseTrailEnvelope(undefined)).toBeNull();
  });

  it('is nothing when the envelope is malformed', () => {
    // No pull request, no moment: there is no trail to read.
    expect(parseTrailEnvelope('<!-- pranata:trail:v1 -->')).toBeNull();
    expect(
      parseTrailEnvelope('<!-- pranata:trail:v1 pr=repo-uuid-1:42 merged=whenever -->'),
    ).toBeNull();
  });

  it('is nothing when the envelope was cut in half', () => {
    // The closing tag is missing: the facts of a pull request that was cut
    // in half are not known either.
    const cut = formatTrailEnvelope(trail).replace('<!-- /pranata:trail -->', '');

    expect(parseTrailEnvelope(cut)).toBeNull();
  });

  it('is written so that a person can read it', () => {
    const text = formatTrailEnvelope(trail);

    expect(text).toContain('pranata:trail:v1');
    expect(text).toContain('The export writes one file per invoice');
    expect(text).toContain('src/export/report.ts');
    expect(text).toContain('PROJ-114');
  });

  it('is found in a description and in a comment', () => {
    const description = `It happens in the export.\n\n${formatTrailEnvelope(trail)}`;
    const comment = `The trail of the pull request that wrote it:\n\n${formatTrailEnvelope(trail)}`;

    expect(parseTrailEnvelope(description)).toEqual(trail);
    expect(parseTrailEnvelope(comment)).toEqual(trail);
  });

  it('is found when a text carries more than one of them', () => {
    const other: TrailEnvelope = { ...trail, prKey: 'repo-uuid-1:43', title: 'Another one' };
    const text = `${formatTrailEnvelope(trail)}\n${formatTrailEnvelope(other)}`;

    expect(findTrailEnvelopes(text)).toEqual([trail, other]);
  });
});
