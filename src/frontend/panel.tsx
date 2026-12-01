/**
 * The panel of the Check module.
 *
 * The page shows what the server read and it does nothing else: it holds no
 * rule of its own, and it decides nothing. What a developer reads here is
 * what the check wrote, in the words the naming document fixes.
 *
 * The two buttons are the two things a person can do here:
 *
 * - **Run check** asks the server to run the check again. It is the only
 *   thing on this page that writes, and it is a different definition on the
 *   server — a page that renders asks for nothing.
 * - **Copy fix instructions** takes the things to fix to the clipboard, so
 *   that they can be pasted into the work. The text is on the screen either
 *   way, so a clipboard that is out of reach costs the person nothing.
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
import { invoke } from '@forge/bridge';

import type { PanelAnswer, PanelView } from '../core/checkPanel';
import type { PanelPayload } from '../core/panelContext';
import {
  REASON_PANEL_COPIED,
  REASON_PANEL_COPY_FAILED,
  REASON_PANEL_NO_TARGET,
  REASON_PANEL_RUN_FAILED,
  REASON_PANEL_RUNNING,
} from '../modules/check/reasons';
import { readPanelPayload } from './target';
import { answerOf } from './answer';

/**
 * The name of the action the button presses.
 *
 * It is what tells the server that a person asked, and the server refuses a
 * request that does not name one.
 */
const RUN_CHECK = 'runCheck';

/**
 * The clipboard of the browser, when it has one.
 *
 * The page runs in the frame of the platform, and the clipboard is not
 * always there. The type is written down here rather than taken from the
 * browser's own: the app does not depend on a library of the browser.
 */
function clipboardOf(): { writeText: (text: string) => Promise<void> } | null {
  const holder = globalThis as unknown as {
    navigator?: { clipboard?: { writeText: (text: string) => Promise<void> } };
  };
  return holder.navigator?.clipboard ?? null;
}

/**
 * The page of the panel.
 */
const App = () => {
  const [answer, setAnswer] = React.useState<PanelAnswer | null>(null);
  const [payload, setPayload] = React.useState<PanelPayload | null>(null);
  const [running, setRunning] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    readPanelPayload()
      .then((target) => {
        if (!live) return;
        setPayload(target);
        if (target === null) return;
        return invoke<PanelAnswer>('getCheckStatus', target).then((response) => {
          if (live) setAnswer(answerOf(response));
        });
      })
      // Nothing here throws: a page that cannot read its own state says so
      // rather than showing an empty screen.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  /** Asks the server to run the check again. */
  const runCheck = async (): Promise<void> => {
    if (payload === null) return;
    setRunning(true);
    setNotice(null);
    try {
      const response = await invoke<PanelAnswer>('runCheckNow', {
        ...payload,
        panelAction: RUN_CHECK,
      });
      const read = answerOf(response);
      if (read !== null) {
        setAnswer(read);
      } else {
        setNotice(REASON_PANEL_RUN_FAILED);
      }
    } catch {
      // The run did not happen. The state the pull request had is still the
      // state it has, and the panel says that the run failed.
      setNotice(REASON_PANEL_RUN_FAILED);
    } finally {
      setRunning(false);
    }
  };

  /** Takes the things to fix to the clipboard. */
  const copyInstructions = async (view: PanelView): Promise<void> => {
    const clipboard = clipboardOf();
    if (clipboard === null) {
      setNotice(REASON_PANEL_COPY_FAILED);
      return;
    }
    try {
      await clipboard.writeText(view.failures.join('\n'));
      setNotice(REASON_PANEL_COPIED);
    } catch {
      // The clipboard was out of reach. The text is on the screen, so the
      // person can take it by hand.
      setNotice(REASON_PANEL_COPY_FAILED);
    }
  };

  const view = answer?.view ?? null;
  const isIdle = !running;

  return (
    <Stack space="space.200">
      {view === null ? (
        payload === null ? (
          <Text>{REASON_PANEL_NO_TARGET}</Text>
        ) : (
          <Spinner size="small" />
        )
      ) : (
        <>
          <Stack space="space.100">
            <Lozenge appearance={appearanceOf(view.outcome)}>{view.badge}</Lozenge>
            <Text>{view.headline}</Text>
          </Stack>

          {view.failures.length > 0 && (
            <Stack space="space.100">
              {view.failures.map((failure, index) => (
                <Text key={`${index}-${failure}`}>{failure}</Text>
              ))}
            </Stack>
          )}

          {(answer?.degradations ?? []).map((degradation, index) => (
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
        <Button isDisabled={!isIdle || payload === null} onClick={() => void runCheck()}>
          Run check
        </Button>
        {view !== null && view.failures.length > 0 && (
          <Button isDisabled={!isIdle} onClick={() => void copyInstructions(view)}>
            Copy fix instructions
          </Button>
        )}
      </Inline>

      {running && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>{REASON_PANEL_RUNNING}</Text>
        </Inline>
      )}

      {notice !== null && <Text>{notice}</Text>}
    </Stack>
  );
};

/**
 * The colour of the badge of an outcome.
 *
 * A hold is red, a clearance is green, and the two answers that are not a
 * pass are the two colours that say so without pretending.
 *
 * @param outcome what the panel concluded
 * @returns the appearance of the badge
 */
function appearanceOf(outcome: PanelView['outcome']):
  | 'success'
  | 'danger'
  | 'warning'
  | 'neutral' {
  switch (outcome) {
    case 'pass':
      return 'success';
    case 'fail':
      return 'danger';
    case 'unknown':
      return 'warning';
    case 'skipped':
      return 'neutral';
    default:
      return 'neutral';
  }
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
