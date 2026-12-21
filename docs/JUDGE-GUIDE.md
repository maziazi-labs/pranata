# The judge's guide to Pranata

This guide takes you from an empty Atlassian site to a pull request that
Pranata has answered, and then to the four situations where it has to admit
what it could not see. It assumes nothing but the product and a Bitbucket
workspace.

**Time:** about twenty minutes to install and seed, five minutes to watch.

**The whole product is two apps, and both are needed.** The platform does not
let one Forge app hold a pull request scope and a site scope at the same
time, so Pranata is published twice: *Pranata Bitbucket* reads pull
requests, and *Pranata* reads Jira and Confluence. The installation links
for both are in `../README.md` § "Setup & Local Development", step 8 — the
submission carries the public **Pranata Bitbucket** link in the
installation-link field and the public **Pranata** link in the instructions
field.

**If a link refuses you.** The production links are scoped to one
organisation, the one that owns the demo site. A judge outside it may be
refused the install. Two ways out: install from source, which is § 2
below, or use the **public evaluation links** — an app that is submitted to
the Marketplace cannot be shared through a public installation link, so
Atlassian asks for an unlicensed evaluation copy per app, registered with
`forge register` and set to the Distribution status **Sharing (anyone with
the installation link)**. The public links are written down in
`../README.md` § setup, step 8, and in `MEASUREMENT-LOG.md` § 6.

---

## 1. What you need before you start

| Requirement | Why | If it is missing |
|---|---|---|
| An Atlassian developer site with **Jira**, **Confluence** and **Bitbucket** | the product reads all three | the app installs, but there is nothing to read |
| **Rovo enabled** on the site | the model calls need it | the deterministic checks and the merge gate **keep working**; the AI part reports `unknown` with the reason |
| A plan that has **custom merge checks** (a paid Bitbucket plan) | Bitbucket decides whether the gate runs at all | on a plan without them the check is **never added** and the merge gate never runs. Everything else — panel, card, comments, agent, MCP tools — still works |
| An **Org Admin** who can approve granular scopes | the Teamwork Graph scopes | the graph read is denied and the workload falls back to the Jira REST API, **and the panel says so** |
| **Node.js 22** and the **Forge CLI ≥ 13.3.0** | to deploy from source | — |

## 2. Install from source

```bash
git clone https://github.com/maziazi-labs/pranata.git
cd pranata
npm install
forge login          # log in as the account that owns the site
```

Lint **each app from its own directory** — the repository root holds no
`manifest.yml`, and `forge lint` reads the manifest of the app it runs in:

```bash
cd apps/site && forge lint -e production
cd ../bitbucket && forge lint -e production
```

Then run the checks the repository runs, so you know the state you start from:

```bash
npm run typecheck
npm run lint
npm test
```

## 3. Deploy and install both apps

Each app is deployed from its own directory, and each is installed into the
product it lives in.

`forge register` comes first: it creates the app in the developer console, and
an app that is not registered cannot be deployed. Run it once per app.

```bash
# the pull request app — "Pranata Bitbucket"
cd apps/bitbucket
npm install
forge register
forge deploy
forge install --product bitbucket --site https://bitbucket.org/<your-workspace>

# the site app — "Pranata"
cd ../site
npm install
forge register
forge deploy
forge install --product jira
forge install --product confluence
```

Two things to know while you do this:

- **The site app is installed into both products**: **Jira** for the issue
  panel and the Teamwork Graph, **Confluence** for the architecture pages it
  reads. Installed into Jira only, the Confluence half of the context stays
  unreadable.
- **An Org Admin has to approve** the two granular graph scopes
  `read:graph:issue:jira` and `read:graph:user:atlassian`. If they are
  declined, the product still answers; it answers from the Jira REST API and
  says where the workload came from.

`forge tunnel` runs **one app at a time**, from the directory of that app.

## 4. Enable the merge check — the order matters

