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
 *
 * The colour of the badge follows the outcome of the **answer the card
 * holds**: the card never spells a word of the core's vocabulary of its own,
 * and it never colours a badge it has no answer for.
 */

import React from 'react';
import ForgeReconciler, { Lozenge, Spinner, Stack, Text } from '@forge/react';

import type { PanelAnswer } from '../core/checkPanel';
import { askStatus } from './ask';
import { cardContentOf } from './card';
import { appearanceOf, loadAnswer, noticeOf, stageOf } from './page';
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
        // still has something to ask. A card that was taken off the screen
        // in the meantime asks nothing — there is nobody left to read it.
        if (!live) return;
        // The bridge may throw, and a card that cannot read says what it
        // could not read: the load tells the page that the answer did not
        // come, and the page shows the sentence of a failure.
        const loaded = await loadAnswer(() => askStatus(payload));
        if (!live) return;
        setAnswer(loaded.answer);
        setFailed(loaded.failed);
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

  const stage = stageOf({ answer, failed });
  const stageNotice = noticeOf(stage);

  // One guard, and it is the answer itself: there is an answer, or there is
  // nothing to show but the sentence of the stage the card is in.
  if (answer === null) {
    return (
      <Stack space="space.100">
        {stage === 'waiting' ? <Spinner size="small" /> : <Text>{stageNotice}</Text>}
      </Stack>
    );
  }
  const content = cardContentOf(answer);

  return (
    <Stack space="space.100">
      <Lozenge appearance={appearanceOf(answer.view.outcome)}>{content.badge}</Lozenge>
      <Text>{content.headline}</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
