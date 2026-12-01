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
 * it asks the server the same question the panel asks. It asks even when it
 * could not read its own context: the server reads the context of the
 * platform itself, and the words of the page are a fallback for it.
 */

import React from 'react';
import ForgeReconciler, { Lozenge, Spinner, Stack, Text } from '@forge/react';

import type { PanelAnswer } from '../core/checkPanel';
import { askStatus } from './ask';
import { cardContentOf } from './card';
import { noticeOf, stageOf } from './page';
import { readPanelPayload } from './target';

/**
 * The card of a pull request.
 */
const App = () => {
  const [answer, setAnswer] = React.useState<PanelAnswer | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const payload = await readPanelPayload();
        // The card asks either way: the server reads the context of the
        // platform itself, and a card that could not read its own context
        // still has something to ask.
        const read = await askStatus(payload);
        if (!live) return;
        setAnswer(read);
        setFailed(read === null);
      } catch {
        // Nothing here throws: a card that cannot read says what it could not
        // read, and it does not blame the pull request for it.
        if (live) setFailed(true);
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, []);

  const content = cardContentOf(answer);
  const stage = stageOf({ answer, failed });
  const stageNotice = noticeOf(stage);

  return (
    <Stack space="space.100">
      {content === null ? (
        stage === 'waiting' ? (
          <Spinner size="small" />
        ) : (
          <Text>{stageNotice}</Text>
        )
      ) : (
        <>
          <Lozenge appearance={appearanceOf(answer?.view.outcome ?? 'unknown')}>
            {content.badge}
          </Lozenge>
          <Text>{content.headline}</Text>
        </>
      )}
    </Stack>
  );
};

/**
 * The colour of the badge of an outcome.
 *
 * A hold is red, a clearance is green, and the two answers that are not a
 * pass are the two colours that say so without pretending.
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
