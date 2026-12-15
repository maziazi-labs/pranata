import { describe, expect, it } from 'vitest';

import {
  isLeadModalAction,
  isLeadModalStage,
  LEAD_ACTION_CANCEL,
  LEAD_ACTION_CONFIRM,
  LEAD_ACTION_FIELD,
  LEAD_ACTION_GENERATE_GUIDE,
  LEAD_ACTION_PROPOSE_FIX,
  LEAD_ACTION_PROPOSE_SPLIT,
  LEAD_ACTION_SAVE_DRAFT,
  LEAD_BUTTON_CANCEL,
  LEAD_BUTTON_CONFIRM,
  LEAD_BUTTON_PROPOSE_FIX,
  LEAD_BUTTON_PROPOSE_SPLIT,
  LEAD_BUTTON_SAVE_DRAFT,
  LEAD_MODAL_ACTIONS,
  LEAD_MODAL_WRITE_ACTIONS,
  leadModalButtonLabel,
  leadModalButtons,
  leadModalDefinitionOf,
  leadModalHeadline,
  leadModalLinesToText,
  leadModalTextToLines,
  readLeadAction,
  readLeadIntent,
  readLeadLines,
  readLeadOwner,
  readLeadProposalId,
  REASON_MODAL_HEADLINE_DONE,
  REASON_MODAL_HEADLINE_DRAFT,
  REASON_MODAL_HEADLINE_READING,
} from './decideModal';

describe('the actions of the modal', () => {
  it('holds a closed set of them', () => {
    expect(LEAD_MODAL_ACTIONS).toEqual([
      'propose-split',
      'propose-fix',
      'save-draft',
      'confirm',
      'cancel',
      'generate-guide',
    ]);
  });

  it('knows which of them writes', () => {
    // The confirmation writes outside the modal, and so does the press that
    // writes the reading guide: a proposal, a saved draft and a cancel write
    // nothing, and the store gives a scope for the two that write.
    expect(LEAD_MODAL_WRITE_ACTIONS).toEqual([LEAD_ACTION_CONFIRM, LEAD_ACTION_GENERATE_GUIDE]);
  });

  it('answers whether an action is one of its own', () => {
    expect(isLeadModalAction(LEAD_ACTION_CONFIRM)).toBe(true);
    expect(isLeadModalAction('runCheck')).toBe(false);
    expect(isLeadModalAction('')).toBe(false);
  });

  it('names the definition of the server for every action', () => {
    expect(leadModalDefinitionOf(LEAD_ACTION_PROPOSE_SPLIT)).toBe('proposeLeadAction');
    expect(leadModalDefinitionOf(LEAD_ACTION_PROPOSE_FIX)).toBe('proposeLeadAction');
    expect(leadModalDefinitionOf(LEAD_ACTION_SAVE_DRAFT)).toBe('saveLeadDraft');
    expect(leadModalDefinitionOf(LEAD_ACTION_CANCEL)).toBe('cancelLeadModal');
    expect(leadModalDefinitionOf(LEAD_ACTION_CONFIRM)).toBe('confirmLeadAction');
    expect(leadModalDefinitionOf(LEAD_ACTION_GENERATE_GUIDE)).toBe('generateReadingGuide');
  });

  it('names no definition for an action that is not its own', () => {
    expect(leadModalDefinitionOf('runCheck')).toBeNull();
    expect(leadModalDefinitionOf('')).toBeNull();
  });

  it('holds the buttons of each stage', () => {
    expect(leadModalButtons('reading')).toEqual([
      LEAD_ACTION_PROPOSE_SPLIT,
      LEAD_ACTION_PROPOSE_FIX,
    ]);
    expect(leadModalButtons('draft')).toEqual([
      LEAD_ACTION_SAVE_DRAFT,
      LEAD_ACTION_CONFIRM,
      LEAD_ACTION_CANCEL,
    ]);
    expect(leadModalButtons('done')).toEqual([]);
  });

  it('labels every button of the modal', () => {
    expect(leadModalButtonLabel(LEAD_ACTION_PROPOSE_SPLIT)).toBe(LEAD_BUTTON_PROPOSE_SPLIT);
    expect(leadModalButtonLabel(LEAD_ACTION_PROPOSE_FIX)).toBe(LEAD_BUTTON_PROPOSE_FIX);
    expect(leadModalButtonLabel(LEAD_ACTION_SAVE_DRAFT)).toBe(LEAD_BUTTON_SAVE_DRAFT);
    expect(leadModalButtonLabel(LEAD_ACTION_CONFIRM)).toBe(LEAD_BUTTON_CONFIRM);
    expect(leadModalButtonLabel(LEAD_ACTION_CANCEL)).toBe(LEAD_BUTTON_CANCEL);
    expect(leadModalButtonLabel('runCheck')).toBeNull();
  });

  it('names the two decisions as the naming document names them', () => {
    expect(LEAD_BUTTON_PROPOSE_SPLIT).toBe('Approve & split the rest');
    expect(LEAD_BUTTON_PROPOSE_FIX).toBe('Send back with fix plan');
  });
});

