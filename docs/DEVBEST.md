# The submission write-up

This is the text that goes into the Codegeist 2026 submission on Devpost, and
the evidence behind every claim in it. **Paste from here; do not write a new
claim from memory** — every statement below is checked against the code, and
the file that holds it is named.

Three placeholders are marked `[…]`. They are empty because **nothing has
been measured yet**, and this repository does not publish a number that has
not been measured. Fill them from `MEASUREMENT-LOG.md` once the measurement
has been made, and delete the line that says the number is missing.

---

## 1. The pitch (paste into the summary)

> **Pranata** is a Forge app that puts the context of a pull request next to
> the pull request. It reads the Jira ticket that names the change, the
> Confluence page that records the decisions behind it, and the bug history
> of the files the change touches — where one exists — and it answers one
> question: *is this pull request ready to be looked at, and what is missing?*
> The answer lands on the pull request itself as a panel and a card, and it
> can **hold the merge** when a deterministic check failed. When the Lead
> decides that the requirement changed rather than the code being wrong, the
> app offers to **split** the new requirement into its own pull request — in
> two clicks, never in one. When a bug is filed, the app names the **likely
> owner** of the module the bug names, measured from the issues that mention
> it, and offers to assign it. Everything runs on Atlassian's own runtime,
> inside Atlassian, with no call to any host outside it, and every dependency
> that is missing is reported rather than absorbed.

## 2. Technological implementation (20%)

**A real Forge implementation, with the platform's sharp edges handled.**

- Every Bitbucket event handler stops the events the app itself caused, on
  its first line — no infinite loop (`onPullRequest.ts`, `onMergedFanout.ts`,
  `onRejected.ts`, `onBugCreated.ts`).
- **The merge gate reads the key-value store and nothing else** — no model,
  no REST, no SQL, on the merge path, where the answer has to be the same
  every time (`apps/bitbucket/src/modules/check/mergeCheck.ts`).
- **The cache is keyed by the hash of the filtered diff, never by the commit
  SHA**, so a push that only reformats a lockfile is answered for free and
  the zero-credit allowance is not spent twice
  (`src/core/diffHash.ts`; keys `audit:{diffHash}:{contextDigest}` and
  `guide:{diffHash}`).
- Every independent read of one handler is in a **single `Promise.all`**; the
  prompt is measured **as it is sent**, and a message that still does not fit
  the 2,000-token budget is **not sent** — the check says the context did not
  fit and spends nothing (`src/core/contextPacker.ts`).
- A repository UUID arrives wrapped in `{}` and is unwrapped **once, at the
  boundary** (`src/core/uuid.ts`).
- The SQL layer holds four tables with **no foreign keys, one statement per
  query, the indexes inside the `CREATE TABLE`, and paginated reads** — a
  `SELECT` has to finish inside five seconds on the platform
  (`src/data/sqlSchema.ts`).
- `src/core/` imports nothing from `@forge/*`, so the deterministic core is
  pure and the whole suite runs in seconds under vitest.

**The degradation contract is a first-class part of the implementation, not
a promise.** When Rovo is not enabled, when a ticket or a page or the diff
cannot be read, when the store cannot be reached, the answer is `unknown`
with the reason a person reads — never a silent pass. When the history of
the bugs cannot be read, the answer stands and the run says `skipped`.
When the Teamwork Graph is denied, the workload is read from the Jira REST
API instead and the answer says where it came from — **never an empty
list**. Every one of these is pinned by a test that fails when the state is
lost (`apps/bitbucket/src/modules/check/degradation.test.ts`,
`apps/site/src/data/twgFallback.test.ts`,
`src/core/contextPacker.giantPr.test.ts`).

## 3. Design (20%)

**One product, five surfaces, and nothing that acts on its own.**

| Surface | What a person does there |
|---|---|
| the pull request panel | reads the verdict, the things to fix, and what could not be told |
| the pull request card | the same verdict in a badge and one sentence |
| the **Lead modal** | reads the reading guide, and shows the drift of the requirements, **proposes** a decision, then **confirms** it in a second click |
| the **merge gate** | the only surface that may stop a merge |
| the **Pranata Trace** panel on a Jira issue | names the likely owner, shows the workload, offers **Assign to the owner** |

- **Every destructive or state-mutating action takes two clicks, and the
  second one is enforced by the server, not by the page.** The proposal is
  recorded; the confirmation refuses a request the server knows no proposal
  for, and spends the record before it removes anything — so one proposal is
  one action (`src/core/decideModal.ts`, `src/core/forgetSurface.ts`).