The app *registers* a custom merge check; Bitbucket decides whether it runs.

1. **Install the app first.** The table of custom merge checks only appears
   once a Forge app that provides one is installed.
2. **Workspace settings → Workflow → Custom merge checks → Enable.**
3. **Repository settings → add the check for a target branch.** The
   repository-level check is what actually fires — measured on a workspace
   where only the workspace-level configuration existed, the check never ran.

On a plan that has custom merge checks but not the *Required* option, the
check is **recommended**: it runs, it reports, and it never blocks a merge.
That is the platform's rule, not a defect of the app.

## 5. Seed the data the product reads

| What | What it has to hold | Why |
|---|---|---|
| A **Jira ticket** | explicit **acceptance criteria**, and a title or description that names the key | the criteria are what the change is measured against |
| A **Jira Bug** | text that names a **module** of the change (`src/core`, or the files it names) | the bug panel names the likely owner out of the issues that mention that module |
| A **Confluence page** | headings that carry the words of the ticket's title or summary | the decisions of the page are the rules the diff is checked against |
| A **Bitbucket repository** | source files **and a `tests/` directory** | the deterministic check looks for a changed source file with no changed test beside it |
| A **pull request** | its description carries the **brief** — see below | the criteria are read out of the description of the pull request |

### Stage the brief in the description of the pull request

The Check module reads the acceptance criteria out of the **description of
the pull request**, in one of two ways.

**The envelope the site app compiles** — open the Jira issue, open the
**Pranata Brief** panel, copy the envelope out of its code block, and paste the whole envelope into
the description of the pull request, unchanged, including the two markers
that open and close it:

```
<!-- pranata:brief:v1 issue=PROJ-114 digest=… compiled=… -->
…
<!-- /pranata:brief -->
```

**Or a plain section, written by hand** — this shape is read as a brief too:

```markdown
## Acceptance Criteria (PROJ-114)
- [ ] [AC-1] Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.
- [ ] [AC-2] Currency conversion logic must remain in `src/billing/`.
```

A pull request whose description carries no criteria holds no contract, and
the app says so instead of pretending.

## 6. The MCP tools — how a client connects

The product ships **four read-only MCP tools**. They are served by the
**app's own endpoint**, and the product is two apps, so there are two
endpoints:

```
https://mcp.atlassian.com/forge/<app id>
```

`<app id>` is the **UUID part** of the app's `app.id`: the manifest writes
the id as `ari:cloud:ecosystem::app/<uuid>`, and the endpoint takes the
`<uuid>` after the last `/`.

| App | `app.id` in the manifest | the endpoint |
|---|---|---|
| *Pranata (Bitbucket)* — the pull request app | `ari:cloud:ecosystem::app/11d23f12-7b9b-4676-8b64-932039de18c7` | `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` |
| *Pranata* — the site app | `ari:cloud:ecosystem::app/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` | `https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` |

An app installed from source gets **other** ids — they are generated when the
app is created — so the endpoint is read from the manifest of the app that was
installed (`app.id` in `apps/bitbucket/manifest.yml` and
`apps/site/manifest.yml`). There is **no shared address**: a client pointed
at another app's id gets that app's tools, and only those.

**Step 1 — an administrator opens the tools for the installation.** They are
off by default. In the Atlassian admin console: *Apps → Sites → Connected
apps → the app → Tools*, and switch the tools of the app on.

**Step 2 — the client connects, and the person signs in.** The endpoint
speaks OAuth 2.1 with PKCE; the client runs the flow against Atlassian and
the person signs in as a user of the site. The discovery document of the
endpoint is

```
https://mcp.atlassian.com/.well-known/oauth-protected-resource/forge/<app id>
```

Until the client holds a token, the endpoint answers `401` with a
`WWW-Authenticate` header that names the resource metadata — that is the
answer of an unauthenticated call, and it is what a client shows before the
sign-in.

