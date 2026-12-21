# Pranata — PR Context Engineering for Atlassian

Context-aware pull request clearance and post-merge ownership attribution built natively on **Atlassian Forge** for [Codegeist 2026](https://codegeist2026.devpost.com/) (*Apps for Software Teams*; bonus categories: *Best Agents*, *Atlassian MCP*, *Teamwork Graph*, *Marketplace*).

## Two apps, one product

The Atlassian platform does not let one Forge app hold a pull request scope and a site scope at the same time: an app that reads Bitbucket may not read Jira, Confluence or the Teamwork Graph, and an app that reads a site may not read Bitbucket. The rule is the platform's, not Pranata's, and it is measured — the lint of a manifest that mixes the two families refuses it.

The rule has an exception, and Pranata does not use it. The **Global Apps** early access programme lets one app hold both families, and Atlassian has confirmed that an app built on it is accepted for judging — but such an app **cannot be published to the Marketplace** until the programme reaches Preview, so it would forfeit the published-app prize. **Two normal apps are both publishable**, and that is half of what the split buys.

Pranata is therefore **two normal apps on GA features**, each published as its own Marketplace listing:

| App | Directory | What it owns | Scopes |
|---|---|---|---|
| **Pranata Bitbucket** | `apps/bitbucket` | **Check**, **Decide**, **Watch** and the merge gate on a pull request; the **Trace** fan-out that records merge ownership | `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`, `storage:app` |
| **Pranata** | `apps/site` | The **Pranata Trace** panel a Jira issue carries: it names the **likely owner** of a bug — the people who carry the Jira issues that mention the module the report names — shows their workload, and offers the one click that assigns the bug to them. It names the pull request **only when this app traced the bug to one** — the pull request app lives in the other app, which this app may not read | `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:graph:issue:jira`, `read:graph:user:atlassian` |

The two apps **share no storage**: each has its own database and its own installation, and neither may read the other. What carries the context from one app to the other is a **text envelope** — `pranata:brief:v1` — that the site app compiles out of the ticket, the page and the bug history, and that a person pastes into the description of the pull request. The pull request app reads that envelope out of the description and audits the diff against it.

What still cannot be built is written down rather than hidden: the pull request app may not read Jira, so the ticket, its comments and the Confluence page are **unreadable there**, and the check says `unknown` with that reason while its deterministic part still runs. The site app may not read Bitbucket, so a pull request is **not named** on a Jira panel unless the site app traced the bug to one.

## Why Pranata

Context for a pull request lives in **Jira** (tickets and acceptance criteria) and **Confluence** (architecture decisions), while code review happens in **Bitbucket**. **Pranata** bridges that gap across a four-stage closed loop (**Check → Decide → Watch → Trace**):

1. **Check** — Checks acceptance criteria alignment, test evidence, and mixed intent before review, blocking merges via `bitbucket:mergeCheck` when holding.
2. **Decide** — Orders diffs by risk, surfaces requirement changes after PR creation, and supports two-click Lead decisions (*Approve & split the rest* or *Send back with fix plan*).
3. **Watch** — Detects file overlaps when `main` advances so authors can rebase early, alongside a stale-PR watchdog.
4. **Trace** — Records compact merge ownership in Forge SQL and feeds the bug history back into Check. The attribution of an incoming bug lives in the site app, which may not read a pull request: it reads the **module** a report names, and it never names a pull request it has not seen. The **owner** it names is the person who carries the most of the Jira issues about that module — measured, not guessed — and the panel offers the one click that assigns the bug to them.

```
     Check ──► Decide ──► merge ──► Trace
       ▲                                 │
       │          Watch                  │ bug arrives,
       └──────── (main moved) ◄──────────┘ attribution points
                                           at a module
```

Trace feeds back into Check, and the loop closes on the **brief**. A bug that is filed gives the site app the history of the files it names; the site app compiles that history into the brief; a person pastes the brief into the description of the next pull request that touches one of those files; and the check weighs the history when it ranks the diff — a file that has carried a bug is read first. The two apps keep two databases, and the bridge between them is a short envelope of text that a person carries.

### Native Atlassian Forge Architecture

Atlassian Forge is not a webhook bridge—it is the complete serverless foundation (**Runs on Atlassian**, zero external egress outside `*.atlassian.com` and `*.bitbucket.org`):

1. **Backend Runtime & Orchestration** — Node.js/TypeScript `function`, Bitbucket/Jira `trigger` handlers (single fan-out handler on `avi:bitbucket:fulfilled:pullrequest` for Trace + Watch), and `scheduledTrigger` for stale-PR checks.
2. **Enforcement Gate** — `bitbucket:mergeCheck` directly blocks Bitbucket merges while deterministic checks hold, reading `@forge/kvs` only (0 LLM, 0 REST, 0 SQL).
3. **Storage & Memory** — `@forge/kvs` (ephemeral PR state, open-PR index, and composite-keyed audit cache) + `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, and `file_bug_history`).
4. **UI & AI Host** — Bitbucket PR overview panel, status card, and Lead decision modal; the Jira bug-trace issue panel; `@forge/llm`, `rovo:agent`, and `rovo:mcp`.
5. **Cross-Product Context** — Bitbucket REST APIs: the read a person triggers asks the platform **as that person** (`asUser()`), and the trigger handlers and the writes of the clearance use the app grant (`asApp()`); Jira and Confluence reads in the site app are `asUser()`, so a read answers for the person who is looking, plus `requestTeamworkGraph()` (`asUser()` in UI resolvers and Rovo actions, with automatic Jira REST fallback).

### Hybrid AI Architecture (`@forge/llm` + Rovo) & Context Engineering

Pranata separates AI responsibilities into three lanes to balance automation, cost control, and conversational/agent access:

- **Programmatic Lane (`@forge/llm`, `llm` module):** Event- and button-driven reasoning (`Check`, `Decide`, `Watch`, `Trace`). Uses Claude Haiku (`claude-haiku-4-5-20251001` / `claude-haiku-5-5`) for classification and ranking, and Claude Sonnet (`claude-sonnet-4-6` / `claude-sonnet-5`) for **Decide** reading guides—without default `temperature`/`top_p` parameters. Structured JSON outputs are enforced via single-tool `tool_choice` and validated by a TypeScript grounding gate (discarding findings outside `changedFiles`), using static-first prompt ordering and composite cache keys (`audit:{diffHash}:{contextDigest}`).
- **Conversational Lane (`rovo:agent`):** User-initiated Rovo Chat assistant (*Pranata Check*) whose actions read cached KVS verdicts as a single source of truth — the cache answers the second run of the check without asking the model again: **7804 ms** against **18667 ms** for the cold run, measured in production on 2026-12-21 (`docs/MEASUREMENT-LOG.md` § 3).
- **Tool Lane (`rovo:mcp`):** Exposes 4 MCP tools—3 outcome-oriented ones in the pull request app (`get-pr-clearance`, `get-reading-guide`, and `find-probable-cause`) and 1 in the site app (`compile-pr-brief`)—each with a description that states its purpose, when to call it, its limits, its parameters and its output, compact default responses (< 300–400 tokens, progressive disclosure via `detailLevel` and, for the pull request tools, `filePath`), and recoverable error objects. (The things to fix are shown in a code block, so their text can be selected and copied by hand, and that copy is not claimed as MCP.)

### The Deterministic Core & Degradation Contract

- **Deterministic (`src/core/`, zero `@forge/*` imports):** File filtering, test-file correspondence, deterministic mixed-intent heuristics, section-aware Jira/Confluence slicing (`contextSlice.ts`), 3-tier auto-compaction (`contextPacker.ts`, a caller-set risk-weighted token budget — the model call's own budget is 2,000 tokens and the caller shares it — with `[ELIDED: N lines]` / `[COMPACTED: N other files summarized in diffstat]` / `[COMPACTED: N other files not listed]`, plus the bare `[COMPACTED]` that a budget too small for a count leaves behind), time-decayed risk ranking (`riskRank.ts`), set intersection, and SQL lookups.
- **Two elision vocabularies, one per stage:** `filterCleanDiff.ts` writes "… N diff lines elided from *path* (per-file budget: M lines) …" into the diff it hands on, and `contextPacker.ts` writes the `[ELIDED: N lines]` / `[COMPACTED: …]` markers into the text it packs. Both can appear in the same prompt, because the packer is fed the filter's output.
- **Advisory vs. Blocking:** Only deterministic failures block `bitbucket:mergeCheck`; `@forge/llm` findings are strictly advisory.
- **Degradation:** If Rovo/`@forge/llm` is disabled, TWG permissions are missing, Confluence is unavailable, or SQL history is empty, checks report `unknown` or `skipped` with an explicit reason — never a silent pass and never a crash.

## Architecture

```mermaid
flowchart LR
  subgraph Jira["Jira site"]
    TI[Ticket<br/>acceptance criteria]
    IP1["Pranata Brief panel<br/>resolver"]
    IP2["Pranata Trace panel<br/>resolver"]
    AGENT["Rovo agent<br/>Pranata Check"]
    MCP2["MCP server<br/>compile-pr-brief"]
  end

  subgraph BB["Bitbucket site"]
    PR[Pull request<br/>diff · title key]
    PNL["Pranata Check panel<br/>Check verdict"]
    GATE["bitbucket:mergeCheck<br/>deterministic gate"]
    MCP1["MCP server<br/>clearance · guide · cause"]
  end

  subgraph SiteApp["apps/site — site scopes"]
    BR[Brief compiler<br/>+ context slice]
    TR[Trace attribution<br/>owner from module]
    TWG[["Teamwork Graph<br/>atlassianUserAssignedJiraWorkItems"]]:::graph
    JREST[["Jira REST<br/>fallback"]]:::fb
    SQLS[(Forge SQL<br/>file_bug_history)]
  end

  subgraph PrApp["apps/bitbucket — pull request scopes"]
    CHK[Check pipeline]
    LEA[Lead decision]
    WT[Watch overlap]
    TRC[Trace fan-out]
    KVS[(KVS<br/>verdict · cache)]
    SQLP[(Forge SQL<br/>pr_ownership)]
  end

  TI --> BR
  IP1 --> BR
  PR --> CHK
  CHK --> GATE
  CHK --> PNL
  LEA --> PR
  WT --> PR
  TRC --> SQLP
  SQLS -. "the site app writes the history of the files;<br/>it reaches Check as the brief" .-> CHK
  SQLP -. "the pull request app's copy stays there;<br/>the site app reads its own, from the trail" .-> TR
  TI --> TR
  IP2 --> TR
  TR --> TWG
  TWG -. "denied / empty" .-> JREST
  TR --> SQLS
  AGENT --> KVS
  MCP1 --> KVS
  BR --> MCP2

  classDef graph fill:#1f6feb,stroke:#0b3d91,color:#fff
  classDef fb fill:#57606a,stroke:#30363d,color:#fff
```

**How to read it.** Two Forge apps, each holding one scope family, because the platform refuses a manifest that mixes them. Solid arrows are flows that exist today — a read, a write, or a surface a person opens. The dashed arrows are the two places where the split costs something, and both are written down in this README rather than hidden: the site app writes the history of the files into `file_bug_history`, and the check that ranks a diff is in the other app, so that history reaches it as **the brief** — the site app compiles it into the envelope, and a person pastes the envelope into the description of the pull request; and the pull request app writes `pr_ownership` when it merges a pull request, and the site's attribution cannot read **that** table — it reads its own copy, which it writes from the trail that a person carried into the ticket, so the attribution finds a candidate once the trail is carried. What a person carries is the contract of the bridge: a short envelope of text, and the whole of it.

**The five surfaces read what already exists, and each from a different place.** One of them can go further, and the table says which:

| Surface | What it answers from |
|---|---|
| Rovo agent, `Pranata Check` | the stored verdict (`readPrState`). It **reads** — the action it calls is a read (`actionVerb: GET`), so when the store holds none it says the check has not run yet, and the check is run from the pull request panel |
| `get-pr-clearance` | the stored verdict (`readPrState`) |
| `get-reading-guide` | the reading-guide cache the Decide module wrote, keyed by the diff hash (`readLastLlmRun`, `readGuideCache`) |
| `find-probable-cause` | the ownership table, through the same attribution query the site's bug-created trigger uses (`topBugAttribution`) |
| `compile-pr-brief` | **compiles the ticket when it is called** — a live compile over Jira and Confluence, because a brief is about an issue rather than a pull request. It calls no model |

The three MCP tools and the brief compile call no model at all: a verdict is a conclusion the check already reached, a guide and an attribution are evidence read fresh from storage, and a brief is a compile over records. The agent reads too — its action is a read, so it reaches the model never, and a pull request nobody checked yet is reported as not checked, with the place where the check is run beside it.

## Tech Stack

- **Platform & Language:** Atlassian Forge (`nodejs22.x`), TypeScript (`strict: true`)
- **Atlassian Integrations:** Bitbucket (`repoPullRequestOverviewPanel`, `repoPullRequestCard`, `repoPullRequestAction`, `bitbucket:mergeCheck`, PR events) in the pull request app; Jira (`issuePanel`, issue trigger, issue assignment), Confluence (architecture context) and Teamwork Graph (`asUser()` curated queries with the granular scopes & Jira REST fallback) in the site app; Rovo (`rovo:agent`, `rovo:mcp`, `@forge/llm`) in the pull request app and `rovo:mcp` in the site app
- **Storage:** `@forge/kvs` (transition-only state, open-PR index, `audit:{diffHash}:{contextDigest}` caches) in the pull request app only, and `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, `file_bug_history`) in each app — the two apps never read each other's
- **Testing & Tooling:** Vitest, ESLint, Forge CLI (`>= 13.3.0` for `rovo:mcp`)

## Repository Structure

The repository holds the two apps and the code they share. The shared code
lives at the root and is imported by both apps; the code that may not cross
the boundary lives inside the app that owns it.

```
apps/
├── bitbucket/             # The app "Pranata Bitbucket"
│   ├── manifest.yml       # Pull request scopes only — no site scope
│   └── src/
│       ├── api/           # The Bitbucket client; the Jira and Confluence clients
│       │                  # that refuse, because this app may not read a site
│       ├── frontend/      # The PR panel, the status card, the Lead modal
│       ├── modules/       # check, decide, watch and the Trace fan-out
│       ├── rovo/          # The Rovo agent and the MCP tools
│       └── index.ts       # The function entrypoints
└── site/                  # The app "Pranata"
    ├── manifest.yml       # Site scopes only — no pull request scope
    └── src/
        ├── api/           # The Jira and Confluence clients; the Bitbucket client
        │                  # that refuses, because this app may not read a pull request
        ├── data/          # The Teamwork Graph client and its Jira REST fallback
        ├── frontend/      # The Pranata Trace panel of a Jira issue
        └── modules/trace/ # The attribution of a bug
src/                       # The code both apps share
├── core/                  # Pure deterministic TypeScript (zero @forge/* imports)
│                          # contextPacker.ts, contextSlice.ts, filterCleanDiff.ts,
│                          # diffHash.ts, testEvidence.ts, mixedIntentHeuristic.ts,
│                          # riskRank.ts, pathOrder.ts, uuid.ts, ticketLinks.ts
├── llm/                   # @forge/llm prompts (static-first), forced tool schemas, grounding validator
├── api/                   # The HTTP boundary: the result shape every client answers in
└── data/                  # kvsStore.ts, sqlSchema.ts, ownershipRepo.ts
```

## What is proven, and what is not

[`docs/RUBRIC-EVIDENCE.md`](docs/RUBRIC-EVIDENCE.md) lists every scenario a reviewer can run, states what each one proves, and marks with a date only the rows someone actually observed. No scenario row fails today; the rows that are built but not yet seen say *not observed* until they are, and the ones that need a person say whose job they are.

## The documents of this repository

| Document | What it holds |
|---|---|
| [`CLEARED.md`](CLEARED.md) | the specification: the loop, the surfaces, the verdict and the gate, the degradation contract, the data model, and what the product deliberately does not do |
| [`docs/JUDGE-GUIDE.md`](docs/JUDGE-GUIDE.md) | how to install both apps, seed the data, and walk the product in twenty minutes |
| [`docs/DEVBEST.md`](docs/DEVBEST.md) | the write-up of the submission and the evidence behind every claim in it |
| [`docs/DEMO-BEATS.md`](docs/DEMO-BEATS.md) | the beat sheet of the five-minute demo: a clock on every beat, the line of its narration, and the beats that must not be in the recording |
| [`MARKETPLACE.md`](MARKETPLACE.md) | the listing copy, the answers of the Privacy & Security tab, and the console steps of a resubmission |
| [`docs/MEASUREMENT-LOG.md`](docs/MEASUREMENT-LOG.md) | the log the credits and the handler timings are written into — it holds the measured durations of the check handler, and every other slot is empty until somebody measures it |
| [`AGENTS.md`](AGENTS.md) | the rules an agent works under in this repository |

## Setup & Local Development (Judges & Contributors)

> **Rovo must be active on your Atlassian developer site for AI features to run (if Rovo is disabled, deterministic checks and the merge gate continue to operate and AI checks report `unknown`).**

1. Provision an Atlassian developer site with **Jira**, **Confluence**, and **Bitbucket**, and verify **Rovo** is enabled.
2. Prepare seed data for end-to-end testing:
   - A **Jira** ticket with explicit acceptance criteria (and a Bug ticket for Trace attribution)
   - A **Confluence** architecture page matching module keywords
   - A **Bitbucket** repository containing source files and a `tests/` directory
3. Install dependencies, verify Forge CLI (`>= 13.3.0`), and log in:
   ```bash
   npm install
   forge login
   ```
4. Run typecheck, linter, and unit tests for `src/core/`:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   ```
5. Lint **each app from its own directory** — the repository root holds no `manifest.yml`, and `forge lint` reads the manifest of the app it runs in:
   ```bash
   cd apps/site && forge lint -e production
   cd ../bitbucket && forge lint -e production
   ```
6. Register, deploy and install **both** apps. Each app is deployed from its own directory, and each is installed into the product it lives in. `forge register` is the step that creates the app in the developer console — an app that is not registered cannot be deployed, and a judge who installs from source has to register it first:
   ```bash
   # The pull request app — "Pranata Bitbucket"
   cd apps/bitbucket
   npm install
   forge register          # creates the app in the developer console, once
   forge deploy
   forge install --product bitbucket --site https://bitbucket.org/<your-workspace>

   # The site app — "Pranata"
   cd ../site
   npm install
   forge register          # creates the app in the developer console, once
   forge deploy
   forge install --product jira
   forge install --product confluence
   ```
   The site app is installed into **both** products: **Jira** for the issue panel and the Teamwork Graph API, **Confluence** for the architecture pages it reads. Installing it into Jira only leaves the Confluence half of the context unreadable. An **Org Admin** must approve the granular graph scopes `read:graph:issue:jira` and `read:graph:user:atlassian`. `forge tunnel` runs one app at a time, from the directory of that app.

   The **throwaway probes of the platform measurement** were removed from this repository on purpose: they were registered apps of their own, and nothing in `src/` imported them. The product is deployed from `apps/site` and `apps/bitbucket`.
7. **Enable the merge check.** The app registers a custom merge check, but Bitbucket decides whether it runs, and the order matters:
   1. **Install the app first.** The table of custom merge checks only appears when a Forge app that provides one is installed.
   2. **Workspace settings → Workflow → Custom merge checks → Enable.** This is the workspace-level control.
   3. **Repository settings → add the check for a target branch.** The repository-level check is what actually runs the check: measured on a workspace where only the workspace-level configuration existed, the check never fired.
   - **Custom merge checks are a plan feature.** Adding a check — at the workspace level or at the repository level — requires a plan that has them; measured on a Free workspace, the table of apps is visible and every **"Add check"** link answers *"upgrade to Premium to add check"*. On such a plan the check is **never added**, Bitbucket **never calls** the check function, and the merge gate never runs. The upgrade path is `Workspace settings → Plan details → Upgrade plan or Change plan`; Atlassian's billing documentation states that a plan comes with a 30-day evaluation of Bitbucket Cloud.
   - **On a plan that has custom merge checks but not the *Required* option**, the check is *recommended*: it runs and reports, and it never blocks the merge. That is the platform's rule on such a plan, not a defect of the app — the answer the app gives is the same either way.
   - **Only the merge blocking needs the paid plan.** The Check module runs on the pull request trigger on any plan and writes the state the gate reads, so the panel, the card and the comments work everywhere; without the merge check enabled, the gate simply never runs.
8. For the judges, the **submission** carries **two installation links** — one per app — and both are needed to see the whole of Pranata. The submission has one field for an installation link and one field for the instructions the judges need: put the first link in the installation-link field, and put the second link **together with the setup steps of both apps** in the instructions field.

   **The installation links of the two apps**

   The pull request app — *"Pranata Bitbucket"* — installs into a Bitbucket workspace:

   ```
   https://developer.atlassian.com/console/install/11d23f12-7b9b-4676-8b64-932039de18c7?signature=AYABeBzTBpaEYma8sBCY08hnj4UAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYE2KWv9mr7%2F5fzSGpzKNkwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJKSw1yvH6mBuYjk8AIBEIA7tY7HTOepOa99L6Jbr3NhgQdHEzkjW%2FypMLbK6bmeS7cNnXII9bQ7OpKjG%2FxJM5DZzXycuGpbWISXApcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFbTZAjUS1919VxhB59v1BIAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMDts8jsNF2C059QjxAgEQgDsteiQY7OTHG0vOBt8JbSQ%2BBnOvHmYIB7KGh1NcWWtnDbduOX4ycFEk9%2F77ZcvpJkvlEO%2FbH9Q85CWAUAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAX4YPS3idLXXpdHUNxI2khIAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzfwiAFatDM8eAznMkCARCAO%2BkZ53nwvBH4mskvV7Scx8P4tJnuQpwxmmJJjs%2FeDXuv3%2Bw0Ns1QDZODs6sx28y%2BhjVoCHaDbsbnyPCRAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKHO6wwj6PlzUHR98rq9su3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ5HYQn8yCbffcL5YbJbrXuJtHigsjLwTgK0NLc%2FgC459fp%2Fvm%2Fyjb9xDoUpLDJrd48YzS6NSJWxmgU%2FKRtJXEMf2Y%3D&product=bitbucket
   ```

   The site app — *"Pranata"* — installs into **Jira** and **Confluence**, and the link offers the **Ecosystem** product as well:

   ```
   https://developer.atlassian.com/console/install/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f?signature=AYABeGkLrQD521wVZvnCRdtCh5AAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBIGvG8Ju66eNEjfXFp1hCGQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIPvphydeSurwu4iewIBEIA7Bp9QqCzX4vUOxH1WMTdjzlZHkL%2FGtoLfzINOT%2FkpYu8jHGGYXWZXKxReJSasbdylAOTNgIfGRgHlL8EAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgF7%2FYwzhdhkGt%2Fze2L2e2MCAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMvCO5geVOoRlOi%2FbWAgEQgDuAkhQVi%2BYmT%2BidGobPz8O5UF%2FiUTvl35l1ZEC%2BH7lFuQtoHNphw9SrrM4G0w7DjNO6sOWcZK6v%2FXexggAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAfeTz84xgm0C67rmz8o1Wz8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwgMCWxaYP6NjUrUccCARCAOxiCMhPcv3gX0ZUd1Sz19vA%2By%2BwgeGBhwp4SungM1tbpqff1a%2FFOz7UfsUfCPSjOhaJgiatvoOXI3hdFAgAAAAAMAAAQAAAAAAAAAAAAAAAAACkQTt91DjUxEUs%2BwBcFTr7%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLF0Vx%2FmogykrfzGURGcCVIhb0Y6LMLIVIXMRv%2BYzb9NIgimxQrMaMHGAki4v0e7jsZy5Rpe5R6%2FrHhBwy7qIHo1DE%3D&product=confluence&product=jira&product=ecosystem
   ```

   **Both links are scoped to one organization.** The signature of each link names the same scope id (`709587835243`) — the organization that owns the demo site `maziazi.atlassian.net` and the demo workspace `pranata-demo`. A judge who is **not** a member of it may be refused the install; two ways out, both in the owner's hands: the judge is given access to the demo organization, or the judge installs from source (`forge install --product jira --non-interactive --environment development` and `forge install --product bitbucket --site https://bitbucket.org/<their-workspace> --non-interactive --environment development`), which step 6 of the setup already describes.

   An installation link is a share token: anyone who holds it may install the app. Both links can be revoked and reissued from the developer console at any time.

   **The public links of the judge evaluation.** An app that is submitted to the Marketplace cannot be shared through a public installation link: Atlassian requires an **unlicensed evaluation copy** for that, registered with `forge register` and set to the Distribution status **Sharing (anyone with the installation link)**. The two public links of those copies are the links the submission carries:

   | App | Public installation link |
   |---|---|
   | *Pranata Bitbucket* — the pull request app | `https://developer.atlassian.com/console/install/4aa12408-e355-438e-9b8a-8f67ddb321cd?signature=AYABeNh2k849m32K%2FaK0EBF8w%2F4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjMnuV%2Bo3ffkDImXMsC5q5wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJEn5RmKpX1R4yPpOQIBEIA7PMNoV%2FjdZYtupfnZUPSPYNEOevRDOHsccZtrMtnPBbUyDtvv%2Fjm1BaXspHRRZyI28lZlr2ZFiyW3gYIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE3F4Pw%2BEx1HomAC%2BlRKg37AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjtPbPRg4TqTMy1tuAgEQgDvlci1xd1Wb3xyTf7iaSrV%2FGm%2FSmFNuo0tby6kN5WsR6hnIGCpJJIURhK6AixWkXc%2Bv09dWUNK4NQgLVgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVHeaQJc5g3nKXxYmyY4RxUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxW1RaO0bdxMg3htYwCARCAOxSfI67TK2uvpFWvLZpt2lPZ75OiMxYX%2BEJsrQwSQ3cRQ5wIZIHy1c4znM8jGKH6oLwKWTnSzATi6PAOAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEFxCI52BLfXv0ibS%2FG7X0n%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKuyovsLdyW%2FllGtqNz5FCI216%2F0sj3rxT6PuVExlhrk%2BJLKmuha3R1SXQqflc%2FF1hUtyVEruUyYs1YnkFK2PG85H4%3D&product=bitbucket` |
   | *Pranata* — the site app | `https://developer.atlassian.com/console/install/ee18bfa7-00a1-4748-b4e2-48d2477ecf54?signature=AYABeFuWYXrg3daUCqG79%2F2YalwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCiWV%2BxYaMJq%2BfDsKSBAGbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJwMzeG8ssUc7uxwaQIBEIA7HS7p3Dfc%2FFYi%2F5AxerHnEmTJD15h0YxhyeheF4iLZL0FUMVeTqSQdLFeIjRot%2BKvqw0RrQM4wtuw75kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHOklCKaj%2FfnqhnnYDHUihDAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM1ReVfS3BGymHtzpSAgEQgDuuCebp2gSsZkJQjoETuqcaiAsR9CUwDgg1dJy1Uht8wECfuu%2BXlf%2BTQnglClnRVrgMPJfrVYgLGLU4QQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAc9gEOj7vLBQmdZR9YXnSQcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzv4rbFxROkNjLNjV0CARCAO0NRHaWBB%2FsCRL70dWe0FOXkRCBVykmzB7w6li%2FRAlG8JG6NpqpM%2BqnsH9KVNAYSN%2B4XsnoA%2BatyUX1xAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJ5ms6LWSsB9BQtdcZoN%2FoL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIlVc5mwO3J%2BH01%2BcN7rx21wfqRVRGKBQTEjyi7yCIR9pSGiYzhA7W52hYt5oNaOlPZ7pXVEuGoNphq4Np4Ib91YWg%3D&product=jira&product=confluence` |

   Both are recorded in [`docs/MEASUREMENT-LOG.md`](docs/MEASUREMENT-LOG.md) § 6, together with the account outside the organisation they were verified on: the site `maziazidev.atlassian.net` for *Pranata* and the workspace `pranata-judge-ws` for *Pranata Bitbucket*. The install from source below stays the way in if a public link is ever refused.

9. **Stage the brief in the description of the pull request.** The Check module reads the acceptance criteria of the ticket out of the description of the pull request, and it reads them in two ways:
   - **the envelope the site app compiles** — open the Jira issue, open the **Pranata Brief** panel, and copy the envelope out of its code block. The whole envelope goes into the description of the pull request, unchanged, including the two markers that open and close it — `<!-- pranata:brief:v1 issue=… digest=… compiled=… -->` and `<!-- /pranata:brief -->`;
   - **or a plain section, written by hand** — the shape below is read as a brief as well:

     ```markdown
     ## Acceptance Criteria (PROJ-114)
     - [ ] [AC-1] Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.
     - [ ] [AC-2] Currency conversion logic must remain in `src/billing/`.
     ```

   A pull request whose description carries no criteria holds no contract, and the app says so instead of pretending: *"Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit."* The answer of the audit is cached under the hash of the diff **and** the digest of the criteria — so the same diff audited against the same criteria is answered from the cache and the model is not asked again, while the same diff against different criteria is a different question and is answered anew.


### Verifying a Clean, Cross-Account Install (Checklist)

This checklist is for a site that has **never run this app before** and that is administered by a **different Atlassian account** than the one that built the app. It follows the steps of the setup above in the same order, then adds the degradation checks. Tick a step only when what it describes is what happened — a step that cannot be ticked is a finding, not a formality.

**A. Install, on the new account**

1. Provision a fresh developer site under the other Atlassian account, with Jira, Confluence and Bitbucket. Note whether Rovo is enabled on it.
2. `npm install` and `forge login` as the other account, then lint **each app from its own directory** — `cd apps/site && forge lint -e production`, then `cd ../bitbucket && forge lint -e production`.
3. `npm run typecheck`, `npm run lint`, `npm test` — the whole suite, including the degradation regression files (`apps/bitbucket/src/modules/check/degradation.test.ts`, `apps/site/src/data/twgFallback.test.ts`, `src/core/contextPacker.giantPr.test.ts`) and the manifest contract (`src/manifest.test.ts`, which holds both manifests and the scope split), must be green before anything is deployed.
4. Register, deploy and install **both** apps — `cd apps/bitbucket && forge register && forge deploy && forge install --product bitbucket --site https://bitbucket.org/<workspace>`, then `cd apps/site && forge register && forge deploy && forge install --product jira && forge install --product confluence`. `forge register` creates the app in the developer console, and an app that is not registered cannot be deployed. The site app is installed into **both** products: Jira for the issue panel and the Teamwork Graph, Confluence for the pages it reads. An Org Admin must approve the granular Teamwork Graph scopes `read:graph:issue:jira` and `read:graph:user:atlassian`; record whether they were approved or denied. The platform probes are not part of this repository any more — deploy from `apps/site` and `apps/bitbucket`.
5. Enable the merge check the way step 7 of the setup above says: install first, then **Workspace settings → Workflow → Custom merge checks → Enable**, then add the check at the **repository** level for a target branch. Record the plan of the new site: if it does not have custom merge checks, the check cannot be added at all and the merge gate never runs — record that as a finding rather than a step that cannot be ticked. If it has them but not the *Required* option, record that too: the check then reports and never blocks the merge.
6. `forge tunnel` (optional) and open a pull request in the seeded repository that names the seeded Jira ticket.

**B. The four degradations, one at a time**

Each row is turned on deliberately, one pull request is opened, and the state of the check is read from the PR panel. A check that cannot read a dependency must say so — `unknown` or `skipped`, never a pass, and never a merge block.

| # | Turn this off | What must be visible on the pull request |
|---|---------------|-------------------------------------------|
| 1 | Rovo (disable it for the site) | The AI part of the check reports `unknown` with the reason that Rovo is not enabled; the deterministic part still runs; the merge gate still answers |
| 2 | The Teamwork Graph scope (decline it at install, or use a site without it) | The workload is read from Jira REST instead, and the answer says where it came from; it never says the person has no work |
| 3 | Confluence (or link a pull request to no page) | The architecture context is reported as unreadable; the check does not claim the code matches the design |
| 4 | The SQL history (a brand-new site has none) | The check runs; the absence of bug history is not treated as a failure |

**C. A pull request too big to read**

Open a pull request that changes more files than a review can hold (the packer falls back to the diffstat and then to the file list). The check must still finish, and the text it sent to the model must say what was left out — never present a compacted diff as the whole change.

### The Five-Minute Demo

Five surfaces, in the order the product works. Each step says **what to open** and **what must be visible**. No number is claimed anywhere in it: what the app says on screen is the evidence.

**Before the recording — the pre-warm**

1. Install both apps and enable the merge check (step 7 of the setup above) — the recording needs a plan that has custom merge checks, because the merge check is what holds the merge in step 1 of the journey.
2. Seed the data: a Jira ticket with explicit acceptance criteria, a Confluence page, a Bitbucket repository with a `tests/` directory.
3. Open one pull request and let it be answered once, so the first frame is an answer rather than a spinner.

**The journey**

| # | Open | What must be visible |
|---|---|---|
| 1 | The pull request, and the **Pranata Check** panel | The deterministic check names what it could prove from the diff and the repository — a changed source file with no changed test beside it — the status card carries the same verdict in one line, and the merge check on the pull request **holds** the merge. |
| 2 | The same pull request after the fixing commit | The hold is lifted. The check then reports what it could not tell rather than a `pass` — the ticket is unreadable in this app — and the merge is no longer held. |
| 3 | The **Lead modal** on the pull request | The status and the findings of the check, and the drift of the requirements — read from the brief of the description against the brief the first check kept at the open. It is `unknown` where the criteria cannot be placed: the description carries no brief, the brief carries no moment of its compilation, or the snapshot of the open is missing while the brief was compiled after the pull request was opened. Otherwise it names the criteria that drifted. Pressing **Approve & split the rest** *proposes*; a second click *decides* and posts the follow-up as a pull request comment. Nothing is decided on the first click. |
| 4 | A Jira **Bug** that names a module of the change | The **Pranata Trace** panel names the **likely owner** — the person who carries the Jira issues about that module — shows their workload, and offers **Assign to the owner**. It names the pull request **only when this app traced the bug to one**, because this app may not read the pull request app. |
| 5 | A pull request that touches the files the merged one changed | The overlap radar comments on it **which files the two share**, and moves it to "behind `main`". The hourly sweep reminds a pull request that has been quiet for six hours — once — and reports one that has been quiet for a day. |
| 6 | The pull request again, and its **clearance** | The comment the app wrote on the pull request says where the work stands, what holds it, what the diff was checked against and what it could not be told — the ticket and the architecture page are unreadable in that app, and the comment names that, while the deterministic part still runs. |

**The delivery counts live where the delivery events are.** Every number the product computes is an aggregate over `delivery_event`, computed at read time and never stored pre-computed; the events themselves are written by the pull request app, in the pull request app's own database, and a page on a Jira project would live in the site app, which may not read that database. The figures this repository may publish are the ones it can measure for itself: the credits of one run and the duration of each handler.

### Measuring Credits and Handler Timings

Two figures a reviewer may ask for. **The credits of a run are not recorded in this repository, because they have not been measured** — the AI meter of the platform is the only source of truth for a credit, and it has not been read. **The duration of the check handler is**: the cold run took **18667 ms** and the warm run **7804 ms**, in production on 2026-12-21 (`docs/MEASUREMENT-LOG.md` § 3). A number that was not measured may not be written down; this is the procedure that produces them, and whoever runs it should file the result back here with the site and the date it was taken on.

**Credits consumed by one check run**

1. In the Atlassian admin console of the site, open the Rovo usage page and note the credit counter (a screenshot is the evidence).
2. Push a commit to the pull request and wait for the check to finish.
3. Note the counter again. The difference is what the run consumed. The platform bills the tokens of the request and the idle wait of the function, so both are inside that difference.
4. Push a second commit that changes only formatting, so the filtered diff is the same. The counter must not move: the same filtered diff is not asked about twice.
5. Repeat with Rovo disabled. The counter must not move at all, and the check must say that it could not tell.

The check of the pull request app asks the model **only when the description of the pull request carries a brief**: the ticket itself is unreadable in that app, so without a brief there is no contract to audit and no model is asked. With a brief staged, the criteria audit reaches the model — and its answer is cached under the hash of the filtered diff and the digest of the criteria, so the same question is never asked twice. A counter that moves on a check **without** a brief is a finding to explain, not a number to publish. Measure the reading guide and the **overlap radar** of the Watch module separately, and say which call each number belongs to.

**Handler timings**

1. With `forge tunnel` running, trigger each handler once (a pull request event, the merge gate, the panel resolver) and read the invocation duration the platform reports for it in the Forge logs.
2. The merge gate is the one that has a deadline to meet: read that deadline from the code rather than from memory — it is stated in `apps/bitbucket/src/modules/check/mergeCheck.ts`.
3. Repeat each measurement a few times and keep the worst case, not the best.

**What has been measured.** The durations of the **check run** (`runCheck`, `apps/bitbucket/src/modules/check/pipeline.ts`), in production, on pull request #6 of `pranata-demo/pranata-demo` — the duration the run measured itself and wrote into its own log line: the cold run, whose answer came from the model, took **18667 ms**, and the warm run, whose answer came from the cache, took **7804 ms**. That handler is reached from the Bitbucket trigger and from the press of *Run check* in the panel, and the line it writes names neither of them, so no run of it is attributed to the trigger or to the panel — the durations belong to the handler. No other handler has been timed. The log is [`docs/MEASUREMENT-LOG.md`](docs/MEASUREMENT-LOG.md) § 2 and § 3.

Only the hourly sweep may carry a timeout of its own: the platform allows a custom timeout on a function a scheduled trigger references, and rejects one on a function that a trigger, an action or a pull request surface reaches. Every other handler runs at the platform's default timeout, and the merge gate at the fixed one.

### Permission Scopes (`apps/*/manifest.yml`)

Both apps declare minimum scopes with **no `permissions.external`** block (`Runs on Atlassian`). The scopes are split the way the platform splits them: the app that lives in a Bitbucket workspace holds pull request scopes, the app that lives on a site holds site scopes, and neither holds a scope of the other.

**`apps/bitbucket/manifest.yml` — "Pranata Bitbucket"**

- **Bitbucket (`read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`):** Read PR diffs/metadata, register `bitbucket:mergeCheck`, post Check/Watch comments, and execute two-click Lead approvals.
- **Forge Storage (`storage:app`):** Persist ephemeral state and caches in `@forge/kvs` and the ownership/event history in `@forge/sql`.
- **No site scope at all.** This app may not read Jira, Confluence or the Teamwork Graph, so it asks for none: the clients that would read them refuse before they reach the platform, and the check says `unknown` with that reason.

**`apps/site/manifest.yml` — "Pranata"**

- **Jira (`read:jira-work`, `write:jira-work`):** Read the acceptance criteria and the comments of a ticket, and assign a bug to the owner the panel names. Every one of those reads and the one write are made **as the person looking at the panel**, and the assignment is offered only when the panel knows a person. The app's own grant is used by nothing in this app.
- **Confluence (`read:page:confluence`):** Read relevant architecture decision snippets via section-aware slicing. The app calls the version 2 endpoint of a page, and that endpoint is covered by this scope. The read is made **as the person looking at the panel**.
- **Teamwork Graph (`read:graph:issue:jira`, `read:graph:user:atlassian`):** Run `asUser()` curated queries in UI resolvers and Rovo actions (requires Org Admin consent at install time; falls back to Jira REST if unavailable).
- **Forge SQL (`@forge/sql`):** Its own database. The app declares no `storage:app` scope and keeps nothing in a key-value store. The two apps share no data, and neither may read the store of the other.
- **No pull request scope at all.** This app may not read Bitbucket, so it asks for none.

The answers these scopes imply for the Marketplace's **Privacy & Security**
tab, and the console steps to resubmit, are written down in
[`MARKETPLACE.md`](MARKETPLACE.md) — the section *"The Privacy & Security tab,
and the steps to resubmit"*.

### The forgetting of the trail (`apps/bitbucket/src/modules/trace/`)

The panel of a pull request offers to forget the trail the app holds about
it. Three scopes are on offer, and **who** is offered which is decided by the
platform, not by the app:

| Scope | What it removes | Who may use it |
|---|---|---|
| the pull request | the trail of the pull request the panel is on | anybody who may read that pull request |
| the repository | the trail of every pull request of the repository | an administrator of the workspace |
| the installation | every row the app holds on the site | an administrator of the workspace |

The administrator right is a read of the caller's **own** permissions, made
`asUser()`: the app's own read would answer "yes" to everybody and guard
nothing. A read that cannot be made refuses the scope rather than allowing
it, and the refusal names the permission that was missing. A forgetting of a
repository or of the installation writes a line of the audit — into the
key-value store, which is not part of what it removes — **before** it removes
anything, so a forgetting that happened is a forgetting that was written down.

The two clicks are enforced by the **server**, not by the page. The first
click writes the record of the proposal into the key-value store, under the
prefix `forget:proposal:` and for a day; the second click is refused unless
the app holds that record, and the record is spent by the confirmation, so
one proposal is one forgetting.

## License

[Apache License 2.0](LICENSE)
