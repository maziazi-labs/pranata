# The submission write-up

This is the text that goes into the Codegeist 2026 submission on Devpost, and
the evidence behind every claim in it. **Paste from here; do not write a new
claim from memory** — every statement below is checked against the code, and
the file that holds it is named.

Three slots are marked `—`. They are empty because **nothing has been
measured yet** and **no public video has been published** — this repository
does not publish a number that has not been measured, and it does not publish
a link that does not resolve. Fill each slot from `docs/MEASUREMENT-LOG.md`
once the thing it holds exists, and delete the line that says it is missing.

---

## 1. The pitch (paste into the summary)

> **Pranata** is a Forge app that puts the context of a pull request next to
> the pull request. It reads the Jira ticket that names the change, the
> Confluence page that records the decisions behind it, and the bug history
> of the files the change touches — where one exists — compiles them into one
> brief, and audits the diff against that brief to answer one question:
> *is this pull request ready to be looked at, and what is missing?*
> The answer lands on the pull request itself as a panel and a card, and it
> can **hold the merge** when a deterministic check failed. When the Lead
> decides that the requirement changed rather than the code being wrong, the
> app offers to **split** the new requirement off — the second click approves
> the pull request and posts the proposed follow-up as a comment the Lead
> carries into the tracker, in two clicks, never in one. When a bug is
> filed, the app names the **likely
> owner** of the module the bug names, measured from the issues that mention
> it, and offers to assign it. Everything runs on Atlassian's own runtime,
> inside Atlassian, with no call to any host outside it, and every dependency
> that is missing is reported rather than absorbed.

## 2. Technological implementation (20%)

**A real Forge implementation, with the platform's sharp edges handled.**

- Every trigger handler of either app stops the events the app itself
  caused, on its first line — no infinite loop
  (`apps/bitbucket/src/modules/check/onPullRequest.ts`,
  `apps/bitbucket/src/modules/trace/onMergedFanout.ts`,
  `apps/bitbucket/src/modules/trace/onRejected.ts`, and the site app's Jira
  trigger `apps/site/src/modules/trace/onBugCreated.ts`).
- **The merge gate reads the key-value store and nothing else** — no model,
  no REST, no SQL, on the merge path, where the answer has to be the same
  every time (`apps/bitbucket/src/modules/check/mergeCheck.ts`).
- **The cache is keyed by the hash of the filtered diff, never by the commit
  SHA**, so a push that only reformats a lockfile produces the same key, is
  answered from the cache, and does not ask the model again. Measured in
  production on 2026-12-21: two runs of the same diff with the same criteria
  took **18667 ms** when the answer came from the model and **7804 ms** when
  it came from the cache (`src/core/diffHash.ts`; keys
  `audit:{diffHash}:{contextDigest}` and `guide:{diffHash}`; the log is
  `docs/MEASUREMENT-LOG.md` § 3).
- Every independent read of one handler is in a **single `Promise.all`**; the
  prompt is measured **as it is sent**, and a message that still does not fit
  the 2,000-token budget is **not sent** — the check says the context did not
  fit and spends nothing (`apps/bitbucket/src/modules/check/pipeline.ts` and
  `src/llm/reasons.ts`; the budget of one call is `src/core/contextPacker.ts`).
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

**One product, eight surfaces, and nothing that acts on its own**
(the eight of `CLEARED.md` § 3).

| Surface | What a person does there |
|---|---|
| the pull request panel | reads the verdict, the things to fix, and what could not be told |
| the pull request card | the same verdict in a badge and one sentence |
| the **Lead modal** | reads the reading guide, and shows the drift of the requirements, **proposes** a decision, then **confirms** it in a second click |
| the **merge gate** | the only surface that may stop a merge |
| the **Pranata Trace** panel on a Jira issue | names the likely owner, shows the workload, offers **Assign to the owner** |
| the **Pranata Brief** panel on a Jira issue | reads the compiled brief, to be pasted into the pull request |
| the **Rovo agent** | asks one question and reads the verdict the panel shows |
| the **MCP server** | four read-only tools that answer the same questions for a program |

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
- The wording is written down once — in the `reasons.ts` of the modules that
  have one and in `src/core/decideModal.ts` for the Decide module
  (`CLEARED.md` § 8) — and the codes travel beside the sentences so a
  cause is in the logs without being a sentence of its own.