The OAuth scopes are the ones the endpoint itself lists, in `scopes_supported`
of that discovery document. The two endpoints of Pranata answer with the same
list: `read:me`, `read:account`, `offline_access`, `email`, `read:jira-work`,
`write:jira-work`, `search:confluence`, `read:confluence-user`,
`read:page:confluence`, `write:page:confluence`, `read:comment:confluence`,
`write:comment:confluence`, `read:space:confluence`,
`read:hierarchical-content:confluence`, `write:component:compass`,
`read:component:compass`, `read:scorecard:compass`,
`write:scorecard:compass`, `read:event:compass`, `read:metric:compass`,
`read:all:twg` and `write:all:twg`. A client that asks for anything else is
refused at the authorize step, so a client that asks for a scope the endpoint
does not list — the pull request scopes of the pull request app, or the
`read:graph:*` scopes of the site app — fails to connect.

The permissions the **app** holds are a different thing — they are in
`permissions` of the manifest, and they are what the app may read on the
site. The **tools** are read-only whatever the app holds: none of them
writes, runs a model or spends a credit.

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

**Step 3 — call a tool.** The four are `get-pr-clearance`, `get-reading-guide`,
`find-probable-cause` and `compile-pr-brief`; the first three live in the
pull request app and the last in the site app. The one to call first is
`get-pr-clearance`, which names the pull request with the repository UUID and
the number of the pull request:

```
get-pr-clearance({ repoUuid: "<uuid>", prId: 45 })
```

Two more arguments are optional: `detailLevel` — `compact` or `full` — and
`filePath`, the one file to narrow the answer to.

It answers with the compact payload of the check — the outcome, the badge,
the status, the reason, the findings, the gaps, their counts, the artifact of
the answer and the degradation list:

```json
{
  "outcome": "fail",
  "badge": "Holding",
  "status": "NEEDS_FIX",
  "reason": "Holding — 1 thing to fix first",
  "findings": ["…"],
  "findingCount": 1,
  "gaps": [{ "message": "…", "files": ["src/check/pipeline.ts"] }],
  "gapCount": 1,
  "artifact": { "ref": "pr:<uuid>:45:state", "commitSha": "…", "decidedAt": "…" },
  "degraded": []
}
```

`outcome` is one of `pass`, `fail`, `unknown`, `skipped`; the badge is the
word the panel shows for the status below — `Cleared`, `Holding`,
`Checked with gaps`, `Sent back`, `Behind main`, `Merged`; the status is
the state the app keeps for the pull request — one of `READY_FOR_LEAD`,
`NEEDS_FIX`, `CHECKED_WITH_GAPS`, `RETURNED_FOR_FIX`, `OUTDATED_WITH_MAIN`,
`MERGED`. When the app keeps no state for the pull request yet, the tool
answers with the failure `not_checked` instead of a payload, and the panel
shows `Not checked`. When the state could not be read, the tool answers with
the failure `store_unreadable` and the panel shows `Unknown`. Neither of
those badges reaches this answer.

In this answer, the two lists of findings and gaps are capped at five, and
each carries its total beside it, so a caller can tell that a list was cut.
A caller who may not read the pull request gets one sentence — never the
data, and never a hint whether the pull request exists.

## 7. The five-minute walkthrough

Open these, in this order. No number is claimed anywhere in it — what the app
says on the screen is the evidence.