- The interface names the file, the Jira key and the page, and says what to
  do next — including on the **first** run, when the app has never seen the
  repository.
- The things to fix and the brief are shown in code blocks: a page that
  renders natively has no clipboard of the browser of its own, and a button
  that always fails is worse than no button at all — the text is on the
  screen, and a person takes it by hand.
- The wording is written down once, in the `reasons.ts` of each module, and
  the codes travel beside the sentences so a cause is in the logs without
  being a sentence of its own.

## 4. Potential impact (20%)

**It answers the question a team actually has: is this pull request about
the thing we asked for?**

- The brief of the Jira ticket and the decisions of the Confluence page are
  compiled into one envelope (`compile-pr-brief`), and the change is measured
  against it — a criterion that nothing in the diff addresses is named as
  uncovered.
- **The drift is separated from the error.** The rules of the drift live in
  `apps/bitbucket/src/modules/decide/requirementDrift.ts`, and the modal
  offers to **split** the new requirement into its own pull request, so a
  release is not held for a change that was never asked for.
  **In the pull request app the drift is read from the brief:** that app
  declares no Jira scope, so the ticket cannot be read, and the criteria
  reach the app as the brief, carried by a person into the description of
  the pull request. The **first check** that finds a brief keeps it as the
  brief of the open, and the modal compares the brief of the description now
  against that snapshot — so the drift is **known** where the criteria can be
  placed, and `unknown` where they cannot: no brief in the description, no
  moment of its compilation, or no snapshot of the open for a brief compiled
  after the pull request was opened.
- The bug history of a file is meant to raise the weight of that file in the
  **next** pull request that touches it, so the history of what went wrong is
  an input to the next decision, not a report that is read once
  (`src/core/riskRank.ts`, `src/data/sqlSchema.ts` → `file_bug_history`).
  **The copy that carries the ownership of the merged pull request is in
  production now:** the pull request
  app leaves the trail of a merged pull request in one comment on the pull
  request, a person carries it into the description of the ticket, and the
  site app writes its own copy of the ownership, records the attribution of
  the bug to the pull request that probably caused it and writes the history
  of the files — in the site app's own database
  (`apps/site/src/modules/trace/onBugCreated.ts`). **The
  last step is still open:** the ranking lives in the pull request app, which
  reads the history out of *its own* database, where the site app's blame
  does not reach it, so it reads an empty table. The two apps have two
  databases, because the platform does not let one app hold both a pull
  request scope and a site scope. The product says so out loud rather than
  pretending (`../README.md`, `../CLEARED.md` § 1).
- Every number the product could show is an **aggregate over
  `delivery_event` computed at read time**, never stored pre-computed.

**And it refuses to claim what it does not have.** There is no figure of a
latency or a time saved anywhere in this repository, because none has been
measured. The procedure that produces them is written down
(`../README.md` § "Measuring Credits and Handler Timings"), and the log they go
into is `MEASUREMENT-LOG.md`. **The measurement of this submission:** `[…]`.

## 5. Innovation (20%)

**The loop is meant to close on itself, and it is entirely inside Atlassian —
and where a piece of it is not in production, this write-up says so.**

- The bug history of a file feeds the risk ranking of the next pull request,
  and the risk ranking decides how much of the diff the model is asked
  about — a file that has carried a bug is read first. The ranking reads the
  history from the pull request app's own database, and **that table is still
  empty**: the site app writes the history of the files it attributes, but in
  **its own** database, where the ranking does not reach it. **What closes the
  first half is the copy**, by a person, in the shape of the trail
  (`src/core/traceEnvelope.ts`, `TRAIL_TAG = 'pranata:trail:v1'` — not the
  shape of the brief): the pull request app leaves the trail of a merged pull
  request in one comment on the pull request, and the person who reports the
  bug carries it into the description of the ticket. The site app then writes
  its own copy of the ownership and records the attribution of the bug to the
  pull request that probably caused it, in its own delivery log. That half of
  the loop is in production; the half that
  weighs the history is not, and this write-up claims it only once it has
  been observed.
- **Zero external egress.** Neither manifest declares an
  `permissions.external` block, no code reaches a host outside the platform,
  and the model calls go through Atlassian's own `@forge/llm` interface.
- **One product, two apps, because the platform says so** — and the split is
  read as a design constraint rather than a limitation: the app that reads
  pull requests holds no site scope at all, and the app that reads the site
  holds no pull request scope.
