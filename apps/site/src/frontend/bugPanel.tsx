/**
 * The panel of the Trace module that a Jira issue carries.
 *
 * The page shows what the server read about the bug, and it does nothing
 * else: it holds no rule of its own, and it decides nothing. What a
 * developer reads here is the likely owner of the bug, the pull request the
 * bug was attributed to when this app traced it, the people who could take
 * the bug, and the one the panel recommends.
 *
 * There is one button on this page: **Assign**, which asks the server to
 * give the bug to the person the panel recommends. It is the only thing here
 * that writes, and it writes with the permissions of the person who pressed
 * it.
 *
 * The button is offered **only when the panel knows both the bug and the
 * person**: a bug whose module no issue names has nobody to assign it to,
 * and the page says that rather than offering a button that cannot work.
 *
 * **The page names the pull request this app traced the bug to, and no
 * other.** The pull request app of Pranata may not be read from here, and the
 * decision of the attribution is in the database of this app — so the one
 * pull request the page names is the one this app traced the bug to.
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
  LABEL_ATTRIBUTION_FILES,
  LABEL_ATTRIBUTION_PRIOR,
  LABEL_CANDIDATE_OVERLOADED,
  LABEL_CANDIDATES,
  LABEL_MODULES,
  LABEL_OWNER,
  LABEL_RECOMMENDATION,
  LABEL_WORKLOAD,
  REASON_BUG_ASSIGNING,
  attributionHeadline,
} from '../modules/trace/reasons';
import { askAssign, askBugTrace, readBugPayload } from './bugAsk';
import type { BugPayload } from './bugAsk';
import {
  appearanceOf,
  assignLabelOf,
  attributionSourceText,
  candidateText,
  degradationsToShow,
  loadAnswer,
  noticeOf,
  recommendationText,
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
  // The sentence that says who the panel recommends, when it recommends one.
  const recommendation = view === null ? null : recommendationText(view);
  // The label of the button names the person the bug goes to.
  const assignLabel = view === null ? '' : assignLabelOf(view);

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

          {/*
            The card of the attribution is shown only when this app traced
            the bug to a pull request: the decision is in the database of
            this app, and a bug that was never traced has no card.
          */}
          {view.attribution !== null && (
            <Stack space="space.100">
              <Text>{attributionHeadline(view.attribution.prNumber)}</Text>
              {view.attribution.summary !== null && <Text>{view.attribution.summary}</Text>}
              <Text>{attributionSourceText(view.attribution.source)}</Text>
              {/*
                The number of bugs is about the files the **report** names,
                so it is written before the list of the files the pull
                request changed: a number beside that list would be read as
                a number about it.
              */}
              {view.attribution.priorBugCount !== null && (
                <Text>
                  {LABEL_ATTRIBUTION_PRIOR}: {view.attribution.priorBugCount}
                </Text>
              )}
              {view.attribution.files.length > 0 && (
                <>
                  <Text>{LABEL_ATTRIBUTION_FILES}</Text>
                  {view.attribution.files.map((file) => (
                    <Text key={file}>{file}</Text>
                  ))}
                </>
              )}
            </Stack>
          )}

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

          {/*
            The candidates of the triage are shown side by side: how much of
            the module each of them carries, and how much work they carry
            now. A candidate that carries more than the panel recommends
            adding to is marked as overloaded.
          */}
          {view.candidates.length > 0 && (
            <Stack space="space.100">
              <Text>{LABEL_CANDIDATES}</Text>
              {view.candidates.map((candidate) => (
                <Stack key={candidate.owner.accountId} space="space.050">
                  <Text>{candidateText(candidate)}</Text>
                  {candidate.overloaded && (
                    <Lozenge appearance="warning">{LABEL_CANDIDATE_OVERLOADED}</Lozenge>
                  )}
                </Stack>
              ))}
            </Stack>
          )}

          {recommendation !== null && (
            <Stack space="space.100">
              <Text>{LABEL_RECOMMENDATION}</Text>
              <Text>{recommendation}</Text>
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
            {assignLabel}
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
