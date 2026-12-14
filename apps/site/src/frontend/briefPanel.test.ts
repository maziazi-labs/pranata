import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The page of the panel of the brief.
 *
 * The page is a React component, and this repository does not render React
 * in a test — so the page is held by **reading it**, the way the page of the
 * pull request panel is held. What is held here is what a person would
 * break by accident: the envelope is shown in a code block, the page reaches
 * for no clipboard of the browser, and a failure is said once.
 */

const source = readFileSync(new URL('./briefPanel.tsx', import.meta.url), 'utf8');

describe('the page of the brief panel', () => {
  it('shows the envelope in a code block', () => {
    // A page that renders natively has no clipboard of the browser to reach
    // for: the envelope is shown in a code block, so the text is on the
    // screen and can be taken by hand.
    expect(source).toContain('<CodeBlock text={brief} language="text" />');
  });

  it('reaches for no clipboard of the browser', () => {
    // The clipboard of the browser is not there in a page that renders
    // natively: a button that copies by itself would fail on every press,
    // and a button that always fails is worse than no button at all.
    expect(source).not.toContain('navigator.clipboard');
    expect(source).not.toContain('copyToClipboard');
    expect(source).not.toContain('<Button');
  });

  it('says a failure once', () => {
    // The sentence that says the panel could not read the brief is said in
    // the box of the failures and nowhere else: said twice, it would reach
    // the reader in two forms.
    expect(source.match(/>\{REASON_BRIEF_PANEL_FAILED\}</g)).toHaveLength(1);
    expect(source).toContain(
      '<SectionMessage appearance="warning">{REASON_BRIEF_PANEL_FAILED}</SectionMessage>',
    );
  });

  it('holds no sentence of its own for a failure', () => {
    // The headline of the panel is the headline of the answer: a panel that
    // could not answer has no headline, and the failure says it all.
    expect(source).not.toContain('setHeadline(REASON_BRIEF_PANEL_FAILED)');
  });

  it('asks the server always', () => {
    // The server reads the context of the platform itself, and it is the
    // server that knows which ticket the panel was opened for.
    expect(source).toMatch(/askBrief\(/);
  });
});