describe('the stages of the modal', () => {
  it('knows which values are a stage', () => {
    expect(isLeadModalStage('reading')).toBe(true);
    expect(isLeadModalStage('draft')).toBe(true);
    expect(isLeadModalStage('done')).toBe(true);
    expect(isLeadModalStage('proposing')).toBe(false);
    expect(isLeadModalStage(null)).toBe(false);
  });

  it('opens with a sentence of its own in every stage', () => {
    expect(leadModalHeadline('reading')).toBe(REASON_MODAL_HEADLINE_READING);
    expect(leadModalHeadline('draft')).toBe(REASON_MODAL_HEADLINE_DRAFT);
    expect(leadModalHeadline('done')).toBe(REASON_MODAL_HEADLINE_DONE);
  });
});

describe('reading the payload of the page', () => {
  it('reads the action that was pressed', () => {
    expect(readLeadAction({ [LEAD_ACTION_FIELD]: 'confirm' })).toBe('confirm');
    expect(readLeadAction({})).toBeNull();
    expect(readLeadAction({ [LEAD_ACTION_FIELD]: '' })).toBeNull();
    expect(readLeadAction({ [LEAD_ACTION_FIELD]: 42 })).toBeNull();
    expect(readLeadAction('the payload')).toBeNull();
  });

  it('tells an untouched draft from an emptied one', () => {
    // The absent list means that the Lead did not touch the draft, and the
    // empty one means that the Lead emptied it: the two are not the same,
    // and the module needs to tell them apart.
    expect(readLeadLines({})).toBeNull();
    expect(readLeadLines({ lines: [] })).toEqual([]);
    expect(readLeadLines({ lines: ['one', 'two'] })).toEqual(['one', 'two']);
  });

  it('refuses a list that the page did not write', () => {
    expect(readLeadLines({ lines: ['one', 2] })).toBeNull();
    expect(readLeadLines({ lines: 'one' })).toBeNull();
    expect(readLeadLines(null)).toBeNull();
  });

  it('reads the owner the Lead named', () => {
    expect(readLeadOwner({ owner: 'Rani' })).toBe('Rani');
    expect(readLeadOwner({ owner: '  Rani  ' })).toBe('Rani');
    expect(readLeadOwner({ owner: '   ' })).toBeNull();
    expect(readLeadOwner({ owner: 42 })).toBeNull();
    expect(readLeadOwner({})).toBeNull();
  });

  it('reads the decision of the Lead', () => {
    expect(readLeadIntent({ intent: 'split' })).toBe('split');
    expect(readLeadIntent({ intent: 'fix' })).toBe('fix');
    expect(readLeadIntent({ intent: 'approve' })).toBeNull();
    expect(readLeadIntent({})).toBeNull();
  });

  it('reads the digest of the plan the Lead read', () => {
    expect(readLeadProposalId({ proposalId: 'abc' })).toBe('abc');
    expect(readLeadProposalId({ proposalId: '' })).toBeNull();
    expect(readLeadProposalId({})).toBeNull();
  });
});

describe('the lines of a draft', () => {
  it('shows the lines as one field holds them', () => {
    expect(leadModalLinesToText(['one', 'two'])).toBe('one\ntwo');
    expect(leadModalLinesToText([])).toBe('');
  });

  it('reads the lines back out of the field', () => {
    expect(leadModalTextToLines('one\ntwo')).toEqual(['one', 'two']);
    expect(leadModalTextToLines('one\n\ntwo')).toEqual(['one', 'two']);
  });

  it('keeps no line that is only spaces', () => {
    expect(leadModalTextToLines('one\n   \ntwo')).toEqual(['one', 'two']);
    expect(leadModalTextToLines('   ')).toEqual([]);
  });
});
