import { describe, expect, it } from 'vitest';

import { readModalView } from './decideAnswer';

/** A view of the modal, as the server answers with. */
const view = {
  stage: 'draft',
  status: 'READY_FOR_LEAD',
  headline: 'Here is the draft. Read it, change it, or confirm it.',
  guide: {
    kind: 'known',
    summary: 'Read the gate first.',
    entries: [{ path: 'src/gate.ts', lookFor: 'the hold', question: 'Does it hold?' }],
  },
  drift: {
    notices: [{ kind: 'comment-added', summary: 'A comment on PROJ-114 was written.' }],
    reason: null,
  },
  failures: ['The missing test evidence'],
  draft: {
    intent: 'split',
    title: 'Follow-up: the gate holds a merge',
    lines: ['The gate holds a merge'],
    suggestedOwner: 'Rani',
    comment: '**Approved, and the rest of the work is proposed below.**',
    proposalId: 'the-digest-of-the-plan',
  },
  sentence: null,
};

describe('the answer of the modal', () => {
  it('reads the view the server answered with', () => {
    const read = readModalView(view);

    expect(read?.stage).toBe('draft');
    expect(read?.status).toBe('READY_FOR_LEAD');
    expect(read?.guide.kind).toBe('known');
    expect(read?.draft?.lines).toEqual(['The gate holds a merge']);
  });

  it('reads the answer out of the envelope of the platform', () => {
    const read = readModalView({ body: view });

    expect(read?.stage).toBe('draft');
  });

  it('reads a guide that is unknown', () => {
    const read = readModalView({
      ...view,
      guide: { kind: 'unknown', reason: 'No reading guide yet.' },
    });

    expect(read?.guide.kind).toBe('unknown');
  });

  it('reads a modal that has no draft', () => {
    const read = readModalView({ ...view, draft: null });

    expect(read?.draft).toBeNull();
  });

  it('refuses an answer that is not one', () => {
    expect(readModalView(null)).toBeNull();
    expect(readModalView('the answer')).toBeNull();
    expect(readModalView({ body: 'the answer' })).toBeNull();
  });

  it('refuses a view that is half-formed', () => {
    // A stage the modal does not know, a headline that says nothing and a
    // failure that is not a sentence: each of them would throw inside the
    // render, and a page that throws shows nothing at all.
    expect(readModalView({ ...view, stage: 'proposing' })).toBeNull();
    expect(readModalView({ ...view, headline: '  ' })).toBeNull();
    expect(readModalView({ ...view, failures: [''] })).toBeNull();
    expect(readModalView({ ...view, status: 'HELD' })).toBeNull();
  });

  it('refuses a draft that is half-formed', () => {
    expect(readModalView({ ...view, draft: { ...view.draft, intent: 'approve' } })).toBeNull();
    expect(readModalView({ ...view, draft: { ...view.draft, proposalId: '' } })).toBeNull();
    expect(readModalView({ ...view, draft: { ...view.draft, lines: ['ok', 2] } })).toBeNull();
  });
});
