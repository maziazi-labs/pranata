<div align="center">

# Pranata

**Context-aware pull request clearance, deterministic merge gate, and Teamwork Graph bug triage — 100% native on Atlassian Forge.**

<p>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square" alt="License: Apache-2.0" />
  </a>
  <a href="https://codegeist2026.devpost.com/">
    <img src="https://img.shields.io/badge/Atlassian-Codegeist_2026-0C66E4?style=flat-square&logo=atlassian&logoColor=white" alt="Codegeist 2026" />
  </a>
  <a href="#architecture">
    <img src="https://img.shields.io/badge/Runtime-Runs_on_Atlassian-0052CC?style=flat-square" alt="Runs on Atlassian" />
  </a>
  <a href="#measured-benchmarks-and-honest-telemetry">
    <img src="https://img.shields.io/badge/Audit_Cache-18.7s_%E2%86%92_7.8s_(%E2%88%9258%25)-10B981?style=flat-square" alt="Audit Cache Speedup" />
  </a>
  <a href="./docs/MEASUREMENT-LOG.md">
    <img src="https://img.shields.io/badge/Tests-2%2C262_Passing-0EA5E9?style=flat-square" alt="2,262 Tests Passing" />
  </a>
  <a href="#permission-scopes-appsmanifestyml">
    <img src="https://img.shields.io/badge/External_Egress-Zero-1F2937?style=flat-square" alt="Zero External Egress" />
  </a>
</p>

<p>
  <a href="#demo">Demo</a> •
  <a href="#why-pranata">Why Pranata</a> •
  <a href="#measured-benchmarks-and-honest-telemetry">Benchmarks</a> •
  <a href="#two-apps-one-product">Two Apps</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#judge-evaluation--public-installation-links">Judge Links</a> •
  <a href="#setup--local-development-judges--contributors">Setup</a> •
  <a href="#documentation">Docs</a>
</p>

</div>

---

