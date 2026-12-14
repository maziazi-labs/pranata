import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  detectRequirementDrift,
  driftedCriteria,
  REASON_DRIFT_COMMENT_UNPLACED,
  REASON_DRIFT_CRITERIA_TIME_UNKNOWN,
  REASON_DRIFT_CRITERIA_UNPLACED,
  REASON_DRIFT_NO_CUTOFF,
  REASON_DRIFT_NO_CRITERIA,
} from './requirementDrift';
import type { RequirementDriftInput } from './requirementDrift';

/**
 * The fixture of a ticket that drifted after its pull request was opened.
 */
interface TicketFixture {
  issueKey: string;
  prCreatedAt: string;
  criteria: {
    current: string[];
    atOpen: string[] | null;
    changedAt: string | null;
  };
  comments: { author: string; body: string; createdAt: string | null }[];
}

/**
 * Reads the fixture of the drifted ticket.
 *
 * A fixture is a boundary like any other: it arrives from outside the code
 * under test, and a fixture that changed its shape should fail the test
 * rather than be read as an empty payload.
 *
 * @returns the ticket, as the fixture holds it
 */
function readTicketFixture(): TicketFixture {
  const raw: unknown = JSON.parse(
    readFileSync(new URL('./__fixtures__/jira-ticket-with-drift.json', import.meta.url), 'utf8'),
  );
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('The fixture does not hold a ticket.');
  }
  return raw as TicketFixture;
}

/**
 * The input of the detector, built from the fixture.
 *
 * @param overrides the parts of the input the test changes
 * @returns the input
 */
function inputOf(overrides: Partial<RequirementDriftInput> = {}): RequirementDriftInput {
  const fixture = readTicketFixture();
  return {
    issueKey: fixture.issueKey,
    prCreatedAt: fixture.prCreatedAt,
    criteria: fixture.criteria,
    comments: fixture.comments,
    ...overrides,
  };
}

describe('detectRequirementDrift', () => {
  it('says what changed after the pull request was opened', () => {
    const result = detectRequirementDrift(inputOf());

    expect(result.notices.map((notice) => notice.kind)).toEqual([
      'comment-added',
      'criteria-changed',
    ]);
    expect(result.degraded).toEqual([]);
  });

  it('grounds every notice in the moment the platform reported', () => {
    const result = detectRequirementDrift(inputOf());

    const comment = result.notices.find((notice) => notice.kind === 'comment-added');
    expect(comment?.at).toBe('2026-12-01T11:05:00.000Z');
    const criteria = result.notices.find((notice) => notice.kind === 'criteria-changed');
    expect(criteria?.at).toBe('2026-12-01T11:02:00.000Z');
  });

  it('says nothing about a comment that was written before the pull request was opened', () => {
    const result = detectRequirementDrift(inputOf());

    const comments = result.notices.filter((notice) => notice.kind === 'comment-added');
    expect(comments).toHaveLength(1);
    expect(comments[0]?.summary).toContain('Rani');
  });

  it('does not call a changed ticket drift when the criteria read the same', () => {
    const fixture = readTicketFixture();
    const result = detectRequirementDrift(
      inputOf({ criteria: { ...fixture.criteria, atOpen: fixture.criteria.current } }),
    );

    expect(result.notices.map((notice) => notice.kind)).toEqual(['comment-added']);
    expect(result.degraded).toEqual([]);
  });

  it('does not call the criteria drift when the ticket was changed before the pull request was opened', () => {
    const fixture = readTicketFixture();
    const result = detectRequirementDrift(
      inputOf({
        criteria: { ...fixture.criteria, changedAt: '2026-11-30T08:00:00.000Z' },
      }),
    );

    expect(result.notices.map((notice) => notice.kind)).toEqual(['comment-added']);
    expect(result.degraded).toEqual([]);
  });

  it('says unknown when the moment the pull request was opened is not known', () => {
    const result = detectRequirementDrift(inputOf({ prCreatedAt: null }));

    expect(result.notices).toEqual([]);
    expect(result.degraded).toEqual([{ status: 'unknown', reason: REASON_DRIFT_NO_CUTOFF }]);
  });

  it('says unknown when a comment cannot be placed', () => {
    const result = detectRequirementDrift(
      inputOf({
        comments: [{ author: 'Rani', body: 'A comment without a moment.', createdAt: null }],
      }),
    );

    expect(result.notices.map((notice) => notice.kind)).toEqual(['criteria-changed']);
    expect(result.degraded).toEqual([
      { status: 'unknown', reason: REASON_DRIFT_COMMENT_UNPLACED },
    ]);
  });

  it('says unknown when the criteria changed and the snapshot at the cutoff is not known', () => {
    const fixture = readTicketFixture();
    const result = detectRequirementDrift(
      inputOf({ criteria: { ...fixture.criteria, atOpen: null } }),
    );

    expect(result.notices.map((notice) => notice.kind)).toEqual(['comment-added']);
    expect(result.degraded).toEqual([
      { status: 'unknown', reason: REASON_DRIFT_CRITERIA_UNPLACED },
    ]);
  });

  it('says unknown when the moment the ticket was changed is not known', () => {
    const fixture = readTicketFixture();
    const result = detectRequirementDrift(
      inputOf({ criteria: { ...fixture.criteria, changedAt: null } }),
    );

    expect(result.notices.map((notice) => notice.kind)).toEqual(['comment-added']);
    expect(result.degraded).toEqual([
      { status: 'unknown', reason: REASON_DRIFT_CRITERIA_TIME_UNKNOWN },
    ]);
  });

  it('says unknown when the acceptance criteria could not be read', () => {
    const result = detectRequirementDrift(inputOf({ criteria: null }));

    expect(result.degraded).toEqual([{ status: 'unknown', reason: REASON_DRIFT_NO_CRITERIA }]);
  });

  it('never holds a merge: the notices carry no field that could', () => {
    const result = detectRequirementDrift(inputOf());

    for (const notice of result.notices) {
      expect(Object.keys(notice).sort()).toEqual(['at', 'issueKey', 'kind', 'summary']);
    }
  });
});

describe('the criteria that drifted', () => {
  it('names the criteria the ticket holds now and did not hold then', () => {
    expect(
      driftedCriteria(
        ['The gate holds a merge', 'The gate records the hold'],
        ['The gate holds a merge'],
      ),
    ).toEqual(['The gate records the hold']);
  });

  it('says nothing when the criteria read the same', () => {
    expect(
      driftedCriteria(['The gate holds a merge'], ['The gate holds a merge']),
    ).toEqual([]);
  });

  it('does not read a retyped criterion as a drift', () => {
    expect(
      driftedCriteria(['  The gate holds a merge  '], ['The gate holds a merge']),
    ).toEqual([]);
  });

  it('drops a criterion that is only whitespace', () => {
    expect(driftedCriteria(['   '], [])).toEqual([]);
  });
});
