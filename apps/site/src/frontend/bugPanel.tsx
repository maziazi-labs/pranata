/**
 * The panel of the Trace module that a Jira issue carries.
 *
 * The page shows what the server read about the bug, and it does nothing
 * else: it holds no rule of its own, and it decides nothing. What a
 * developer reads here is the likely owner of the bug, in the words the
 * naming document fixes.
 *
 * There is one button on this page: **Assign to the owner**, which asks the
 * server to give the bug to the likely owner the panel names. It is the
 * only thing here that writes, and it writes with the permissions of the
 * person who pressed it.
 *
 * The button is offered **only when the panel knows both the bug and the
 * person**: a bug whose module no issue names has nobody to assign it to,
 * and the page says that rather than offering a button that cannot work.
 *
 * **The page names no pull request.** The pull request that caused a bug
 * lives in the other app of Pranata, and this app may not read it: the
 * panel says who likely owns the bug, and it does not claim where the bug
 * came from.
 *
 * The page asks the server **always**, even when it could not read its own
 * context: the server reads the context of the platform itself, and it is
 * the server that knows which issue the panel was opened for.
 *
 * The answer of a read and the answer of a press are kept apart: a press is
 * a person asking, and the read that was asked before the press must not
 * overwrite what the press brought.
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
  BUTTON_ASSIGN_TO_OWNER,
  LABEL_MODULES,
  LABEL_OWNER,
  LABEL_WORKLOAD,
  REASON_BUG_ASSIGNING,
} from '../modules/trace/reasons';
import { askAssign, askBugTrace, readBugPayload } from './bugAsk';
import type { BugPayload } from './bugAsk';
import {
  appearanceOf,
  degradationsToShow,
  loadAnswer,
  noticeOf,
  slotsAfter,
  stageOf,
  workloadSourceLabel,
} from './bugPage';
import type { BugSlots } from './bugPage';

/**
 * The page of the panel.
 */
const App = () => {
  // The answer of the read and the answer of a press are two answers, and
  // they are kept apart: a press is a person asking, and the read that was
  // asked before it must not overwrite what the press brought.
  const [slots, setSlots] = React.useState<BugSlots>({ read: null, press: null });
  const [payload, setPayload] = React.useState<BugPayload | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [assigning, setAssigning] = React.useState(false);
  // The panel may be taken off the screen while it is asking and while a
  // press is in flight: an answer that comes back then has nobody to show
  // it to, and the state it would write is nobody's.
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    const load = async (): Promise<void> => {
      // The context of the page is read through a reader that never throws,
      // and the bridge is asked through the load, which holds a bridge that
      // throws: the page is told that the answer did not come, and it does
      // not fall over with it.
      const target = await readBugPayload();
      if (!alive.current) return;
      setPayload(target);
      // The page asks either way: the server reads the context of the
      // platform itself, and a page that could not read its own context
      // still has something to ask.
      const loaded = await loadAnswer(() => askBugTrace(target));
      if (!alive.current) return;
      setSlots((current) => slotsAfter(current, { kind: 'read', answer: loaded.answer }));
      setFailed(loaded.failed);
    };
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  /** Asks the server to assign the bug to the likely owner. */
  const assignToOwner = async (): Promise<void> => {
    setAssigning(true);
    // The bridge is asked through the load, the very load the read is asked
    // through: a bridge that throws and an answer the page cannot show are
    // the same thing — the assignment is not known to have happened — and
    // the load holds the failure, so the page has no catch of its own.
    const loaded = await loadAnswer(() => askAssign(payload));
    // The panel may have been taken off the screen while the press was in
    // flight: the answer has nobody to show it to.
    if (!alive.current) return;
    setSlots((current) => slotsAfter(current, { kind: 'press', answer: loaded.answer }));
    setAssigning(false);
  };

  const answer = slots.read;
  const view = answer?.view ?? null;
  const stage = stageOf(answer, failed);
  const stageNotice = noticeOf(stage);
  const press = slots.press;
  // The caption that says where the workload came from, when there is one
  // to show.
  const workloadCaption = view === null ? null : workloadSourceLabel(view.workload);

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
            <Lozenge appearance={appearanceOf(view.state)}>{view.badge}</Lozenge>
            <Text>{view.headline}</Text>
          </Stack>

          {view.owner !== null && (
            <Stack space="space.100">
              <Text>
                {LABEL_OWNER}: {view.owner.displayName ?? view.owner.accountId}
              </Text>
            </Stack>
          )}

          {view.modules.length > 0 && (
            <Stack space="space.100">
              <Text>{LABEL_MODULES}</Text>
              {view.modules.map((module) => (
                <Text key={module}>{module}</Text>
              ))}
            </Stack>
          )}

          {view.workload !== null && (
            <Stack space="space.100">
              <Text>{LABEL_WORKLOAD}</Text>
              {/*
                The workload is read from the Teamwork Graph first and from
                Jira REST when the graph does not answer. The caption says
                which of the two answered, so that a person reading the
                panel can see that the graph answered.
              */}
              {workloadCaption !== null && (
                <Lozenge appearance="success">{workloadCaption}</Lozenge>
              )}
              {view.workload.items.map((item) => (
                <Text key={item.key}>
                  {item.key} — {item.summary}
                </Text>
              ))}
            </Stack>
          )}

          {degradationsToShow(answer, null).map((degradation, index) => (
            <SectionMessage key={`${index}-${degradation.reason}`} appearance="information">
              {degradation.reason}
            </SectionMessage>
          ))}
        </>
      )}

      {view !== null && view.assignable && (
        <Inline space="space.100">
          <Button isDisabled={assigning} onClick={() => void assignToOwner()}>
            {BUTTON_ASSIGN_TO_OWNER}
          </Button>
        </Inline>
      )}

      {assigning && (
        <Inline space="space.100">
          <Spinner size="small" />
          <Text>{REASON_BUG_ASSIGNING}</Text>
        </Inline>
      )}

      {press !== null && <Text>{press.sentence}</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