> **Summary:** Context for a pull request lives in **Jira** (tickets and acceptance criteria) and **Confluence** (architecture decisions), while code review happens in **Bitbucket**. **Pranata** bridges that gap across a four-stage closed loop (**Check → Decide → Watch → Trace**) built natively on **Atlassian Forge** for [Codegeist 2026](https://codegeist2026.devpost.com/) (*Apps for Software Teams*; bonus categories: *Best Agents*, *Atlassian MCP*, *Teamwork Graph*, *Marketplace*).

> **Honest Evidence Rule:** Every metric in this repository is measured in production and logged in [`docs/MEASUREMENT-LOG.md`](./docs/MEASUREMENT-LOG.md) before it appears here. Scenarios that are built but not yet observed live are marked `not observed` in [`docs/RUBRIC-EVIDENCE.md`](./docs/RUBRIC-EVIDENCE.md) — never guessed or padded.

---

## Demo

<div align="center">

<a href="https://youtu.be/5Mtq5b7FUCo">
  <img src="https://img.youtube.com/vi/5Mtq5b7FUCo/maxresdefault.jpg" alt="Pranata — Codegeist 2026 Demo Video (4:23)" width="85%" />
</a>

<br />
<sub><b>Watch on YouTube (4:23 · 1080p):</b> <a href="https://youtu.be/5Mtq5b7FUCo">https://youtu.be/5Mtq5b7FUCo</a> — logged in <a href="./docs/MEASUREMENT-LOG.md#5-the-public-recording">docs/MEASUREMENT-LOG.md § 5</a>.</sub>

</div>

### Three Proof Moments (What to Watch For)

1. **Deterministic Merge Gate vs. Advisory AI (`HOLDING → CLEARED`).** When a PR modifies `src/billing/invoice.ts` without updating its corresponding test file, `bitbucket:mergeCheck` holds the merge deterministically using `@forge/kvs` only (0 LLM calls, 0 REST calls, 0 SQL queries). AI findings from `@forge/llm` are strictly advisory — the model never blocks a merge on its own.
2. **Portable Context Bridge (`pranata:brief:v1`) & Measured Cache Speedup.** Because Forge prohibits a single Marketplace-publishable app from holding both Bitbucket and Jira/Confluence scopes, **Pranata** compiles Jira acceptance criteria, linked Confluence ADR rules, and Forge SQL bug history into a portable `pranata:brief:v1` envelope. Audited live in production (`apps/bitbucket` v2.17.0, PR #6), a cold model run took **18,667 ms** and a warm cached run keyed by `audit:{diffHash}:{contextDigest}` dropped to **7,804 ms** (**−58%**).
3. **Teamwork Graph Attribution & Honest Degradation.** On Jira bug `KAN-4`, **Pranata Trace** identifies the likely owner from module history, fetches live workload via `requestTeamworkGraph()` (`Source: Teamwork Graph`, observed `2026-12-21`), and offers one-click assignment. Whenever Rovo, TWG scopes, Confluence, or SQL history are unavailable, Pranata surfaces `unknown` or `skipped` with an explicit reason — never a silent pass.

---

## Why Pranata?

| Capability | Comment-Only PR Bots | External SaaS Reviewers | Pranata (Atlassian Forge) |
| :--- | :---: | :---: | :---: |
| Checks PR diff against Jira AC & Confluence ADRs | No | Requires external sync | Portable `pranata:brief:v1` contract + section-aware slicing |
| Deterministic merge enforcement | No | Webhook-dependent | Native `bitbucket:mergeCheck` reading `@forge/kvs` only |
| AI findings strictly advisory (never hallucinated blocks) | N/A | Often mixed | Enforced by architecture (`src/core/` deterministic gate) |
| Zero external egress (**Runs on Atlassian**) | Rarely | No (code leaves cloud) | 100% Forge (`apps/site` v3.1.0 & `apps/bitbucket` v2.17.0 eligible) |
| Content-addressed audit cache (`diffHash` + `contextDigest`) | No | Rare | Measured **18,667 ms → 7,804 ms (−58%)** in production |
| Post-merge ownership & Teamwork Graph bug triage | No | No | Forge SQL ownership trail + `requestTeamworkGraph()` with Jira REST fallback |
| Rovo Agent + 4 Atlassian MCP Tools (`rovo:mcp`) | No | No | Read-only Rovo agent + 4 compact MCP tools (`< 400` tokens default) |

---

## Measured Benchmarks and Honest Telemetry

All figures below come from real production runs on `maziazi.atlassian.net` / `pranata-demo/pranata-demo` PR #6 (`apps/bitbucket` v2.17.0, `apps/site` v3.1.0) and local CI verification. Raw log lines and methodology live in [`docs/MEASUREMENT-LOG.md`](./docs/MEASUREMENT-LOG.md).

| Metric | Measured Value | Evidence / Source |
| :--- | :--- | :--- |
| **Check Handler — Cold Run** (`from the model`) | **18,667 ms** | Production `forge logs` (`2026-12-21T03:22:13Z`, v2.17.0, PR #6, `NEEDS_FIX`, `degraded: none`) |
| **Check Handler — Warm Run** (`from the cache`) | **7,804 ms** | Production `forge logs` (`2026-12-21T03:22:31Z`, v2.17.0, PR #6, `NEEDS_FIX`, `degraded: none`) |
| **Audit Cache Speedup** (`audit:{diffHash}:{contextDigest}`) | **−10,863 ms (−58%)** | Arithmetic delta on the verified production pair (`docs/MEASUREMENT-LOG.md` § 3) |
| **Check Handler — No-Brief Runs** (10 production runs) | **1,941 ms – 5,227 ms** | Production `forge logs` across v2.12.0–v2.16.0 (`docs/MEASUREMENT-LOG.md` § 2) |
| **Runs on Atlassian Eligibility** | **Eligible (both apps)** | `forge eligibility -e production`: `apps/bitbucket` v2.17.0 (`2026-12-21`) & `apps/site` v3.1.0 (`2026-12-22`) |
| **Automated Test Suite** | **2,262 passed, 1 skipped** | `npm test` across 98 test files (`npm run typecheck` & `npm run lint` clean, `2026-12-22`) |
| **Teamwork Graph Workload Source (B5)** | **Observed (`Source: Teamwork Graph`)** | Live Jira `KAN-4` `Pranata Trace` panel (`2026-12-21`, `docs/RUBRIC-EVIDENCE.md`) |
| **Rovo AI Credits / Unmeasured Handlers** | **`—` (not measured)** | Reported honestly as empty in `docs/MEASUREMENT-LOG.md` § 1–§ 2 |

---

## Two Apps, One Product

The Atlassian platform does not let one Forge app hold a pull request scope and a site scope at the same time: an app that reads Bitbucket may not read Jira, Confluence, or the Teamwork Graph, and an app that reads a site may not read Bitbucket. The rule is the platform's, not Pranata's, and `forge lint` refuses any manifest that mixes the two families.

The rule has an early-access exception (**Global Apps**), and Pranata deliberately does not use it: Global Apps **cannot be published to the Atlassian Marketplace** until the programme reaches Preview. **Two normal Forge apps on GA features are both publishable** (`ECOHELP-196000` and `ECOHELP-195876`, both *Waiting for Atlassian*).

| App | Directory | What It Owns | Declared Scopes |
| :--- | :--- | :--- | :--- |
| **Pranata Bitbucket** | [`apps/bitbucket`](./apps/bitbucket) | **Check**, **Decide**, **Watch**, `bitbucket:mergeCheck` gate, **Trace** merge fan-out, Rovo Agent (`Pranata Check`), 3 MCP tools | `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`, `storage:app` |
| **Pranata** (Site App) | [`apps/site`](./apps/site) | **Pranata Brief** compiler panel, **Pranata Trace** bug ownership panel (Teamwork Graph + Jira REST fallback), 1 MCP tool (`compile-pr-brief`) | `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:graph:issue:jira`, `read:graph:user:atlassian` |

The two apps **share no storage**: each has its own Forge SQL database and installation. Context moves across the boundary via two compact, human-readable text envelopes:
- **`pranata:brief:v1`** — compiled by the site app from the Jira ticket, linked Confluence page, and `file_bug_history`, pasted into the PR description so **Check** can audit the diff and weight historical bug risk.
- **`pranata:trail:v1`** — written as a merge comment by the Bitbucket app and carried into a bug ticket so **Trace** can attribute bugs to merged PRs inside its own database.

What cannot cross the boundary automatically is stated explicitly rather than hidden: the Bitbucket app cannot read Jira directly (so without a brief, criteria audit reports `unknown` while deterministic checks still run), and the site app never guesses a PR it has not seen via a trail.

---

## The Four-Stage Closed Loop

1. **Check** — Audits acceptance criteria alignment, test evidence, and mixed intent before review, blocking merges via `bitbucket:mergeCheck` when deterministic checks hold.
2. **Decide** — Orders diffs by risk, surfaces requirement drift after PR creation, and supports two-click Lead decisions (*Approve & split the rest* or *Send back with fix plan*).
3. **Watch** — Detects file overlaps when `main` advances so authors can rebase early, alongside a stale-PR watchdog (`scheduledTrigger`).
4. **Trace** — Records compact merge ownership in Forge SQL, names the **likely owner** of an incoming Jira bug (measured from module issue history + Teamwork Graph workload), offers one-click assignment, and feeds `file_bug_history` back into **Brief** so files that caused bugs are ranked first in future PRs.

```text
     Check ──► Decide ──► merge ──► Trace
       ▲                               │
       │          Watch                │ bug arrives,
       └──────── (main moved) ◄────────┘ attribution points
                                         at a module & feeds Brief
```

---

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
  SQLS -. "site app writes file_bug_history;<br/>reaches Check via pranata:brief:v1" .-> CHK
  SQLP -. "Bitbucket app writes pr_ownership;<br/>site app reads its own copy from trail" .-> TR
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

### Hybrid AI Lanes (`@forge/llm` + Rovo + MCP)

Pranata separates AI responsibilities into three lanes to control latency, cost, and safety:

- **Programmatic Lane (`@forge/llm`):** Event- and button-driven reasoning (`Check`, `Decide`, `Watch`, `Trace`) using Claude Haiku for classification/ranking and Claude Sonnet for **Decide** reading guides. Structured JSON outputs are enforced via single-tool `tool_choice`, validated by a TypeScript grounding gate (discarding findings outside `changedFiles`), with static-first prompt ordering and composite cache keys (`audit:{diffHash}:{contextDigest}`).
- **Conversational Lane (`rovo:agent`):** User-initiated Rovo Chat assistant (*Pranata Check*) whose action is strictly read-only (`actionVerb: GET`), reading cached KVS verdicts as a single source of truth and refusing mutation requests.
- **Tool Lane (`rovo:mcp`):** 4 outcome-oriented MCP tools with compact default responses (`< 300–400` tokens), progressive disclosure (`detailLevel`, `filePath`), and recoverable error objects:

| Surface | App | What It Answers From | Calls LLM? |
| :--- | :--- | :--- | :---: |
| Rovo Agent (`Pranata Check`) | `apps/bitbucket` | Stored verdict (`readPrState`); reports "not checked" if empty | No |
| `get-pr-clearance` (MCP) | `apps/bitbucket` | Stored verdict (`readPrState`) after `asUser()` access check | No |
| `get-reading-guide` (MCP) | `apps/bitbucket` | Cached Decide reading guide (`readLastLlmRun`, `readGuideCache`) | No |
| `find-probable-cause` (MCP) | `apps/bitbucket` | Forge SQL ownership attribution (`topBugAttribution`) | No |
| `compile-pr-brief` (MCP) | `apps/site` | Live compile over Jira + Confluence + SQL bug history | No |

### Deterministic Core & Degradation Contract

- **Deterministic Core (`src/core/`, zero `@forge/*` imports):** Diff noise filtering (`filterCleanDiff.ts`), test-file correspondence (`testEvidence.ts`), deterministic mixed-intent heuristics, section-aware Jira/Confluence slicing (`contextSlice.ts`), 3-tier token-budget auto-compaction (`contextPacker.ts`, 2,000-token model budget with `[ELIDED: N lines]` / `[COMPACTED: …]` markers), time-decayed risk ranking (`riskRank.ts`), and SQL lookups.
- **Two Elision Vocabularies:** `filterCleanDiff.ts` writes per-file elision notices (`… N diff lines elided from path …`), and `contextPacker.ts` writes `[ELIDED: N lines]` / `[COMPACTED: …]` markers; both can appear together because the packer consumes the filter's output.
- **Advisory vs. Blocking:** Only deterministic failures block `bitbucket:mergeCheck`; `@forge/llm` findings are strictly advisory.
- **Honest Degradation:** If Rovo/`@forge/llm` is disabled, Teamwork Graph scopes are missing, Confluence is unavailable, or SQL history is empty, checks report `unknown` or `skipped` with an explicit reason — never a silent pass and never a crash.

### Tech Stack

- **Platform & Language:** Atlassian Forge (`nodejs22.x`), TypeScript (`strict: true`)
- **Atlassian Integrations:** Bitbucket (`repoPullRequestOverviewPanel`, `repoPullRequestCard`, `repoPullRequestAction`, `bitbucket:mergeCheck`, PR triggers), Jira (`issuePanel`, issue trigger, assignment), Confluence (v2 page API), Teamwork Graph (`requestTeamworkGraph()` `asUser()` with Jira REST fallback), Rovo (`rovo:agent`, `rovo:mcp`, `@forge/llm`)
- **Storage:** `@forge/kvs` (Bitbucket app: transition-only state, open-PR index, composite audit caches) + `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, `file_bug_history` per app)
- **Testing & Tooling:** Vitest (`2,262` passing tests), ESLint, Forge CLI (`>= 13.3.0`)

---

## Judge Evaluation — Public Installation Links

Because apps under Marketplace review (`ECOHELP-196000` / `ECOHELP-195876`) cannot be shared via public installation links, Atlassian requires **unlicensed evaluation copies** set to Distribution status **Sharing (anyone with the installation link)**. Both public links below were verified outside the authoring organization on `2026-12-19` (`maziazidev.atlassian.net` and `pranata-judge-ws`, recorded in [`docs/MEASUREMENT-LOG.md`](./docs/MEASUREMENT-LOG.md) § 6):

| App | Installs Into | Verified Public Sharing Installation Link |
| :--- | :--- | :--- |
| **Pranata Bitbucket** (PR App) | Bitbucket Workspace | `https://developer.atlassian.com/console/install/4aa12408-e355-438e-9b8a-8f67ddb321cd?signature=AYABeNh2k849m32K%2FaK0EBF8w%2F4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjMnuV%2Bo3ffkDImXMsC5q5wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJEn5RmKpX1R4yPpOQIBEIA7PMNoV%2FjdZYtupfnZUPSPYNEOevRDOHsccZtrMtnPBbUyDtvv%2Fjm1BaXspHRRZyI28lZlr2ZFiyW3gYIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE3F4Pw%2BEx1HomAC%2BlRKg37AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjtPbPRg4TqTMy1tuAgEQgDvlci1xd1Wb3xyTf7iaSrV%2FGm%2FSmFNuo0tby6kN5WsR6hnIGCpJJIURhK6AixWkXc%2Bv09dWUNK4NQgLVgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVHeaQJc5g3nKXxYmyY4RxUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxW1RaO0bdxMg3htYwCARCAOxSfI67TK2uvpFWvLZpt2lPZ75OiMxYX%2BEJsrQwSQ3cRQ5wIZIHy1c4znM8jGKH6oLwKWTnSzATi6PAOAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEFxCI52BLfXv0ibS%2FG7X0n%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKuyovsLdyW%2FllGtqNz5FCI216%2F0sj3rxT6PuVExlhrk%2BJLKmuha3R1SXQqflc%2FF1hUtyVEruUyYs1YnkFK2PG85H4%3D&product=bitbucket` |
| **Pranata** (Site App) | Jira + Confluence | `https://developer.atlassian.com/console/install/ee18bfa7-00a1-4748-b4e2-48d2477ecf54?signature=AYABeFuWYXrg3daUCqG79%2F2YalwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCiWV%2BxYaMJq%2BfDsKSBAGbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJwMzeG8ssUc7uxwaQIBEIA7HS7p3Dfc%2FFYi%2F5AxerHnEmTJD15h0YxhyeheF4iLZL0FUMVeTqSQdLFeIjRot%2BKvqw0RrQM4wtuw75kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHOklCKaj%2FfnqhnnYDHUihDAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM1ReVfS3BGymHtzpSAgEQgDuuCebp2gSsZkJQjoETuqcaiAsR9CUwDgg1dJy1Uht8wECfuu%2BXlf%2BTQnglClnRVrgMPJfrVYgLGLU4QQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAc9gEOj7vLBQmdZR9YXnSQcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzv4rbFxROkNjLNjV0CARCAO0NRHaWBB%2FsCRL70dWe0FOXkRCBVykmzB7w6li%2FRAlG8JG6NpqpM%2BqnsH9KVNAYSN%2B4XsnoA%2BatyUX1xAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJ5ms6LWSsB9BQtdcZoN%2FoL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIlVc5mwO3J%2BH01%2BcN7rx21wfqRVRGKBQTEjyi7yCIR9pSGiYzhA7W52hYt5oNaOlPZ7pXVEuGoNphq4Np4Ib91YWg%3D&product=jira&product=confluence` |

> **Full walkthrough:** See [`docs/JUDGE-GUIDE.md`](./docs/JUDGE-GUIDE.md) for a 20-minute guided evaluation, or install from source using the steps below.

---

## Setup & Local Development (Judges & Contributors)

> **Note:** Rovo must be active on your Atlassian site for AI features to run. If Rovo is disabled, deterministic checks and `bitbucket:mergeCheck` continue to operate and AI checks report `unknown`.

### 1. Local Verification

```bash
npm install
forge login

# Typecheck, lint, and full unit/integration test suite (2,262 passing)
npm run typecheck
npm run lint
npm test

# Lint each Forge app from its own directory (root has no manifest.yml)
cd apps/site && forge lint -e production
cd ../bitbucket && forge lint -e production
```

### 2. Register, Deploy, and Install Both Apps from Source

```bash
# 1) Pull request app — "Pranata Bitbucket"
cd apps/bitbucket
npm install
forge register          # creates the app in Developer Console (once)
forge deploy
forge install --product bitbucket --site https://bitbucket.org/<your-workspace>

# 2) Site app — "Pranata" (install into BOTH Jira and Confluence)
cd ../site
npm install
forge register          # creates the app in Developer Console (once)
forge deploy
forge install --product jira
forge install --product confluence
```

An **Org Admin** must approve the granular Teamwork Graph scopes `read:graph:issue:jira` and `read:graph:user:atlassian` (if declined, Pranata automatically falls back to Jira REST and labels the degradation).

### 3. Enable Bitbucket Custom Merge Check

Bitbucket requires two steps in order after installing the Bitbucket app:
1. **Workspace settings → Workflow → Custom merge checks → Enable** (workspace control).
2. **Repository settings → Custom merge checks → Add check** for your target branch (required for the gate to fire; workspace-only config never invokes the check).
- Custom merge checks require Bitbucket Premium (30-day evaluation available via *Workspace settings → Plan details*). On Free plans, the PR panel, status card, and comments still work; only the merge block is unavailable.

### 4. Stage a Brief in the Pull Request Description

Open the Jira issue → **Pranata Brief** panel → copy the compiled `pranata:brief:v1` envelope into the PR description (or write a standard markdown Acceptance Criteria section):

```markdown
## Acceptance Criteria (PROJ-114)
- [ ] [AC-1] Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.
- [ ] [AC-2] Currency conversion logic must remain in `src/billing/`.
```

<details>
<summary><b>Clean Cross-Account Install Checklist, Five-Minute Demo Flow & Measurement Procedure</b></summary>

#### Clean, Cross-Account Install Checklist
1. Provision a fresh site under a second Atlassian account (Jira, Confluence, Bitbucket).
2. Run `npm install`, `npm run typecheck`, `npm run lint`, `npm test`, and `forge lint -e production` in `apps/site` and `apps/bitbucket`.
3. Install both apps (public Sharing links or `forge register && forge deploy && forge install`), approve or decline TWG scopes, and enable the workspace + repository merge check.
4. Test the four degradations one at a time (Rovo disabled → AI `unknown`, deterministic gate runs; TWG scope declined → Jira REST fallback with named degradation; Confluence unlinked → architecture context reported unreadable; empty SQL history → runs without error) plus an oversized PR to verify 3-tier auto-compaction.

#### Five-Minute Demo Flow
1. **PR #6 (`Holding`)**: Changed source file without test → `Pranata Check` holds merge deterministically.
2. **PR #6 (`Cleared`)**: Fixing commit lifts the hold; missing context is reported honestly rather than as a silent pass.
3. **Lead Modal (`Decide`)**: Risk-ordered files, requirement drift against open snapshot, two-click *Approve & split the rest* / *Send back with fix plan*.
4. **Jira Bug (`Pranata Trace`)**: Likely owner from module history, live `Source: Teamwork Graph` workload, one-click *Assign to the owner*.
5. **Watch & Clearance**: Overlap radar comments shared files when `main` advances; hourly sweep (`30 s` custom timeout) flags stale PRs.

#### Measuring Credits & Handler Timings
- **Credits:** Check *Atlassian Admin → Rovo usage* before and after a cold run (with brief), a formatting-only push (must hit cache and not move counter), and a Rovo-disabled run.
- **Handler Timings:** Read `runCheck` self-timed log lines (`forge logs -e production`) or `forge tunnel` invocation durations. Keep the worst case; never record unmeasured figures (`docs/MEASUREMENT-LOG.md`).

</details>

---

## Repository Structure

```text
pranata/
├── apps/
│   ├── bitbucket/             # "Pranata Bitbucket" — pull request scopes only
│   │   ├── manifest.yml       # Bitbucket + storage:app + rovo:agent + rovo:mcp + llm
│   │   └── src/
│   │       ├── api/           # Bitbucket client (Jira/Confluence stubs explicitly refuse)
│   │       ├── frontend/      # PR panel, status card, Lead decision modal
│   │       ├── modules/       # check, decide, watch, trace fan-out
│   │       ├── rovo/          # Pranata Check Rovo agent + 3 MCP tools
│   │       └── index.ts       # Forge function entrypoints
│   └── site/                  # "Pranata" — site scopes only
│       ├── manifest.yml       # Jira + Confluence + Teamwork Graph + rovo:mcp + sql
│       └── src/
│           ├── api/           # Jira & Confluence v2 clients (Bitbucket stub refuses)
│           ├── data/          # Teamwork Graph client + Jira REST fallback
│           ├── frontend/      # Pranata Brief & Pranata Trace Jira issue panels
│           └── modules/       # brief compiler & trace bug attribution
├── src/                       # Shared pure TypeScript core & data contracts
│   ├── core/                  # Pure deterministic logic (zero @forge/* imports)
│   ├── llm/                   # Static-first prompts, forced tool schemas, grounding gate
│   ├── api/                   # Shared HTTP result contract
│   └── data/                  # kvsStore.ts, sqlSchema.ts, ownershipRepo.ts
├── docs/                      # Evidence, judge guide, submission write-up, demo beats
├── CLEARED.md                 # Full product specification & contract
└── MARKETPLACE.md             # Marketplace listing copy, Privacy & Security, submission fields
```

---

## Permission Scopes (`apps/*/manifest.yml`)

Both apps declare minimum least-privilege scopes with **no `permissions.external`** block (**Runs on Atlassian**):

- **`apps/bitbucket/manifest.yml` (*Pranata Bitbucket*):** `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`, `storage:app`. Zero site scopes. User-initiated reads check caller permissions `asUser()` before returning data (`authorization.test.ts`).
- **`apps/site/manifest.yml` (*Pranata*):** `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:graph:issue:jira`, `read:graph:user:atlassian` (plus `@forge/sql`, no `storage:app` KVS). Zero Bitbucket scopes. All UI reads and bug assignment run `asUser()`.

### Trail Data Retention & Forgetting (`apps/bitbucket/src/modules/trace/`)

The PR panel includes a two-click, server-enforced **Manage trail data** control (`forget:proposal:` KVS token, 24 h expiry, audit-logged before deletion):
- **Pull request scope:** any user who can read the PR (`asUser()`).
- **Repository / Installation scope:** workspace administrators only (`asUser()` permission check).

---

## Documentation

| Document | Description |
| :--- | :--- |
| [**`CLEARED.md`**](./CLEARED.md) | Full product specification: closed loop, surfaces, merge gate, degradation contract, and explicit non-goals |
| [**`docs/JUDGE-GUIDE.md`**](./docs/JUDGE-GUIDE.md) | 20-minute walkthrough for Codegeist judges: installation, seeding, and verification |
| [**`docs/MEASUREMENT-LOG.md`**](./docs/MEASUREMENT-LOG.md) | Authoritative log of measured timings, eligibility checks, public Sharing links, and unmeasured slots |
| [**`docs/RUBRIC-EVIDENCE.md`**](./docs/RUBRIC-EVIDENCE.md) | Honest rubric matrix separating live-observed scenarios from built-but-unobserved rows |
| [**`docs/DEVBEST.md`**](./docs/DEVBEST.md) | Submission write-up and evidence mapping for every claim |
| [**`docs/DEMO-BEATS.md`**](./docs/DEMO-BEATS.md) | Five-minute demo beat sheet and narration outline |
| [**`MARKETPLACE.md`**](./MARKETPLACE.md) | Atlassian Marketplace listing copy, Privacy & Security answers, and Codegeist submission fields |
| [**`AGENTS.md`**](./AGENTS.md) | Engineering and review rules for autonomous agents working in this repository |

---

## License

Licensed under the **Apache License 2.0**. See [`LICENSE`](./LICENSE) for details.
