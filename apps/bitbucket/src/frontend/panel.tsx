/**
 * The panel of the Check module.
 *
 * The page shows what the server read and it does nothing else: it holds no
 * rule of its own, and it decides nothing. What a developer reads here is
 * what the check wrote, in the words the naming document fixes.
 *
 * The page holds the actions a person can take here, and nothing else: run
 * the check, copy the things to fix, propose a forgetting, and confirm it.
 *
 * - **Run check** asks the server to run the check again. It is the only
 *   press here that writes a check result, and it is a different definition
 *   on the server — a page that renders asks for nothing.
 * - **Copy fix instructions** takes the things to fix to the clipboard, so
 *   that they can be pasted into the work. The text is on the screen either
 *   way, so a clipboard that is out of reach costs the person nothing.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which pull request the panel was opened for.
 *
 * The answer of a read and the answer of a press are kept apart: a press is
 * a person asking, and the read that was asked before the press must not
 * overwrite what the press brought — nor may a read that arrives after the
 * press erase the sentence that says what the press could not tell.
 */

import React from 'react';
import ForgeReconciler, {
  Button,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';

import type { PanelView } from '../../../../src/core/checkPanel';
import type { PanelPayload } from '../../../../src/core/panelContext';
import {
  FORGET_BUTTON_CONFIRM,
  forgetCanConfirm,
  forgetOffers,
  forgetProposeLabel,
  REASON_FORGET_FAILED,
  removedRowSentence,
} from '../../../../src/core/forgetSurface';
import type { ForgetScopeKind, ForgetSurfaceView } from '../../../../src/core/forgetSurface';
import {
  PANEL_BUTTON_COPY_FIX,
  PANEL_BUTTON_RUN_CHECK,
  REASON_PANEL_RUN_FAILED,
  REASON_PANEL_RUNNING,
} from '../modules/check/reasons';
import { askConfirmForget, askForgetSurface, askProposeForget, askRun, askStatus } from './ask';
import { clipboardOf, copyText, instructionsText } from './clipboard';
import {
  answerToShow,
  appearanceOf,
  degradationsToShow,
  firstRunOf,
  forgetAfterAnswer,
  loadAnswer,
  noticeOf,
  slotsAfter,
  stageOf,
} from './page';
import type { PageAnswers } from './page';
import { readPanelPayload } from './target';

/**
 * The page of the panel.
 */
const App = () => {
  // The answer of the read and the answer of a press are two answers, and
  // they are kept apart: a press is a person asking, and the read that was
  // asked before it must not overwrite what the press brought.
  const [slots, setSlots] = React.useState<PageAnswers>({ read: null, press: null });
  const [payload, setPayload] = React.useState<PanelPayload | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  // The forget surface is its own flow: the view the server answered with,
  // the sentence of a press that could not be answered, and whether a press
  // is in flight. A proposal is only a proposal until the second click, and
  // the view is what says which stage the flow is in.
  const [forget, setForget] = React.useState<ForgetSurfaceView | null>(null);
  const [forgetFailure, setForgetFailure] = React.useState<string | null>(null);
  const [forgetting, setForgetting] = React.useState(false);
  // The two sentences the page has are kept apart: the sentence that says
  // the run could not be answered and the sentence that says the clipboard
  // took the instructions. One slot for both would let a copy erase the
  // failure of a press — and the failure is the one a person has to know.
  const [failure, setFailure] = React.useState<string | null>(null);
  // The panel may be taken off the screen while it is asking, while a press
  // is in flight, and while a copy is in flight: an answer that comes back
  // then has nobody to show it to, and the state it would write is nobody's.
  // The flag is the same for the load, for the press and for the copy, so
  // the three cannot drift apart.
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    const load = async (): Promise<void> => {
      // The context of the page is read through a reader that never throws,
      // and the bridge is asked through the load, which holds a bridge that
      // throws: the page is told that the answer did not come, and it does
      // not fall over with it.
      const target = await readPanelPayload();
      if (!alive.current) return;
      setPayload(target);
      // The page asks either way: the server reads the context of the
      // platform itself, and a page that could not read its own context
      // still has something to ask.
      const loaded = await loadAnswer(() => askStatus(target));
      if (!alive.current) return;
      setSlots((current) => slotsAfter(current, { kind: 'read', answer: loaded.answer }));
      setFailed(loaded.failed);
      // The forget surface is asked as well: it is the second thing the
      // panel offers, and it is asked even when the check could not answer.
      const loadedForget = await loadAnswer(() => askForgetSurface(target));
      if (!alive.current) return;
      if (loadedForget.answer === null) {
        setForgetFailure(REASON_FORGET_FAILED);
      } else {
        setForget((current) => forgetAfterAnswer(current, loadedForget.answer));
      }
    };
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  /** Asks the server to run the check again. */
  const runCheck = async (): Promise<void> => {
    setRunning(true);
    // The sentence of the last failure is the press's own: a new press
    // replaces it, and the sentence of the clipboard is the clipboard's.
    setFailure(null);
    // The bridge is asked through the load, the very load the read is asked
    // through: a bridge that throws and an answer the page cannot show are
    // the same thing — the run is not known to have happened — and the load
    // holds the failure, so the page has no catch of its own.
    const loaded = await loadAnswer(() => askRun(payload));
    // The panel may have been taken off the screen while the press was in
    // flight: the answer has nobody to show it to, and nothing is written.
    if (!alive.current) return;
    if (loaded.answer === null) {
      // The run is not known to have happened, and the page says so. The
      // slot of the press is left alone — a run that failed does not hide
      // the state the pull request has.
      setFailure(REASON_PANEL_RUN_FAILED);
    } else {
      setSlots((current) => slotsAfter(current, { kind: 'press', answer: loaded.answer }));
    }
    setRunning(false);
  };

  /** Takes the things to fix to the clipboard. */
  const copyInstructions = async (view: PanelView): Promise<void> => {
    // The sentence the clipboard answered with is a **sentence**, not the
    // notice of the page: the state that holds it is named `notice`, and a
    // local of the same name would hide it.
    const sentence = await copyText(instructionsText(view), clipboardOf());
    // The panel may have been taken off the screen while the copy was in
    // flight: the sentence of the clipboard has nobody to show it to.
    if (!alive.current) return;
    setNotice(sentence);
  };

  /**
   * Asks what would be removed, because a person pressed the first of the
   * two buttons. Nothing is removed by this press.
   */
  const proposeForget = async (kind: ForgetScopeKind): Promise<void> => {
    setForgetting(true);
    setForgetFailure(null);
    const loaded = await loadAnswer(() => askProposeForget(payload, kind));
    if (!alive.current) return;
    if (loaded.answer === null) {
      setForgetFailure(REASON_FORGET_FAILED);
    } else {
      setForget((current) => forgetAfterAnswer(current, loaded.answer));
    }
    setForgetting(false);
  };

  /**
   * Asks for the proposal to be carried out, because a person pressed the
   * second of the two buttons. This is the only press that removes rows.
   */
  const confirmForget = async (view: ForgetSurfaceView): Promise<void> => {
    const proposal = view.proposal;
    setForgetting(true);
    setForgetFailure(null);
    if (proposal === null) {
      // The second click has nothing to confirm: the first one did not happen.
      setForgetting(false);
      return;
    }
    const loaded = await loadAnswer(() => askConfirmForget(payload, proposal));
    if (!alive.current) return;
    if (loaded.answer === null) {
      setForgetFailure(REASON_FORGET_FAILED);
    } else {
      setForget((current) => forgetAfterAnswer(current, loaded.answer));
    }
    setForgetting(false);
  };

  const answer = answerToShow(slots);
  const view = answer?.view ?? null;
  const stage = stageOf({ answer, failed });
  const stageNotice = noticeOf(stage);
  const firstRun = firstRunOf(answer);
  const isIdle = !running && !forgetting;

  return (
    <Stack space="space.200">
      {view === null ? (
        stage === 'waiting' ? (
          <Spinner size="small" />
        ) : (
          <Text>{stageNotice}</Text>
        )
      ) : (
        <>
          <Stack space="space.100">
            <Lozenge appearance={appearanceOf(view.outcome)}>{view.badge}</Lozenge>
            <Text>{view.headline}</Text>
          </Stack>

          {firstRun !== null && (
            // The state a person meets first: the badge says nothing has been
            // checked, and this says what will change that. It is beside the
            // badge, never instead of it.
            <SectionMessage appearance="information">{firstRun}</SectionMessage>
          )}

          {view.failures.length > 0 && (
            <Stack space="space.100">
              {view.failures.map((finding, index) => (
                <Text key={`${index}-${finding}`}>{finding}</Text>
              ))}
            </Stack>
          )}

          {degradationsToShow(answer, failure).map((degradation, index) => (
            <SectionMessage
              key={`${index}-${degradation.reason}`}
              appearance="information"
            >
              {degradation.reason}
            </SectionMessage>
          ))}

          {view.checkedAt !== null && <Text>{view.checkedAt}</Text>}
        </>
      )}

      <Inline space="space.100" shouldWrap>
        <Button isDisabled={!isIdle} onClick={() => void runCheck()}>
          {PANEL_BUTTON_RUN_CHECK}
        </Button>
        {view !== null && view.failures.length > 0 && (
          <Button isDisabled={!isIdle} onClick={() => void copyInstructions(view)}>
            {PANEL_BUTTON_COPY_FIX}
          </Button>
        )}
      </Inline>

      {forget !== null && (
        <Stack space="space.100">
          <Text>{forget.sentence}</Text>
          {forgetOffers(forget) && (
            <Inline space="space.100" shouldWrap>
              {forget.scopes.map((kind) => (
                <Button
                  key={kind}
                  isDisabled={!isIdle}
                  onClick={() => void proposeForget(kind)}
                >
                  {forgetProposeLabel(kind)}
                </Button>
              ))}
            </Inline>
          )}
          {forgetCanConfirm(forget) && forget.proposal !== null && (
            <Stack space="space.100">
              <Text>{forget.proposal.wouldRemove}</Text>
              <Inline>
                <Button isDisabled={!isIdle} onClick={() => void confirmForget(forget)}>
                  {FORGET_BUTTON_CONFIRM}
                </Button>
              </Inline>
            </Stack>
          )}
          {forget.report !== null && (
            <Stack space="space.100">
              <Text>{`${forget.report.removedTotal} ${forget.report.removedTotal === 1 ? 'row' : 'rows'} removed, in ${forget.report.removed.length} tables.`}</Text>
              {forget.report.removed.map((row) => (
                <Text key={row.table}>{removedRowSentence(row)}</Text>
              ))}
              {forget.report.failed.map((failure) => (
                <Text key={failure}>{failure}</Text>
              ))}
              {forget.report.notRemoved.map((sentence) => (
                <Text key={sentence}>{sentence}</Text>
              ))}
            </Stack>
          )}
        </Stack>
      )}

      {forgetFailure !== null && (
        <SectionMessage appearance="information">{forgetFailure}</SectionMessage>
      )}

      {running && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>{REASON_PANEL_RUNNING}</Text>
        </Inline>
      )}

      {failure !== null && (
        // The sentence that says the run did not happen has one shape: the
        // very box the degradations are shown in, so that the same words do
        // not reach the reader in two forms.
        <SectionMessage appearance="information">{failure}</SectionMessage>
      )}

      {notice !== null && <Text>{notice}</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);