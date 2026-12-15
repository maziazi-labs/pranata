/**
 * The page of the Decide modal.
 *
 * The page shows what the server read and it does nothing else: it holds no
 * rule of its own, and it decides nothing. What a Lead reads here is what
 * the app knows, in the words the naming document fixes.
 *
 * The page is the **action** of the Decide module: the platform opens it in
 * a dialog of its own, over the pull request, and the Lead acts there. The
 * page does not open a dialog of its own — the platform's one is the dialog
 * the Lead is in.
 *
 * The buttons are not written out here either: the **core** holds the
 * buttons of each stage and the label of each of them, and the page renders
 * the buttons of the stage the server says the modal is in. A button that
 * the core does not name is not a button of the modal.
 *
 * The draft is **editable**: the Lead may change the lines of it and the
 * owner before confirming, and the changes travel to the server as the
 * **fields** of the plan — the text that will be posted is written by the
 * server, so that what the Lead confirms is what the server says.
 *
 * A change is a new draft: the Lead saves it, and the digest of the plan
 * changes with it. A confirmation that names a draft the server does not
 * agree with is refused by the server, and the page says so.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which pull request the modal was opened for.
 *
 * The page has no catch of its own: the asks hold a bridge that throws, and
 * the page is told that the answer did not come.
 */

