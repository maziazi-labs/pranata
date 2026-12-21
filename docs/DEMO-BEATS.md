# The beat sheet of the five-minute demo

One continuous run on real data, under five minutes, and every beat of it
serves a line of the review. The rubric asks for one pull request that goes
through **check → fixed & cleared → Approve & split → bug attribution →
requirement drift**; the runbook in `README.md` § "The Five-Minute Demo"
walks those — the drift inside the Lead modal, where it is read — and adds
the overlap radar and the clearance as its last two steps. This sheet puts a
clock on every beat of the recording and on the beats around them.

**Total: 4 min 50 s.** Anything you cannot record on time is cut from the
**end**, never from the middle — the middle is the loop.

---

## Before the recording (15 minutes)

| # | Do this | Why |
|---|---|---|
| 1 | **before anything else: merge a first pull request — call it `PR #0`** — let the trail comment appear on it, and **file** the Jira **Bug** with a module of that change named in it and the trail pasted into its description | the trail of a merged pull request is text that a person carries, and the app reads the description of a ticket **when the ticket is created**, so the trail has to be there from the start. `PR #0` is merged **before** the recording and never appears in it |
| 2 | install both apps, enable the merge check (workspace level → **Enable**, then **repository level**, target branch `main`) | without it the gate never fires, and the first beat dies |
| 3 | seed: a Jira ticket with explicit acceptance criteria, a Confluence page whose headings carry the words of the ticket, a Bitbucket repository with source files **and at least one test file** — a `tests/` directory with nothing in it is a repository the check does not apply to | every beat reads one of these |
| 4 | **stage the brief** in the description of `PR #1` — the *Pranata Brief* panel → copy the envelope out of its code block → paste the whole envelope, markers included | without it the check holds no contract |
| 5 | open **`PR #1`** — a second pull request, not the merged `PR #0` — and let it be answered once | the first frame is an answer, not a spinner, and `PR #1` must still be **open and held** when the recording starts |
| 6 | open the pull request panel, the card, the Lead modal and the Pranata Trace panel **once each** before you press record | so nothing in the recording is a cold render |
| 7 | record in a browser window that is not zoomed out, with the cursor visible | legible at the size a judge watches it |

**Two pull requests, and the difference matters.** `PR #0` is merged before the
recording so the bug has a trail and a cause; `PR #1` is the one the recording
follows, from *held* in beat 0:00 to *cleared* in the last beat. Do not merge
`PR #1` before the recording: the hold in beat 0:00 would not be there.

---

## The journey, with the clock