- **A judge can check the claim of honesty itself:** the **Pranata Trace**
  panel of a Jira issue names **no pull request of the pull request app** —
  the site app may not read Bitbucket at all. It names only the pull request
  **this app traced the bug to**, out of its own database, and it answers the
  question it *can* answer: who likely owns this bug.

## 6. Presentation (20%)

**One pull request, from held to cleared, in under five minutes.**

The video shows one continuous run on real data — no mock-ups, no cold
start: the check **holds** the merge → the fixing commit **clears** it →
the Lead modal proposes and a second click decides → the Pranata Trace panel
names the likely owner and offers the one click that assigns → the overlap
radar names the files two pull requests share → and the panel ends by saying
out loud **what it cannot see**.

The data is seeded and the app is pre-warmed before the recording, so the
first frame is an answer rather than a spinner
(`../README.md` § "The Five-Minute Demo"). No performance figure appears in the
video, because none has been measured.

**Link to the video:** `[…]`

## 7. The bonus prizes

### Bonus 1 — Best Agents (Rovo)

The app ships a **Rovo agent** ("Pranata Check") that answers **one**
question — what did the check find in this pull request — **out of the app's
own cache**, so a pull request that was already checked costs **no model
call at all**. The answer is the verdict the Bitbucket panel shows; the
agent names only the files and Jira keys the action returned; it says
`unknown` when the action could not tell; and it **never** approves, merges,
assigns, sends back or splits — a request to do any of those is refused in
one sentence, with the verdict shown so the person can decide.

*Where:* `apps/bitbucket/src/rovo/agent.ts`, `rovo:agent` in
`apps/bitbucket/manifest.yml`.
*What the judge will see:* the agent asked *"Is this pull request safe to
merge?"* answers with the same verdict as the panel.

### Bonus 2 — Best app with Atlassian MCP

Four **read-only** MCP tools, each answering a question the app has already
answered for itself:

| Tool | Answers |
|---|---|
| `get-pr-clearance` | the verdict, the badge, the reason, the findings, the gaps |
| `get-reading-guide` | what to read first, in risk order |
| `find-probable-cause` | the merged pull requests that probably caused a bug |
| `compile-pr-brief` | the brief of a Jira ticket, compiled from the ticket and its page |

None of them writes, runs a model or spends a credit, and the three pull
request tools **check that the caller may read the pull request before they
read it** — an unauthorised caller gets a controlled failure, never data.

*Where:* `apps/bitbucket/src/rovo/mcpTools.ts`, `apps/site/src/rovo/mcpTools.ts`,
the `rovo:mcp` modules of both manifests.

**How a client connects — the three steps, in order.**

1. **The endpoint is the app's own:**
   `https://mcp.atlassian.com/forge/<app id>`, where `<app id>` is the **UUID
   part** of the app's `app.id` — the manifest writes
   `ari:cloud:ecosystem::app/<uuid>` and the endpoint takes the `<uuid>`
   after the last `/`. There is no shared address; the two apps are two
   endpoints.
2. **An administrator opens the tools for the installation** — *Apps →
   Sites → Connected apps → the app → Tools*. They are off by default.
3. **The client connects, and the person signs in.** The endpoint speaks
   OAuth 2.1 with PKCE; the client runs the flow against Atlassian and the
   person signs in as a user of the site. Until the client holds a token, the
   endpoint answers `401` with a `WWW-Authenticate` header that names the
   resource metadata.

```jsonc
// Cursor — MCP settings panel
{ "mcpServers": { "pranata": { "url": "https://mcp.atlassian.com/forge/<app id>" } } }

// VS Code — mcp.json
{ "servers": { "pranata": { "url": "https://mcp.atlassian.com/forge/<app id>", "type": "http" } } }
```

```bash
# Claude Code
claude mcp add --transport http pranata https://mcp.atlassian.com/forge/<app id>
# any other client
npx -y mcp-remote https://mcp.atlassian.com/forge/<app id>
```

**The tool to call** is `get-pr-clearance`, with the repository UUID and the
number of the pull request — the call is
`get-pr-clearance({ repoUuid: "<uuid>", prId: 45 })`.
It answers with the compact payload of the check — the outcome, the badge,
the status, the reason, the findings, the gaps, their counts, the artifact of
the answer and the degradation list — and in that answer the two lists of
findings and gaps are capped at five, each with its total beside it. The full
steps, the discovery address and the shape of the answer are in
`JUDGE-GUIDE.md` § 6.