## 4. Potential impact (20%)

**It answers the question a team actually has: is this pull request about
the thing we asked for?**

- The brief of the Jira ticket and the decisions of the Confluence page are
  compiled into one envelope (`compile-pr-brief`), and the change is measured
  against it — a criterion that nothing in the diff addresses is named as
  uncovered.
- **The drift is separated from the error.** The rules of the drift live in
  `apps/bitbucket/src/modules/decide/requirementDrift.ts`, and the modal
  offers to **split** the new requirement off — the second click approves the
  pull request and posts the proposed follow-up (title, acceptance criteria,
  suggested owner) as a comment, so a release is not held for a change that
  was never asked for. Nothing is created outside the pull request: the
  split is proposed, and it is the Lead who carries it into the tracker
  (`apps/bitbucket/src/modules/decide/leadActions.ts`).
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
  **The history reaches the ranking as the brief.** The site app writes the
  history of the files it attributes into its own database
  (`apps/site/src/modules/trace/onBugCreated.ts`), and it compiles that
  history into the brief it hands to the pull request app — a person pastes
  the brief into the description of the pull request, and the check weighs
  the history when it ranks the diff
  (`apps/bitbucket/src/modules/check/pipeline.ts` → `bugHistoryOfBrief`).
  A file that has carried a bug is read first. The two apps keep two
  databases, because the platform does not let one app hold both a pull
  request scope and a site scope; the bridge between them is the envelope of
  text (`README.md`, `CLEARED.md` § 1).
- Every number the product could show is an **aggregate over
  `delivery_event` computed at read time**, never stored pre-computed.