| # | Open | What must be visible |
|---|---|---|
| 1 | the pull request, and the **Pranata Check** panel | the deterministic check names what it could prove from the diff and the repository, the status card carries the same verdict in one line, and the merge check **holds** the merge |
| 2 | the same pull request after the fixing commit | the hold is lifted; the check reports what it could not tell rather than a `pass` — the ticket is unreadable in that app — and the merge is no longer held |
| 3 | the **Lead modal** on the pull request | the headline, the findings, and the drift of the requirements — read from the brief of the description against the brief the first check kept at the open. It is `unknown` where the criteria cannot be placed: the description carries no brief, the brief carries no moment of its compilation, or the snapshot of the open is missing while the brief was compiled after the pull request was opened. Otherwise it names the criteria that drifted. **Approve & split the rest** *proposes*, and a second click *decides* and posts the follow-up as a pull request comment |
| 4 | a Jira **Bug** that names a module | the **Pranata Trace** panel names the **likely owner**, shows their workload, and offers **Assign to the owner** |
| 5 | a pull request that touches the files the merged one changed | the overlap radar comments on it **which files the two share**, and moves it to "behind `main`" |
| 6 | the pull request again, and its **clearance** | the comment the app wrote on the pull request says where the work stands, what holds it, what the diff was checked against and what it could not be told, with the reason, while the deterministic part still runs |

## 8. The four degradations, one at a time

Turn each dependency off deliberately, open a pull request, and read the
state of the check from the panel. A check that cannot read a dependency must
say so — `unknown` or `skipped`, **never a pass, and never a merge block**.

| # | Turn this off | What must be visible |
|---|---|---|
| 1 | **Rovo** (disable it for the site) | the AI part reports `unknown` with the reason that the AI is not enabled; the deterministic part still runs; the merge gate still answers |
| 2 | the **Teamwork Graph scope** (decline it at install, or use a site without it) | the workload is read from the Jira REST instead, and the answer says where it came from; it never says the person has no work |
| 3 | **Confluence** (or link a pull request to no page) | the architecture context is reported as unreadable; the check does not claim the code matches the design |
| 4 | the **SQL history** (a brand-new site has none) | the check runs; the absence of bug history is not treated as a failure |

And one that is not a switch: open a pull request that changes more files
than a review can hold. The check must still finish, and the text it sent to
the model must say **what it left out** — a compacted diff is never presented
as the whole change.

## 9. What is outside the product, and why

| It is not there | Why |
|---|---|
| A pull request named on a Jira issue panel | the site app may not read Bitbucket — the platform forbids a site scope and a pull request scope in one app. The panel names the **likely owner** instead, measured, with their workload, and one click that assigns the bug. |
| A live read of the ticket from the pull request app | that app declares no Jira scope, so the ticket and its comments are unreadable there. The **criteria** reach it as the brief in the description of the pull request, and the criteria drift is read from that brief against the brief the first check kept at the open. |
| A delivery dashboard on a Jira project | the delivery events are written by the pull request app, in its own database, and a Jira page lives in the site app, which may not read that database. The counts are computed from `delivery_event` at read time wherever they are shown. |
| A number about time saved, and the credits of a run | the durations of the check handler are measured: the cold run took **18667 ms** and the warm run **7804 ms**, in production 2.17.0, on 2026-12-21 03:22Z, on pull request #6 of `pranata-demo/pranata-demo` — the log of the two runs is `MEASUREMENT-LOG.md` § 3, where the version comes from the deployment itself (`forge deploy list`) and the repository from the log line, which carries its uuid and the number of the pull request. No figure of a time saved has been measured, and the AI meter of the platform — the only source of truth for a credit — has not been read. The procedure is in `../README.md` § "Measuring Credits and Handler Timings". |

## 10. Where to read more

| Document | What it holds |
|---|---|
| `../CLEARED.md` | the specification: the loop, the surfaces, the verdict and the gate, the degradation contract, the data |
| `../README.md` | the product, the setup, the runbooks of the demo and the measurement |
| `../MARKETPLACE.md` | the listing copy and the console steps of a resubmission |
| `RUBRIC-EVIDENCE.md` | every scenario a reviewer can run, and which of them has been observed |
| `../AGENTS.md` | the rules an agent works under in this repository |

**On the MCP tools.** § 6 of this guide — "The MCP tools — how a client
connects" — is the section that owns them. It tells a judge how to point a
client at the app's own endpoint, what an administrator has to switch on
first, and what the client is authorised to ask for.
