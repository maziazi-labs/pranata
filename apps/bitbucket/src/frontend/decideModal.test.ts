import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The page of the Decide modal.
 *
 * The page is a React component, and this repository does not render React
 * in a test — so the page is held by **reading it**, the way the page of the
 * panel is held. What is held here is what a person would break by
 * accident: the page asks the server once on mount, it renders the buttons
 * the core names for the stage it is in, the draft is editable, and a press
 * that is in flight disables the buttons.
 */

const source = readFileSync(new URL('./decideModal.tsx', import.meta.url), 'utf8');

describe('the page of the modal', () => {
  it('asks the server once, on mount', () => {
    // The page asks the server **always**, even when it could not read its
    // own context: the server names the pull request from its own context.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    expect(load).toContain('askModal(');
    expect(source.match(/askModal\(/g)).toHaveLength(1);
    // And it asks for the target before it asks: the words of the page are
    // the fallback of the server's path.
    expect(load.indexOf('readPanelPayload()')).toBeLessThan(load.indexOf('askModal('));
  });

  it('renders the buttons the core names for the stage', () => {
    // The page holds no button of its own: the buttons of each stage and
    // the label of each of them are the core's, and the page renders what
    // the server says the stage is. One element renders them all, so a
    // button that the core does not name cannot reach the screen.
    expect(source).toContain('leadModalButtons(stage)');
    expect(source).toContain('leadModalButtonLabel(action)');
    expect(source).toContain('buttons.map((action) =>');
  });

  it('offers the button of the reading guide the core names', () => {
    // The guide is the one output that costs a credit, so the button that
    // writes it is the core's own: the core says which action writes it,
    // and the page renders that one.
    expect(source).toContain('leadModalGuideAction(view)');
    expect(source).toContain('leadModalButtonLabel(guideAction)');
    expect(source.match(/<Button/g)).toHaveLength(2);
  });

  it('offers the button of the guide only while the Lead reads', () => {
    // The guide is what the Lead reads **before** they decide. A press at
    // the `draft` stage answers with a view that holds no draft, and the
    // Lead's draft — and the words they wrote — would be gone.
    expect(source).toContain("guideAction !== null && stage === 'reading'");
  });

  it('says that there is no drift when there is none', () => {
    // A drift that was read and holds no notice is a clean answer, and the
    // Lead is told so: the absence of a notice and the absence of a drift
    // are not the same thing, and the modal says which one it is.
    expect(source).toContain('view.drift.read &&');
    expect(source).toContain('REASON_MODAL_NO_DRIFT');
  });

  it('asks the server for the definition of the action', () => {
    // The page does not know what a proposal is called on the server: the
    // core names the definition of every action, and the page asks for the
    // one of the action it pressed.
    expect(source).toContain('askLeadModal(action, target, sentDraft(action, draft, draftText))');
    expect(source.match(/askLeadModal\(/g)).toHaveLength(1);
  });

  it('keeps the text of the draft as the Lead writes it', () => {
    // A space between two words and a line break between two entries are
    // the Lead's while they write: the lines of the draft are made of the
    // text when the draft is saved or confirmed, and not before.
    expect(source).toContain('const [draftText, setDraftText] = React.useState<string | null>(null);');
    expect(source).toContain('setDraftText(text);');
    expect(source).toContain('leadModalTextToLines(text)');
  });

  it('holds the draft of the Lead in two fields', () => {
    // The lines and the owner are the editable part of the draft, and both
    // travel to the server as the fields of the plan.
    expect(source).toContain('<TextArea');
    expect(source).toContain('<Textfield');
    expect(source).toContain('leadModalLinesToText(lines)');
    expect(source).toContain('editLines(textOf(event.target.value))');
    expect(source).toContain('editOwner(textOf(event.target.value))');
  });
  it('holds the buttons disabled while a press is in flight', () => {
    const button = source.slice(source.indexOf('<Button'), source.indexOf('</Button>'));

    expect(source).toContain('const isIdle = !running;');
    expect(button).toContain('isDisabled={!isIdle}');
  });

  it('ends every press, the failed one too', () => {
    const press = source.slice(source.indexOf('const press'), source.indexOf('const editLines'));

    expect(press).toContain('setRunning(true);');
    expect(press).toContain('setRunning(false);');
    // The run ends after the whole branch: a press that brought nothing
    // ends the run as well.
    const otherwise = press.indexOf('} else {');
    const end = press.indexOf('setRunning(false);');
    expect(otherwise).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(otherwise);
    expect(press.slice(otherwise, end)).not.toContain('setRunning');
  });

  it('clears the sentence of the last failure when a person presses again', () => {
    const press = source.slice(source.indexOf('const press'), source.indexOf('const editLines'));

    expect(press).toContain('setFailure(null);');
    expect(press.indexOf('setFailure(null);')).toBeLessThan(press.indexOf('askLeadModal('));
  });

  it('writes nothing when the modal is closed', () => {
    // The modal may be closed while it is asking and while a press is in
    // flight: an answer that comes back then has nobody to show it to.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    const press = source.slice(source.indexOf('const press'), source.indexOf('const editLines'));

    expect(source).toContain('const alive = React.useRef(true);');
    expect(load).toContain('alive.current = true;');
    expect(load).toContain('alive.current = false;');
    expect(load).toContain('if (!alive.current) return;');
    expect(press).toContain('if (!alive.current) return;');
  });

  it('has no catch of its own', () => {
    // The reader of the context never throws, and the bridge is asked
    // through an ask that holds the failure: a catch that could never be
    // reached would be held by a test that could never reach it.
    expect(source).not.toContain('catch {');
    expect(source).not.toContain('catch (');
  });

  it('shows a guide that is unknown as a sentence of its own', () => {
    // A guide that was never written is `unknown`, and the modal says so
    // instead of showing an empty list of files.
    expect(source).toContain("view.guide.kind === 'known'");
    expect(source).toContain('<SectionMessage appearance="information">{view.guide.reason}</SectionMessage>');
  });

  it('shows the drift of the ticket', () => {
    expect(source).toContain('view.drift.reason !== null &&');
    expect(source).toContain('view.drift.notices.map((notice, index)');
    expect(source).toContain('{notice.summary}');
  });

  it('shows what the check found', () => {
    expect(source).toMatch(/view\.failures\.map\(\(finding, index\)/);
    expect(source).toContain('{finding}');
  });

  it('shows the draft and the comment that will be posted', () => {
    // The comment is part of the draft: what the Lead reads on the second
    // click is exactly what will be posted.
    expect(source).toContain('view.draft !== null &&');
    expect(source).toContain('view.draft.title !== null &&');
    expect(source).toContain('{view.draft.comment}');
  });

  it('shows the sentence the server said', () => {
    expect(source).toContain('view.sentence !== null &&');
    expect(source).toContain('{view.sentence}');
  });
});
