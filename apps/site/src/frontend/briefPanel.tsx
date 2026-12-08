/**
 * The panel of the Brief module that a Jira issue carries.
 *
 * The panel shows the **PR Criteria Brief** of the ticket: the acceptance
 * criteria, the architecture rules and the out-of-scope items, written as
 * the envelope the pull request app reads. One button puts the envelope on
 * the clipboard, ready to be pasted into the description of the pull request.
 *
 * The page holds no rule of its own: what it shows is what the server sent,
 * and what it may show is decided in `./briefAsk.ts`. The page writes nothing
 * to Jira, calls no model, and spends no credit — it reads the ticket and
 * copies text.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which ticket the panel was opened for.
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

import {
  BUTTON_COPY_BRIEF,
  LABEL_BRIEF,
  REASON_BRIEF_COPY_FAILED,
  REASON_BRIEF_COPIED,
  REASON_BRIEF_COPYING,
  REASON_BRIEF_PANEL_FAILED,
} from '../modules/brief/reasons';
import { askBrief, readBriefPayload } from './briefAsk';
import { copyToClipboard } from './clipboard';

/** The appearance of the badge of every state. */
const APPEARANCE: Record<string, 'success' | 'warning' | 'information'> = {
  compiled: 'success',
  empty: 'warning',
  unknown: 'information',
};
/**
 * The page of the panel.
 */
const App = () => {
  const [brief, setBrief] = React.useState<string | null>(null);
  const [headline, setHeadline] = React.useState<string | null>(null);
  const [badge, setBadge] = React.useState<string | null>(null);
  const [state, setState] = React.useState<string | null>(null);
  const [degradations, setDegradations] = React.useState<string[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [copying, setCopying] = React.useState(false);
  const [copied, setCopied] = React.useState<string | null>(null);
  // The panel may be taken off the screen while it is asking: an answer that
  // comes back then has nobody to show it to, and the state it would write is
  // nobody's.
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    const load = async (): Promise<void> => {
      const target = await readBriefPayload();
      if (!alive.current) return;

      try {
        const answer = await askBrief(target);
        if (!alive.current) return;
        if (answer === null) {
          setFailed(true);
          setHeadline(REASON_BRIEF_PANEL_FAILED);
          return;
        }
        setBadge(answer.view.badge);
        setState(answer.view.state);
        setHeadline(answer.view.headline);
        setBrief(answer.view.brief);
        setDegradations(answer.degradations.map((degradation) => degradation.reason));
      } catch {
        if (!alive.current) return;
        setFailed(true);
        setHeadline(REASON_BRIEF_PANEL_FAILED);
      } finally {
        if (alive.current) setLoading(false);
      }
    };
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  /** Puts the brief on the clipboard. */
  const copy = async (): Promise<void> => {
    if (brief === null) return;
    setCopying(true);
    setCopied(null);
    const taken = await copyToClipboard(brief);
    if (!alive.current) return;
    setCopying(false);
    setCopied(taken ? REASON_BRIEF_COPIED : REASON_BRIEF_COPY_FAILED);
  };

  return (
    <Stack space="space.200">
      {loading ? (
        <Spinner size="small" />
      ) : (
        <>
          <Stack space="space.100">
            {badge !== null && (
              <Lozenge appearance={APPEARANCE[state ?? 'unknown'] ?? 'information'}>{badge}</Lozenge>
            )}
            {headline !== null && <Text>{headline}</Text>}
          </Stack>

          {failed && (
            <SectionMessage appearance="warning">{REASON_BRIEF_PANEL_FAILED}</SectionMessage>
          )}

          {degradations.map((reason, index) => (
            <SectionMessage key={`${index}-${reason}`} appearance="information">
              {reason}
            </SectionMessage>
          ))}

          {brief !== null && (
            <Stack space="space.100">
              <Text>{LABEL_BRIEF}</Text>
              <Text>{brief}</Text>
            </Stack>
          )}
        </>
      )}

      {brief !== null && (
        <Inline space="space.100">
          <Button isDisabled={copying} onClick={() => void copy()}>
            {BUTTON_COPY_BRIEF}
          </Button>
        </Inline>
      )}

      {copying && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>{REASON_BRIEF_COPYING}</Text>
        </Inline>
      )}

      {copied !== null && <Text>{copied}</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