import React from 'react';
import ForgeReconciler, {
  Button,
  Inline,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';

import type { LeadModalView } from '../../../../src/core/decideModal';
import {
  LEAD_ACTION_CONFIRM,
  LEAD_ACTION_SAVE_DRAFT,
  leadModalButtonLabel,
  leadModalButtons,
  leadModalGuideAction,
  leadModalLinesToText,
  leadModalTextToLines,
  REASON_MODAL_NO_DRIFT,
  REASON_MODAL_PRESS_FAILED,
} from '../../../../src/core/decideModal';
import type { PanelPayload } from '../../../../src/core/panelContext';
import { askLeadModal, askModal } from './decideAsk';
import type { LeadDraftState } from './decideAsk';
import { readPanelPayload } from './target';

/**
 * The page of the modal.
 */
const App = () => {
  const [view, setView] = React.useState<LeadModalView | null>(null);
  const [target, setTarget] = React.useState<PanelPayload | null>(null);
  const [draft, setDraft] = React.useState<LeadDraftState | null>(null);
  // The text of the draft as the Lead **writes** it: the spaces and the
  // line breaks are theirs while they write, and the lines of the draft are
  // made out of the text when the draft is saved or confirmed.
  const [draftText, setDraftText] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  // The modal may be closed while it is asking and while a press is in
  // flight: an answer that comes back then has nobody to show it to, and
  // the state it would write is nobody's.
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    const load = async (): Promise<void> => {
      // The context of the page is read through a reader that never throws,
      // and the server is asked through an ask that holds a bridge that
      // throws: the page is told that the answer did not come, and it does
      // not fall over with it.
      const read = await readPanelPayload();
      if (!alive.current) return;
      setTarget(read);
      // The page asks either way: the server names the pull request from
      // its own context, and a page that could not read its own context
      // still has something to ask.
      const loaded = await askModal(read);
      if (!alive.current) return;
      setView(loaded);
      setFailed(loaded === null);
    };
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Asks the server to do what the pressed button says.
   *
   * @param action the name of the action the button presses
   */
  const press = async (action: string): Promise<void> => {
    setRunning(true);
    // The sentence of the last failure is the press's own: a new press
    // replaces it.
    setFailure(null);
    const loaded = await askLeadModal(action, target, sentDraft(action, draft, draftText));
    // The modal may have been closed while the press was in flight: the
    // answer has nobody to show it to, and nothing is written.
    if (!alive.current) return;
    if (loaded === null) {
      // The press is not known to have happened, and the page says so.
      setFailure(REASON_MODAL_PRESS_FAILED);
    } else {
      setView(loaded);
      setDraft(draftStateOf(loaded));
      // The draft the server answered with is the one the Lead now reads:
      // the text they wrote belongs to the press that carried it.
      setDraftText(null);
    }
    setRunning(false);
  };

  /**
   * Changes the lines of the draft the Lead is holding.
   *
   * The text is kept **as it is written** — a space between two words and a
   * line break between two entries are the Lead's while they write. The
   * lines of the draft are made of the text when the draft is saved or
   * confirmed, and not before.
   *
   * @param text what the Lead wrote
   */
  const editLines = (text: string): void => {
    setDraftText(text);
  };

  /**
   * Changes the owner the Lead named.
   *
   * @param owner what the Lead wrote
   */
  const editOwner = (owner: string): void => {
    setDraft((current) => (current === null ? current : { ...current, owner }));
  };

  const stage = view?.stage ?? 'reading';
  const buttons = leadModalButtons(stage);
  const isIdle = !running;
  const lines = draft?.lines ?? view?.draft?.lines ?? [];
  const owner = draft?.owner ?? view?.draft?.suggestedOwner ?? '';
  // The button of the guide is the **one** the core names for the view: a
  // modal that shows a guide has nothing to write, and a button that would
  // write it again would spend a credit for the same answer.
  //
  // The button belongs to the **reading** stage: the guide is what the Lead
  // reads before they decide, and a press at the `draft` stage would answer
  // with a view that holds no draft — the Lead's draft, and the words they
  // wrote, would be gone.
  const guideAction = view === null ? null : leadModalGuideAction(view);
  const text = draftText ?? leadModalLinesToText(lines);

  return (
    <Stack space="space.200">
      {view === null ? (
        failed ? (
          <Text>{REASON_MODAL_PRESS_FAILED}</Text>
        ) : (
          <Spinner size="small" />
        )
      ) : (
        <>
          <Text>{view.headline}</Text>

          {view.guide.kind === 'known' ? (
            <Stack space="space.100">
              <Text>{view.guide.summary}</Text>
              {view.guide.entries.map((entry, index) => (
                <Stack key={`${index}-${entry.path}`} space="space.050">
                  <Text>{entry.path}</Text>
                  <Text>{entry.lookFor}</Text>
                  <Text>{entry.question}</Text>
                </Stack>
              ))}
            </Stack>
          ) : (
            <SectionMessage appearance="information">{view.guide.reason}</SectionMessage>
          )}

          {view.drift.reason !== null && (
            <SectionMessage appearance="information">{view.drift.reason}</SectionMessage>
          )}
          {view.drift.read && view.drift.reason === null && view.drift.notices.length === 0 && (
            <SectionMessage appearance="information">{REASON_MODAL_NO_DRIFT}</SectionMessage>
          )}
          {view.drift.notices.map((notice, index) => (
            <SectionMessage
              key={`${index}-${notice.summary}`}
              appearance="warning"
            >
              {notice.summary}
            </SectionMessage>
          ))}

          {view.failures.length > 0 && (
            <Stack space="space.100">
              {view.failures.map((finding, index) => (
                <Text key={`${index}-${finding}`}>{finding}</Text>
              ))}
            </Stack>
          )}

          {view.draft !== null && (
            <Stack space="space.100">
              {view.draft.title !== null && <Text>{view.draft.title}</Text>}
              <TextArea
                value={text}
                onChange={(event) => editLines(textOf(event.target.value))}
                isDisabled={!isIdle}
              />
              <Textfield
                value={owner}
                onChange={(event) => editOwner(textOf(event.target.value))}
                isDisabled={!isIdle}
              />
              <Text>{view.draft.comment}</Text>
            </Stack>
          )}

          {view.sentence !== null && (
            <SectionMessage appearance="information">{view.sentence}</SectionMessage>
          )}
        </>
      )}

      <Inline space="space.100" shouldWrap>
        {guideAction !== null && stage === 'reading' && (
          <Button
            key={guideAction}
            isDisabled={!isIdle}
            onClick={() => void press(guideAction)}
          >
            {leadModalButtonLabel(guideAction)}
          </Button>
        )}
        {buttons.map((action) => (
          <Button
            key={action}
            isDisabled={!isIdle}
            onClick={() => void press(action)}
          >
            {leadModalButtonLabel(action)}
          </Button>
        ))}
      </Inline>

      {running && <Spinner size="small" />}

      {failure !== null && (
        <SectionMessage appearance="information">{failure}</SectionMessage>
      )}
    </Stack>
  );
};

/**
 * The draft as the press carries it.
 *
 * The lines of the draft are made of the **text** the Lead wrote, and they
 * are made of it when the press carries them: a save and a confirm carry the
 * lines, and a text that is still being written is not a list of entries
 * yet — it is text. A press that carries no lines carries the lines the
 * server answered with.
 *
 * @param action the name of the action that was pressed
 * @param draft the draft the Lead is holding
 * @param text the text the Lead wrote, when they wrote one
 * @returns the draft the press carries
 */
function sentDraft(
  action: string,
  draft: LeadDraftState | null,
  text: string | null,
): LeadDraftState | null {
  if (draft === null) {
    return null;
  }
  if (text === null) {
    return draft;
  }
  if (action !== LEAD_ACTION_SAVE_DRAFT && action !== LEAD_ACTION_CONFIRM) {
    return draft;
  }
  return { ...draft, lines: leadModalTextToLines(text) };
}

/**
 * The draft the Lead is holding, as the server left it.
 *
 * @param view the view the server answered with
 * @returns the state of the draft, or `null` when the modal has no draft
 */
function draftStateOf(view: LeadModalView): LeadDraftState | null {
  if (view.draft === null) {
    return null;
  }
  return {
    lines: view.draft.lines,
    owner: view.draft.suggestedOwner ?? '',
    intent: view.draft.intent,
    proposalId: view.draft.proposalId,
  };
}

/**
 * The text of a field the Lead wrote in.
 *
 * @param value what the field holds
 * @returns the text, or an empty text when the field holds none
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