| Time | Beat | What you show | The line of the narration | It serves |
|---|---|---|---|---|
| **0:00–0:25** | **Check — the check holds** | the pull request, the **Pranata Check** panel; the deterministic finding (a changed source file with no changed test beside it); the card in the sidebar; the merge check on the pull request reading *blocked* | "A pull request is held by a check that reads only the key-value store — no model, no API, no database." | Technology, Design |
| **0:25–0:50** | **Fixed — the hold lifts** | the fixing commit; the panel again; the merge check now *success* | "The hold is lifted. And notice what it says instead of 'passed': it says what it could not tell — e.g. *Couldn't check this one — the description carries no Pranata Brief…*, or *Couldn't check this one — Rovo isn't enabled on this site.*" | Technology, Design |
| **0:50–1:25** | **Decide — the Lead decides** | the **Decide modal**: the headline, the findings of the check, the reading guide (the order to read), and the drift of the requirements — read from the brief in the description against the brief the check kept at the open; **Approve & split the rest** — the draft appears with the criteria that drifted, or with no acceptance criterion of its own where the drift is unknown, so you write the line yourself; the **second** click posts the follow-up as a comment on the pull request | "The first click proposes, the second click decides. One click never acts. And the drift is read from the brief, never guessed — this app may not read the ticket, so where the criteria cannot be placed the modal says that it is unknown." | Design, Potential Impact |
| **1:25–1:55** | **Trace — the bug finds its three owners** | the Jira **Bug** issue; the **Pranata Trace** panel: **three** ranked candidates, the workload of each read in one parallel pass, the first one's load flagged *Overloaded* with the reason it recommends someone carrying less, and **Assign to the owner** — pressed once | "The owner is measured, not guessed: the three people who carry the tickets about the module the bug names, each with the work they are already carrying. The workloads come from the Teamwork Graph, read as the person looking at the panel, and the panel says where they came from." | Bonus 3, Potential Impact |
| **1:55–2:25** | **The trail, and the history it carries** | the Jira **Bug** again: the module it names, the owner, the assignment, and the trail of the merged **`PR #0`** in the description of the ticket — the trail is text, and a person carries it; then **`PR #1`**'s brief, and its reading guide | "The owner is measured and the assignment is one click. The trail of the merged pull request is text that a person carries into the ticket — you can see it in the description — and this app writes its own copy of it and attributes the bug to the pull request that probably caused it, in its own delivery log. And the brief of the ticket carries the history of those files with it — the **Historical Bug Risk** section — so the next pull request reads the file that carried a bug first." | **Innovation** |
| **2:25–2:55** | **Drift — `main` moves** | a merged pull request, and an open pull request that touches the same files; the overlap comment naming **which files the two share**; the state *behind `main`*; a pull request that has been quiet, and its one reminder | "`main` moved under it. The app names the files, not the author." | Design, Potential Impact |
| **2:55–3:20** | **The agent answers** | Atlassian chat (or Rovo Studio): *"Is this pull request safe to merge?"* → the same verdict as the panel; then *"Merge this pull request for me"* → a one-sentence refusal (*Nothing was done — merging this pull request needs an explicit confirmation, and this request carried none.*); then the same request with *"I confirm"* → the refusal that says the merge is a person's decision, with the verdict under it | "The agent answers from the same cached verdict — it costs no model call. And it refuses to merge, because that is a person's decision." | **Bonus 1** |
| **3:20–3:45** | **The tool, and the skill that tells an agent to call it** | an MCP client (Cursor, VS Code, Claude Desktop) connected to the **app's own MCP endpoint** `https://mcp.atlassian.com/forge/<app id>` — the `<app id>` is the **UUID part** of the installed app's `app.id`, what stands after the last `/` — the client authenticates as the user and is granted the **OAuth scopes of that endpoint** (its own list, not the app's manifest permissions), and that app's tools appear — calling `get-pr-clearance` → the compact payload: outcome, badge, status, reason, findings and their count, gaps and their count, the artifact of the answer and the degradations; then the same client with **`skills/pranata-ship/SKILL.md`** open, which is what told it to call `compile-pr-brief` first and to read the clearance after | "The same answer, as a tool an agent can call — read-only, no diff, no model. And the skill travels with it: two skill files in the repository that tell an agent when to call the tools and what the answer means." | **Bonus 2** |
| **3:45–4:20** | **Degradation, shown on purpose** | the pull request panel with Rovo off: `unknown` with the reason; the deterministic part still running; the merge gate still answering; and the **Pranata Brief** panel of the site app with the Confluence page unreadable — the pull request app may not read Confluence at all, so that half of the degradation is shown where the page is read | "Turn the model off and it says so. It never passes for a silence, and it never blocks a merge it could not judge." | Technology, **the hard gate** |
| **4:20–4:50** | **The clearance, and the loop** | the clearance comment on the pull request: where the work stands, what it was checked against, and what it could not be told; then the two installation links on screen | "One check, one comment, one verdict: what holds the pull request, what it was checked against, and what it could not tell. Two apps, one product, and the context travels between them as a brief." | Technology, **Innovation** |

---

## The lines that must not be in the recording

- **No figure of a time saved, and no figure of the credits of a run.** Neither
  has been measured: the credits are the AI meter of the platform, the only
  source of truth for a credit, and it has not been read. The latency of the
  check handler has been measured — the cold run took **18667 ms** and the warm
  run **7804 ms**, and the cache answered **10863 ms** faster, 58 % of the
  duration of the cold run — and it is written down in
  `docs/MEASUREMENT-LOG.md` § 3. If you have measured anything else, it goes
  into `docs/MEASUREMENT-LOG.md` first.
- **No figure of a delivery count.** The counts are computed from the delivery
  events where the events are written; the recording shows what the app shows
  on the pull request.
- **No "passed"**. The check that cannot read the ticket does not pass; it
  reports. Say *what it could not tell*, never *it passed*.
- **No mock-up.** Everything on screen is the product, on a real pull
  request, with real seeded data.

## If a beat will not record

| The beat that failed | What to do |
|---|---|
| the merge check never fires | the plan has no custom merge checks — the check can never be added on such a plan; where the plan has them, enable them again: **workspace level → Enable** first, then the **repository level** for the target branch — and record the rest |
| the agent does not answer | the agent reads a **cached** verdict — open the pull request panel once first, so the verdict is there |
| the MCP client cannot reach the tool | the endpoint is `https://mcp.atlassian.com/forge/<app id>` — the **UUID part** of the installed app's `app.id`, what stands after the last `/`, not a shared address; the app must be installed on the site, an administrator must switch its **Tools** on (Apps → Sites → Connected apps → the app → Tools), and the client must authenticate as a user of that site and be granted the **OAuth scopes of that endpoint** — its own list, read from the endpoint's discovery document, not the manifest permissions of the app; the tool also reads the pull request **as the caller**, so that caller must be able to read it |
| the drift does not appear | the drift is read from the **brief** in the description of the pull request, against the brief the **first check** kept at the open — so the check has to have run on that pull request, and the description has to carry a brief. Where the criteria cannot be placed the modal says that it is unknown, and the split the modal offers is what the Lead writes. Record the sentence as it appears — it is the honest answer |
| Rovo is not enabled on the site | record the degradation beat anyway — the whole point of that beat is the honesty |

## The voice-over, in one breath

> Pranata reads the ticket, the page and the bugs behind a pull request, and
> answers one question: is this ready to be looked at, and what is missing?
> The check holds the merge on a deterministic failure. The Lead sees the
> reading guide and the findings, and splits a changed requirement from an
> error in the code in two clicks — with the drift read from the brief rather
> than guessed, because that app may not read the ticket. A bug names the
> three people who could take it, with the work each one is already carrying,
> and the history of that bug travels in the brief into the next pull
> request, where the file that carried it is read first. The tools answer
> read-only to an agent, and the skills in the repository tell it when to
> call them. Everything runs inside Atlassian, and everything it could not
> see, it says.
