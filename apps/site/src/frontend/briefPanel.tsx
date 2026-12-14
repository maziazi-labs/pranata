/**
 * The panel of the Brief module that a Jira issue carries.
 *
 * The panel shows the **PR Criteria Brief** of the ticket: the acceptance
 * criteria, the architecture rules and the out-of-scope items, written as
 * the envelope the pull request app reads. The envelope is shown in a code
 * block: the text is on the screen, and it can be selected and copied by hand
 * — a page that renders natively has no clipboard of the browser to reach for,
 * and a button that always fails is worse than no button at all.
 *
 * The page holds no rule of its own: what it shows is what the server sent,
 * and what it may show is decided in `./briefAsk.ts`. The page writes nothing
 * to Jira, calls no model, and spends no credit — it reads the ticket and
 * shows text.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which ticket the panel was opened for.
 */

import React from 'react';
import ForgeReconciler, {
  CodeBlock,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';

import { LABEL_BRIEF, REASON_BRIEF_PANEL_FAILED } from '../modules/brief/reasons';
import { askBrief, readBriefPayload } from './briefAsk';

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
          // The failure is said once, in the box of the failures below: the
          // headline of a panel that could not answer would say the same
          // sentence twice.
          setFailed(true);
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
      } finally {
        if (alive.current) setLoading(false);
      }
    };
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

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
              <CodeBlock text={brief} language="text" />
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