**And it refuses to claim what it does not have.** No figure of a time saved
appears anywhere in this repository, because none has been measured. The
durations of the check handler have been measured: the cold run took
**18667 ms** and the warm run **7804 ms** — the cache answered **10863 ms**
faster, 58 % of the duration of the cold run — on pull request #6 of
`pranata-demo/pranata-demo`, in production 2.17.0, on 2026-12-21 03:22Z. The
credits of a run have not been measured: the AI meter of the platform is the
only source of truth for a credit, and it has not been read. The procedure
that produces them is written down (`README.md` § "Measuring Credits and
Handler Timings"), and the log they go into is `docs/MEASUREMENT-LOG.md`.
**The measurement of this submission:** the warm-and-cold pair of the check
handler — **18667 ms** from the model, **7804 ms** from the cache — in
production 2.17.0, on 2026-12-21 03:22Z, on pull request #6 of
`pranata-demo/pranata-demo`. The version comes from the deployment itself, and
the repository from the log line — `forge deploy list` shows the production
deployment of 2026-12-21T03:15:38.455Z, and the line carries the uuid of the
repository and the number of the pull request (`docs/MEASUREMENT-LOG.md` § 3).

## 5. Innovation (20%)

**The loop closes on itself, and it is entirely inside Atlassian.**

- The bug history of a file feeds the risk ranking of the next pull request,
  and the risk ranking decides how much of the diff the model is asked
  about — a file that has carried a bug is read first. The history is
  written by the site app, which reads the **module** a bug names and
  attributes the bug to the pull request that probably caused it, in its own
  delivery log (`src/core/traceEnvelope.ts`, `TRAIL_TAG = 'pranata:trail:v1'`
  — not the shape of the brief): the pull request app leaves the trail of a
  merged pull request in one comment on the pull request, and the person who
  reports the bug carries it into the description of the ticket. The history
  of the files then travels to the pull request app **inside the brief** — the
  same envelope that carries the acceptance criteria and the decisions — and
  the check weighs it (`apps/bitbucket/src/modules/check/pipeline.ts` →
  `bugHistoryOfBrief`). One contract, carried by a person, closes the loop.
- **Zero external egress.** Neither manifest declares an
  `permissions.external` block, no code reaches a host outside the platform,
  and the model calls go through Atlassian's own `@forge/llm` interface.
- **One product, two apps, because the platform says so** — and the split is
  read as a design constraint rather than a limitation: the app that reads
  pull requests holds no site scope at all, and the app that reads the site
  holds no pull request scope.
- **A judge can check the claim of honesty itself:** the **Pranata Trace**
  panel of a Jira issue reads **no pull request live from Bitbucket** — the
  site app may not read Bitbucket at all. It names a pull request **only when
  this app traced the bug to one itself**, out of its own `delivery_event`
  table and its own `pr_ownership` rows
  (`apps/site/src/modules/trace/bugPanel.ts`, `src/core/bugTrace.ts`), and it
  answers the question it *can* answer: who likely owns this bug.

## 6. Presentation (20%)

**One pull request, from held to cleared, in under five minutes.**

The recording will show one continuous run on real data — no mock-ups, no
cold start: the check **holds** the merge → the fixing commit **clears** it →
the Lead modal proposes and a second click decides → the Pranata Trace panel
names the likely owner and offers the one click that assigns → the overlap
radar names the files two pull requests share → the agent answers from the
same cached verdict and refuses to merge → an MCP client calls
`get-pr-clearance` → the degradation is shown on purpose → and the clearance
on the pull request closes the run with where the work stands, what it was
checked against and what it could not be told
(`docs/DEMO-BEATS.md`).

The data is seeded and the app is pre-warmed before the recording, so the
first frame is an answer rather than a spinner
(`README.md` § "The Five-Minute Demo"). No performance figure appears in the
video: the recording claims no number, and the measured figures live in
`docs/MEASUREMENT-LOG.md`.

**Link to the video:** `—` *(public, under five minutes, English — the link is
written into `docs/MEASUREMENT-LOG.md` § 5 once the recording is published)*

## 7. The bonus prizes

### Bonus 1 — Best Agents (Rovo)

The app ships a **Rovo agent** ("Pranata Check") that answers **one**
question — what did the check find in this pull request — **out of the app's
own cache**: it reads the verdict the check wrote, so it makes **no model
call at all**. The cache of the check itself was measured in production on
2026-12-21 — the cold run took **18667 ms**, the warm run **7804 ms**
(`docs/MEASUREMENT-LOG.md` § 3). The answer is the verdict the Bitbucket
panel shows; the agent names only the files and Jira keys the action
returned; it says `unknown` when the action could not tell; and it **never**
approves, merges, assigns, sends back or splits — a request to do any of
those is refused in one sentence, and the verdict is shown with the refusal
only when the request carries an explicit confirmation.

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

**And the tools ship with their skills, in the open.** The repository carries
two agent skills next to the tools, because a tool an agent cannot be told when
to call is a tool it will not call:

| Skill | What it teaches an agent to do |
|---|---|
| `skills/pranata-ship/SKILL.md` | prepare a pull request against a Jira ticket: call `compile-pr-brief`, audit the local diff against the criteria, the rules and the out-of-scope items, carry the envelope into the description **verbatim**, then read `get-pr-clearance` and fix what holds the pull request until `status` is `READY_FOR_LEAD` |
| `skills/pranata-triage/SKILL.md` | trace a bug to the pull request that caused it: call `find-probable-cause` for the merged pull requests that touched the same files, carry the trail into the bug ticket, and report the cause and its author |

Both are plain Markdown the judge can read, and both state the rules the tools
keep: read-only, no model, no credit, never a `pass` for a silence.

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
`docs/JUDGE-GUIDE.md` § 6.

### Bonus 3 — Best apps with Teamwork Graph integration

The bug panel reads the **workload of the likely owners from the Teamwork
Graph**, and it reads it **as the person looking at the panel** — the graph
is a user-context API, and a trigger has no person to answer as. The panel
does not stop at one name: it ranks the **three** people who carry the tickets
about the module the bug names, then reads the **three workloads in parallel**
(one `Promise.all`, `apps/site/src/modules/trace/bugPanel.ts`), and when the
first candidate already carries `OVERLOAD_THRESHOLD` work items
(`src/core/bugTrace.ts`) it says so and points at the candidate who carries
less — *"The likely owner is already carrying more than the panel recommends,
and this person carries less."* (`apps/site/src/modules/trace/reasons.ts`).
When the graph read is denied, the product falls back to the Jira REST API and
**says where the workload came from** (*"The Teamwork Graph did not answer, so
the workload comes from Jira."*); when Jira is denied too, it fails and
**never as an empty list** — "this person has no work" would be a lie, and
"we could not read it" is not.

*Where:* `apps/site/src/data/twgClient.ts`, `apps/site/src/modules/trace/bugPanel.ts`,
`src/core/bugTrace.ts`, `apps/site/src/data/twgFallback.test.ts`.

### Bonus 4 — Best Marketplace published app

**Status:** both listings are with Atlassian.

| Listing | Ticket | State |
|---|---|---|
| *Pranata* — the site app (Jira, Confluence) | `ECOHELP-196000` | Waiting for Atlassian |
| *Pranata Bitbucket* — the pull request app | `ECOHELP-195876` | Waiting for Atlassian |

A valid review ticket is what this prize asks for; the live listing follows
when Atlassian approves it. The listing copy, the answers of the Privacy &
Security tab and the console steps of the resubmission are written down in
`MARKETPLACE.md`.

## 8. What the product does not do

Four things are outside it on purpose, and each of them is a decision the
platform forced rather than a hole behind a claim.

Every path in the last column is written from the root of the repository, the
same convention as § 9 — so a row can be pasted as it stands.

| It is not there | Why | Where it is decided |
|---|---|---|
| a delivery dashboard on a Jira project | the delivery events are written by the pull request app, in the pull request app's own database, and a Jira page lives in the site app, which may not read that database. The counts are computed from `delivery_event` at read time wherever they are shown | `CLEARED.md` § 7 |
| a pull request named on the Jira issue panel **when this app did not trace the bug to one** | the site app may not read Bitbucket — the platform forbids both scopes in one app — so the panel names the **likely owner** instead, measured, with the workload and a one-click assignment. It names a pull request **only when this app traced the bug to one itself**, out of its own `delivery_event` table | `apps/site/src/modules/trace/bugPanel.ts`, `src/core/bugTrace.ts` |
| a live read of the ticket from the pull request app | that app declares no Jira scope, so the ticket and its comments cannot be read there. The **criteria** reach it as the brief, carried by a person into the description of the pull request, and the criteria drift is read from that brief against the brief the first check kept at the open | `CLEARED.md` § 3, `apps/bitbucket/src/modules/decide/requirementDrift.ts` |
| any figure of a time saved | none has been measured. The durations of the check handler have been: the cold run **18667 ms**, the warm run **7804 ms**, in production 2.17.0, on 2026-12-21 03:22Z. The credits of a run have not been read. The procedure is written down | `docs/MEASUREMENT-LOG.md` § 3 |

## 9. The form, field by field

| Field | What to put |
|---|---|
| Title | *Pranata — PR Context Engineering for Atlassian* — 46 characters |
| Tagline | the one sentence of `MARKETPLACE.md` § "The Devpost submission" → "Tagline" — 109 characters |
| Description | the text of `MARKETPLACE.md` § "The Devpost submission" → "Description" |
| Category | Apps for Software Teams |
| Installation link | the public link of the **Pranata Bitbucket** evaluation copy (`README.md` § setup, step 8) — `https://developer.atlassian.com/console/install/4aa12408-e355-438e-9b8a-8f67ddb321cd?signature=AYABeNh2k849m32K%2FaK0EBF8w%2F4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjMnuV%2Bo3ffkDImXMsC5q5wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJEn5RmKpX1R4yPpOQIBEIA7PMNoV%2FjdZYtupfnZUPSPYNEOevRDOHsccZtrMtnPBbUyDtvv%2Fjm1BaXspHRRZyI28lZlr2ZFiyW3gYIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE3F4Pw%2BEx1HomAC%2BlRKg37AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjtPbPRg4TqTMy1tuAgEQgDvlci1xd1Wb3xyTf7iaSrV%2FGm%2FSmFNuo0tby6kN5WsR6hnIGCpJJIURhK6AixWkXc%2Bv09dWUNK4NQgLVgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVHeaQJc5g3nKXxYmyY4RxUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxW1RaO0bdxMg3htYwCARCAOxSfI67TK2uvpFWvLZpt2lPZ75OiMxYX%2BEJsrQwSQ3cRQ5wIZIHy1c4znM8jGKH6oLwKWTnSzATi6PAOAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEFxCI52BLfXv0ibS%2FG7X0n%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKuyovsLdyW%2FllGtqNz5FCI216%2F0sj3rxT6PuVExlhrk%2BJLKmuha3R1SXQqflc%2FF1hUtyVEruUyYs1YnkFK2PG85H4%3D&product=bitbucket` |
| Instructions | the public link of the **Pranata** evaluation copy — `https://developer.atlassian.com/console/install/ee18bfa7-00a1-4748-b4e2-48d2477ecf54?signature=AYABeFuWYXrg3daUCqG79%2F2YalwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCiWV%2BxYaMJq%2BfDsKSBAGbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJwMzeG8ssUc7uxwaQIBEIA7HS7p3Dfc%2FFYi%2F5AxerHnEmTJD15h0YxhyeheF4iLZL0FUMVeTqSQdLFeIjRot%2BKvqw0RrQM4wtuw75kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHOklCKaj%2FfnqhnnYDHUihDAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM1ReVfS3BGymHtzpSAgEQgDuuCebp2gSsZkJQjoETuqcaiAsR9CUwDgg1dJy1Uht8wECfuu%2BXlf%2BTQnglClnRVrgMPJfrVYgLGLU4QQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAc9gEOj7vLBQmdZR9YXnSQcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzv4rbFxROkNjLNjV0CARCAO0NRHaWBB%2FsCRL70dWe0FOXkRCBVykmzB7w6li%2FRAlG8JG6NpqpM%2BqnsH9KVNAYSN%2B4XsnoA%2BatyUX1xAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJ5ms6LWSsB9BQtdcZoN%2FoL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIlVc5mwO3J%2BH01%2BcN7rx21wfqRVRGKBQTEjyi7yCIR9pSGiYzhA7W52hYt5oNaOlPZ7pXVEuGoNphq4Np4Ib91YWg%3D&product=jira&product=confluence` — **and** `docs/JUDGE-GUIDE.md` — a judge needs both apps and the seed data |
| Technologies | Forge, `@forge/llm`, `@forge/kvs`, `@forge/sql`, `rovo:agent`, `rovo:mcp`, Teamwork Graph, Jira REST fallback |
| Repository | `https://github.com/maziazi-labs/pranata` |
| Privacy policy | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |
| Terms of service | `https://github.com/maziazi-labs/pranata-policies/blob/main/TERMS.md` |
| Support page | `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md` |
| Video | `—` — the public link of the recording, once it is published (`docs/MEASUREMENT-LOG.md` § 5) |
| The bonus prizes | § 7 of this document, one paragraph each |

Every path in this table is written from the root of the repository, so the
row can be pasted into the form as it stands; the sections it names are the
sections of this repository's own documents.

## 10. The checklist before the submission is sent

- [ ] The whole suite is green at the commit that is submitted:
      `npm run typecheck`, `npm run lint`, `npm test`.
- [ ] The two installation links work, and the second one is in the
      instructions field with the seed data.
- [ ] The video is **public**, **under five minutes**, narrated, and shows
      one continuous run.
- [ ] Every number in the write-up comes from `docs/MEASUREMENT-LOG.md`.
- [ ] The Marketplace review ticket link is in § 7, or the listing link is.
- [ ] The five criteria and the four bonuses each have a paragraph that a
      judge can follow to a file.
- [ ] The submission is sent before **22 December 2026, 12:00 pm PT**.
