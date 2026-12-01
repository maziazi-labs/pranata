/**
 * The status card of the Check module.
 *
 * The card sits in the sidebar of a pull request, and it says one thing:
 * where the pull request stands. It is the short form of the panel — the
 * badge and the headline, and nothing else. A person reads it while they
 * scan a list of pull requests, so it does not hold the buttons of the
 * panel and it does not list the things to fix.
 *
 * Like the panel, it **reads**: the card that renders writes nothing, and
 * it asks the server the same question the panel asks.
 */

import React from 'react';
import ForgeReconciler, { Lozenge, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

import type { PanelAnswer } from '../core/checkPanel';
import { answerOf } from './answer';
import { noticeOf, stageOf } from './page';
import { readPanelPayload } from './target';

/**
 * The card of a pull request.
 */
const App = () => {
  const [answer, setAnswer] = React.useState<PanelAnswer | null>(null);
  const [hasTarget, setHasTarget] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    readPanelPayload()
      .then((target) => {
        if (!live) return;
        setHasTarget(target !== null);
        if (target === null) return;
        return invoke<PanelAnswer>('getCheckStatus', target).then((response) => {
          if (!live) return;
          const read = answerOf(response);
          setAnswer(read);
          setFailed(read === null);
        });
      })
      // Nothing here throws: a card that cannot read says what it could not
      // read, and it does not blame the pull request for it.
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const view = answer?.view ?? null;
  const stage = stageOf({ hasTarget, answer, failed });
  const stageNotice = noticeOf(stage);

  return (
    <Stack space="space.100">
      {view === null ? (
        stage === 'waiting' ? (
          <Spinner size="small" />
        ) : (
          <Text>{stageNotice}</Text>
        )
      ) : (
        <>
          <Lozenge appearance={appearanceOf(view.outcome)}>{view.badge}</Lozenge>
          <Text>{view.headline}</Text>
        </>
      )}
    </Stack>
  );
};

/**
 * The colour of the badge of an outcome.
 *
 * @param outcome what the card concluded
 * @returns the appearance of the badge
 */
function appearanceOf(outcome: PanelAnswer['view']['outcome']):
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
