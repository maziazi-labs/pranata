import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The page of the panel.
 *
 * The page is a React component, and this repository does not render React
 * in a test — so the page is held by **reading it**, the way the page of the
 * card is held. What is held here is what a person would break by accident:
 * the panel asks the server always, it holds the actions a person can take
 * here and no other, and the button is disabled while a run is in flight.
 *
 * The checks below look for the **call** and not for the name: a name that
 * the import alone satisfies holds nothing. `askStatus` alone is satisfied
 * by the import line; `await askStatus(` is not.
 */

const source = readFileSync(new URL('./panel.tsx', import.meta.url), 'utf8');

describe('the page of the panel', () => {
  it('asks the server always', () => {
    // The server reads the context of the platform itself, and it is the
    // server that knows which pull request the panel was opened for: a page
    // that could not read its own context still asks.
    expect(source).toMatch(/askStatus\(/);
    expect(source).toMatch(/loadAnswer\(\(\) => askRun\(payload\)\)/);
    // The question is asked for whatever the page could read of its own
    // context: the target is not checked before the question is asked. Every
    // way of writing that guard is refused — a guard spelled another way
    // would break the behaviour this test names and leave the test green.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    expect(load).not.toMatch(/if\s*\([^)]*target/);
    expect(load).not.toMatch(/target\s*&&/);
    expect(load).not.toMatch(/target\s*\?/);
    expect(load).not.toMatch(/\?\s*target/);
  });

  it('presses before the read has answered', () => {
    // A person may press the button while the first read is still in flight:
    // the page has no pull request of its own yet, and the press still goes
    // out — the server names the pull request from its own context. Every way
    // of writing a guard on the payload is refused, because a guard spelled
    // another way would break the behaviour this test names and leave the
    // test green.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('loadAnswer(() => askRun(payload))');
    expect(press).not.toMatch(/if\s*\([^)]*payload/);
    expect(press).not.toMatch(/payload\s*&&/);
    expect(press).not.toMatch(/payload\s*\?/);
    expect(press).not.toMatch(/\?\s*payload/);
  });

  it('keeps the answer of a press apart from the answer of the read', () => {
    // A press is a person asking: the read that was asked before the press
    // must not overwrite what the press brought, and a read that arrives
    // after the press must not erase it. The page holds **two** slots and
    // not one answer — the state is a pair of answers, one of the read and
    // one of the press — and the rules that write them are `slotsAfter()`
    // and `answerToShow()`.
    expect(source).toMatch(/answerToShow\(slots\)/);
    expect(source).toMatch(/slotsAfter\(/);
    expect(source).toContain('useState<PageAnswers>({ read: null, press: null })');
  });

  it('holds the buttons it offers, and no other action', () => {
    // The check's one button, the button that opens the controls of the
    // trail data, and the forget surface's two: a proposal per scope of the
    // trail and the one confirmation that acts on it. The labels are looked
    // for in the **render** and not in the name: the import block names the
    // constants too.
    expect(source).toContain('{PANEL_BUTTON_RUN_CHECK}');
    expect(source).toContain('{FORGET_BUTTON_MANAGE_TRAIL}');
    expect(source).toContain('{forgetProposeLabel(kind)}');
    expect(source).toContain('{FORGET_BUTTON_CONFIRM}');
    // Four. A fifth `<Button` is a new action on this panel, and the count
    // is here so that adding one is a decision rather than a drift.
    expect(source.match(/<Button/g)).toHaveLength(4);
  });

  it('asks what would be removed only when the controls are opened', () => {
    // A panel that renders does not ask what would be removed: the question
    // is asked when a person opened the controls, and the answer stays on
    // the screen when they are closed again.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    const open = source.slice(
      source.indexOf('const openTrailData'),
      source.indexOf('const toggleTrailData'),
    );

    expect(load).not.toContain('askForgetSurface(');
    expect(open).toContain('askForgetSurface(payload)');
    expect(source.match(/askForgetSurface\(/g)).toHaveLength(1);
  });

  it('asks the server in one place for the read and in one for the press', () => {
    // The page asks the server in **one place**, at the mount: a second
    // question added later would be silently ignored in favour of an older
    // press. What this holds is the **source** — one question in the page,
    // asked from the effect of the mount. The effect may run twice in
    // development, where React mounts it twice; whether the reconciler of the
    // platform does that is not measured, and the page writes the read slot
    // again when it does.
    expect(source.match(/askStatus\(/g)).toHaveLength(1);
    // And the press is asked in one place as well: the page asks the server
    // twice — once for the read and once for the press — and each of the
    // two questions is asked from one place only.
    expect(source.match(/askRun\(/g)).toHaveLength(1);
    // And the load never touches the sentence of the failure: the sentence
    // that says the press could not tell is the press's own, and a read that
    // arrives after it may not erase it.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    // The failure of a press is the press's own too: a read that arrives
    // after it may not say it, and the read does not have a sentence of
    // its own to say.
    expect(load).not.toContain('setFailure');
  });

  it('writes the read and the press into their own slots', () => {
    // The race the page has to survive: the read was asked before the press
    // and answers after it. The two answers live in two slots — the read in
    // one, the press in the other — so a read that arrives late cannot land
    // on the answer the press brought.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(load).toContain("kind: 'read'");
    expect(load).not.toContain("kind: 'press'");
    expect(press).toContain("kind: 'press'");
    expect(press).not.toContain("kind: 'read'");
  });

  it('keeps the answer of the press when the read fails after it', () => {
    // The read was asked before the press and failed after it: the failure
    // is told to the page, but the slot of the press is left alone. The
    // answer the press brought is what the page shows — the page does not
    // fall back to the sentence of a failure — and the rule itself is held
    // by `page.test.ts`.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    expect(load).toContain('setFailed(');
    expect(load).not.toContain("kind: 'press'");
    expect(source).toContain('answerToShow(slots)');
    expect(source).toContain('stageOf({ answer, failed })');
  });

  it('lets a later press replace the answer of an earlier one', () => {
    // A second press is a person asking again: its answer is written into
    // the press slot, and the slot is written and not merged — so the answer
    // on the screen is the one of the press that came last.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press.match(/setSlots\(/g)).toHaveLength(1);
    expect(press).toContain("kind: 'press'");
  });

  it('holds the button disabled while a run is in flight', () => {
    // The buttons are disabled while a run is in flight, and the promise is
    // about the **Run check** button — the one that spends a credit. A
    // presence check over the whole file cannot tell the buttons apart, so
    // the Run check button's own element is sliced out and the expression is
    // looked for in it.
    const runButton = source.slice(
      source.indexOf('<Button'),
      source.indexOf('{PANEL_BUTTON_RUN_CHECK}'),
    );

    expect(source).toContain('const isIdle = !running');
    // Every button, not only the one of the check: the forget surface's
    // buttons share the idle, so a double press during a run cannot start a
    // second request from either surface.
    expect(source.match(/isDisabled=\{!isIdle\}/g)).toHaveLength(4);
    expect(runButton).toContain('isDisabled={!isIdle}');
  });

  it('writes nothing when the panel is taken off the screen', () => {
    // The panel may be taken off the screen while it is asking and while a
    // press is in flight: an answer that comes back then has nobody to show
    // it to, and the state it would write is nobody's. The flag is the same
    // for the load and for the press, so the two cannot drift apart.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(source).toContain('const alive = React.useRef(true);');
    // The flag is set when the page is mounted and cleared when it is taken
    // off the screen.
    expect(load).toContain('alive.current = true;');
    expect(load).toContain('alive.current = false;');
    // And both writers ask it before they write: the load after it has read
    // its target, the press after it has its answer.
    expect(load).toContain('if (!alive.current) return;');
    expect(press).toContain('if (!alive.current) return;');
    // The press returns before it writes: the answer that came back is
    // nobody's, and the sentence that says the run did not happen is not
    // said either — there is nobody to say it to.
    const guard = press.indexOf('if (!alive.current) return;');
    const sentence = press.indexOf('setFailure(REASON_PANEL_RUN_FAILED)');
    expect(guard).toBeGreaterThan(-1);
    expect(sentence).toBeGreaterThan(guard);
  });

  it('ends every run, the failed one too', () => {
    // The button is disabled while a run is in flight, and it is enabled
    // again when the run ends — a run that failed included. A `setRunning`
    // that stayed on would leave the button disabled for ever after the
    // first press, and no test would say so.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('setRunning(true);');
    expect(press).toContain('setRunning(false);');
    // The run ends after the whole branch: the end of the run is after the
    // closing brace of the if/else, so a failed press ends the run as well.
    // The else body is sliced out and holds no `setRunning` of its own — a
    // `setRunning(false)` inside it would leave a failed press running for
    // ever, and a comparison of the two indices would still be green.
    const otherwise = press.indexOf('} else {');
    const end = press.indexOf('setRunning(false);');
    expect(otherwise).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(otherwise);
    expect(press.slice(otherwise, end)).not.toContain('setRunning');
  });

  it('clears the sentence of the last failure when a person presses again', () => {
    // A new press replaces the sentence of the last failure: a person who
    // presses again after a failed run must not see the sentence of that
    // failure above the answer of the new run.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('setFailure(null);');
    // The sentence is cleared **before** the press goes out: a press that
    // fails again writes the sentence again, and one that succeeds leaves
    // no sentence of a failure behind.
    expect(press.indexOf('setFailure(null);')).toBeLessThan(press.indexOf('loadAnswer('));
  });

  it('sends the pull request the page read to the press', () => {
    // The page keeps the target it read, and the press sends it: the words
    // of the page are the fallback of the server's failed-press path, and a
    // page that stopped keeping them would lose it.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(load).toContain('setPayload(target);');
    expect(press).toContain('askRun(payload)');
  });

  it('shows the commit the state was reached at', () => {
    // The panel names the commit the state was reached at, when there is
    // one: the module and the answer's guard hold the value, and the page
    // is the one that shows it.
    expect(source).toContain('{view.checkedAt}');
  });

  it('says that it could not read when the bridge throws', () => {
    // The bridge can throw while the page is asking, and the page says so
    // rather than showing an empty screen: the load holds the failure and
    // the page is told that the answer did not come. The card's own load is
    // held the same way.
    const load = source.slice(
      source.indexOf('React.useEffect'),
      source.indexOf('}, []);'),
    );

    // The bridge is asked through the load, and the load holds a bridge that
    // throws: the behaviour of the load is held by `page.test.ts`.
    expect(load).toContain('loadAnswer(');
    expect(load).toContain('setFailed(loaded.failed)');
    // And the page has no catch of its own: the reader of the context never
    // throws, and the bridge is asked through the load. A catch that could
    // never be reached would be held by a test that could never reach it.
    expect(load).not.toContain('catch {');
    expect(load).not.toContain('catch (');
  });

  it('shows the things to fix in a code block', () => {
    // A page that renders natively has no clipboard of the browser to reach
    // for, so the things to fix are shown in a code block: the text is on the
    // screen, and a person takes it by hand.
    expect(source).toContain('<CodeBlock text={instructionsText(view)} language="text" />');
  });

  it('holds no clipboard of the browser of its own', () => {
    // The clipboard of the browser is not there in a page that renders
    // natively: a button that copies by itself would fail on every press.
    expect(source).not.toContain('navigator');
    expect(source).not.toContain('clipboardOf');
    expect(source).not.toContain('copyText');
    expect(source).not.toContain('execCommand');
  });

  it('takes the things to fix from the view that is shown', () => {
    // The things to fix are the ones of the view the page shows — the view of
    // the press when there is one, and the view of the read otherwise. A
    // code block that showed another view would paste the things to fix of a
    // pull request the page is not showing.
    expect(source).toContain('const view = answer?.view ?? null;');
    expect(source).toContain('instructionsText(view)');
  });

  it('shows the things to fix only when there are some', () => {
    // The code block is there only when there are things to fix: a code
    // block that shows nothing is a block that promises something the page
    // does not have.
    expect(source).toContain('view.failures.length > 0 &&');
  });

  it('says that the run failed when the press brought nothing or fell over', () => {
    // Two ways of a press that did not happen: the server answered with
    // something the page cannot show, and the bridge threw. The load holds
    // the two of them — a bridge that throws and an answer the page cannot
    // show are the same thing — and the page says the one sentence of it.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('loadAnswer(() => askRun(payload))');
    expect(press).toContain('if (loaded.answer === null) {');
    // And the page has no catch of its own: the load holds the failure, and
    // a catch that could never be reached would be held by a test that could
    // never reach it.
    expect(press).not.toContain('catch {');
    expect(press).not.toContain('catch (');
    // The sentence belongs to the branch that knows the run did not happen:
    // the branch that brought an answer writes the answer and says nothing.
    const branch = press.indexOf('if (loaded.answer === null) {');
    const sentence = press.indexOf('setFailure(REASON_PANEL_RUN_FAILED)');
    const otherwise = press.indexOf('} else {');
    expect(branch).toBeGreaterThan(-1);
    expect(sentence).toBeGreaterThan(branch);
    expect(sentence).toBeLessThan(otherwise);
    expect(press.match(/setFailure\(REASON_PANEL_RUN_FAILED\)/g)).toHaveLength(1);
  });

  it('keeps the answer of the first press when a later press fails', () => {
    // A press that fails says so in the **failure** slot — the sentence
    // that says the run did not happen, not the notice of the clipboard: the
    // answer the first press brought is still the answer the page shows, and
    // a failed press does not write over it.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('setFailure(REASON_PANEL_RUN_FAILED)');
    // The answer of a press is written in one place only — the branch that
    // brought one — so a press that brought nothing leaves the last answer
    // alone.
    expect(press.match(/setSlots\(/g)).toHaveLength(1);
    expect(press.indexOf('setSlots(')).toBeGreaterThan(press.indexOf('else {'));
  });

  it('keeps the sentence of the failure apart from the answer', () => {
    // The sentence that says the run could not be answered is the press's
    // own: the answer the press brought is still the answer the page shows,
    // and a failed press does not write over it.
    const press = source.slice(
      source.indexOf('const runCheck'),
      source.indexOf('const proposeForget'),
    );

    expect(press).toContain('setFailure(REASON_PANEL_RUN_FAILED)');
    // The sentence that says the run did not happen has one shape: the very
    // box the degradations are shown in, so that the same words do not
    // reach the reader in two forms.
    expect(source).toContain('<SectionMessage appearance="information">{failure}</SectionMessage>');
  });

  it('shows the sentence of a failed run in the box of the degradations', () => {
    // A run that could not be answered is said in the same box the
    // degradations are said in — whether the server said it as a
    // degradation or the page said it because the answer did not come, the
    // reader sees one kind of notice and not two.
    const degradation = source.slice(
      source.indexOf('degradationsToShow(answer, failure).map'),
      source.indexOf('view.checkedAt'),
    );
    const failure = source.slice(
      source.indexOf('{failure !== null &&'),
      source.indexOf('</Stack>', source.indexOf('{failure !== null &&')),
    );

    expect(degradation).toContain('appearance="information"');
    expect(failure).toContain('appearance="information"');
    expect(failure).toContain('{failure}');
  });

  it('shows the things to fix as a code block', () => {
    // The things to fix are shown in a code block, which carries the copy
    // button of the platform: the text a person pastes into the work is the
    // text the page showed.
    expect(source).toMatch(/view\.failures\.length > 0 &&/);
    expect(source).toContain('<CodeBlock text={instructionsText(view)} language="text" />');
  });

  it('says the failure of a press beside the view, and not inside it', () => {
    // The sentence that says the run did not happen is said **beside** the
    // state the page shows — and beside it even when there is no view to
    // show, because a press that brought no answer leaves the page with the
    // stage sentence alone. The box of the failure is therefore outside the
    // branch of the view: inside it, a failed press with no view would say
    // nothing at all.
    const viewBranch = source.slice(
      source.indexOf('<Lozenge'),
      source.indexOf('{view.checkedAt !== null'),
    );
    const failureBox = source.slice(
      source.indexOf('{failure !== null &&'),
      source.indexOf('</Stack>', source.indexOf('{failure !== null &&')),
    );

    expect(viewBranch).not.toContain('{failure !== null &&');
    expect(failureBox).toContain('{failure}');
  });

  it('shows what the run could not tell', () => {
    // A run that could not tell says so out loud, beside the answer: the
    // degradations are read out of the answer that is shown — and the rule
    // itself is held by `page.test.ts`.
    // And the degradations the page shows are the ones of the answer that
    // is shown, minus the sentence the page already says on its own: one
    // sentence is said once.
    expect(source).toMatch(/degradationsToShow\(answer, failure\)\.map\(/);
    expect(source).toContain('degradation.reason');
  });
});