### Bonus 3 — Best apps with Teamwork Graph integration

The bug panel reads the **workload of the likely owner from the Teamwork
Graph**, and it reads it **as the person looking at the panel** — the graph
is a user-context API, and a trigger has no person to answer as. When the
graph read is denied, the product falls back to the Jira REST API and
**says where the workload came from**; when Jira is denied too, it fails and
**never as an empty list** — "this person has no work" would be a lie, and
"we could not read it" is not.

*Where:* `apps/site/src/data/twgClient.ts`, `apps/site/src/data/twgFallback.test.ts`.

### Bonus 4 — Best Marketplace published app

**Status:** both listings are with Atlassian.

| Listing | Ticket | State |
|---|---|---|
| *Pranata* — the site app (Jira, Confluence) | `ECOHELP-196000` | Waiting for Atlassian |
| *Pranata Bitbucket* — the pull request app | `ECOHELP-195876` | Waiting for Atlassian |

A valid review ticket is what this prize asks for; the live listing follows
when Atlassian approves it. The listing copy, the answers of the Privacy &
Security tab and the console steps of the resubmission are written down in
`../MARKETPLACE.md`.

## 8. The honest gaps

Three things are absent on purpose. A judge who reads this section knows the
product was not hiding a hole behind a claim.

The paths under `src/` and `apps/` in the last column are relative to the root
of the repository; a path that names another document is relative to this one.

| It is not there | Why | Where it is decided |
|---|---|---|
| a delivery dashboard | the counts live in the pull request app's database and a Jira page would live in the site app, which may not read that database — an empty chart dressed as a result is worse than no chart | `../CLEARED.md` § 7 |
| a pull request named on the Jira issue panel | the site app may not read Bitbucket — the platform forbids both scopes in one app — so the panel names the **likely owner** instead, measured, with the workload and a one-click assignment | `apps/site/src/modules/trace/README.md` |
| any figure of latency or time saved | none has been measured; the procedure is written down and the log is empty | `MEASUREMENT-LOG.md` |
| the arrow from a filed bug to the next pull request | **half of it closes**: the pull request app leaves the trail of a merged pull request in one comment on the pull request, a person carries it into the description of the ticket, and the site app writes its own copy of the ownership, records the attribution of the bug to the pull request that probably caused it and writes the history of the files — in the site app's own database. The ranking that weighs that history is in the pull request app, which reads the history out of *its own* database, where the site app's blame does not reach it: the platform gives the two apps two databases, so the ranking weighs the history of no file today | `../CLEARED.md` § 1, `apps/site/src/modules/trace/README.md` |
| the drift of the **comments** of a ticket in the pull request app | that app declares no Jira scope, so the ticket cannot be read and the comments of the ticket are not drift there. The **criteria** reach the app as the brief, carried by a person into the description of the pull request, and the criteria drift is read from that brief against the brief the first check kept at the open | `../CLEARED.md` § 3, `apps/bitbucket/src/modules/decide/requirementDrift.ts` |

## 9. The form, field by field

| Field | What to put |
|---|---|
| Title | *Pranata — PR context engineering for Atlassian* |
| Category | Apps for Software Teams |
| Installation link | the link of **Pranata Bitbucket** (`../README.md` § setup, step 7) |
| Instructions | the second link (the site app) **and** `JUDGE-GUIDE.md` — a judge needs both apps and the seed data |
| Technologies | Forge, `@forge/llm`, `@forge/kvs`, `@forge/sql`, `rovo:agent`, `rovo:mcp`, Teamwork Graph, Jira REST fallback |
| Repository | `https://github.com/maziazi-labs/pranata` |
| Video | `[…]` |
| The bonus prizes | § 7 of this document, one paragraph each |

## 10. The checklist before the submission is sent

- [ ] The whole suite is green at the commit that is submitted:
      `npm run typecheck`, `npm run lint`, `npm test`.
- [ ] The two installation links work, and the second one is in the
      instructions field with the seed data.
- [ ] The video is **public**, **under five minutes**, narrated, and shows
      one continuous run.
- [ ] Every number in the write-up comes from `MEASUREMENT-LOG.md`.
- [ ] The Marketplace review ticket link is in § 7, or the listing link is.
- [ ] The five criteria and the four bonuses each have a paragraph that a
      judge can follow to a file.
- [ ] The submission is sent before **22 December 2026, 12:00 pm PT**.
