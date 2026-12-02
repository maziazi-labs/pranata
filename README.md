# Pranata — PR Context Engineering for Atlassian

Context-aware pull request clearance and post-merge ownership attribution built natively on **Atlassian Forge** for [Codegeist 2026](https://codegeist2026.devpost.com/) (*Apps for Software Teams*; bonus categories: *Best Agents*, *Atlassian MCP*, *Teamwork Graph*, *Marketplace*).

## Why Pranata

Context for a pull request lives in **Jira** (tickets and acceptance criteria) and **Confluence** (architecture decisions), while code review happens in **Bitbucket**. **Pranata** bridges that gap across a four-stage closed loop (**Check → Decide → Watch → Trace**):

1. **Check** — Checks acceptance criteria alignment, test evidence, and mixed intent before review, blocking merges via `bitbucket:mergeCheck` when holding.
2. **Decide** — Orders diffs by risk, surfaces requirement changes after PR creation, and supports two-click Lead decisions (*Approve & split the rest* or *Send back with fix plan*).
3. **Watch** — Detects file overlaps when `main` advances so authors can rebase early, alongside a stale-PR watchdog.
4. **Trace** — Records compact merge ownership in Forge SQL and helps attribute incoming bugs to the probable PR/author while feeding historical risk back into Check.

```
     Check ──► Decide ──► merge ──► Trace
       ▲                                 │
       │          Watch                  │ bug arrives,
       └──────── (main moved) ◄──────────┘ attribution points
                                           at a module
```

Trace feeds back into Check: a file with a bug in its history raises the risk weight on the next PR that touches it, closing the loop.

### Native Atlassian Forge Architecture

Atlassian Forge is not a webhook bridge—it is the complete serverless foundation (**Runs on Atlassian**, zero external egress outside `*.atlassian.com` and `*.bitbucket.org`):

1. **Backend Runtime & Orchestration** — Node.js/TypeScript `function`, Bitbucket/Jira `trigger` handlers (single fan-out handler on `avi:bitbucket:fulfilled:pullrequest` for Trace + Watch), and `scheduledTrigger` for stale-PR checks.
2. **Enforcement Gate** — `bitbucket:mergeCheck` directly blocks Bitbucket merges while deterministic checks hold, reading `@forge/kvs` only (0 LLM, 0 REST, 0 SQL).
3. **Storage & Memory** — `@forge/kvs` (ephemeral PR state, open-PR index, and composite-keyed audit cache) + `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, and `file_bug_history`).
4. **UI & AI Host** — Bitbucket PR overview panel, status card, and Lead decision modal; Jira bug-trace issue panel and project health dashboard; `@forge/llm`, `rovo:agent`, and `rovo:mcp`.
5. **Cross-Product Context** — Bitbucket/Jira/Confluence REST APIs (`asApp()`) plus `requestTeamworkGraph()` (`asUser()` in UI resolvers and Rovo actions, with automatic Jira REST fallback).

### Hybrid AI Architecture (`@forge/llm` + Rovo) & Context Engineering

Pranata separates AI responsibilities into three lanes to balance automation, cost control, and conversational/agent access:

- **Programmatic Lane (`@forge/llm`, `llm` module):** Event- and button-driven reasoning (`Check`, `Decide`, `Watch`, `Trace`). Uses Claude Haiku (`claude-haiku-4-5-20251001` / `claude-haiku-5-5`) for classification and ranking, and Claude Sonnet (`claude-sonnet-4-6` / `claude-sonnet-5`) for **Decide** reading guides—without default `temperature`/`top_p` parameters. Structured JSON outputs are enforced via single-tool `tool_choice` and validated by a TypeScript grounding gate (discarding findings outside `changedFiles`), using static-first prompt ordering and composite cache keys (`audit:{diffHash}:{contextDigest}`).
- **Conversational Lane (`rovo:agent`):** User-initiated Rovo Chat assistant (*Pranata PR Auditor*) whose actions read cached KVS verdicts as a single source of truth (0 extra `@forge/llm` tokens on cache hit).
- **Tool Lane (`rovo:mcp`):** Exposes 3 outcome-oriented MCP tools—`get-pr-clearance`, `get-reading-guide`, and `find-probable-cause`—with 6-component descriptions, compact default responses (< 300–400 tokens, progressive disclosure via `detailLevel` and `filePath`), and recoverable error objects. (The UI *"Copy fix instructions"* button is a clipboard helper and is not claimed as MCP.)

### The Deterministic Core & Degradation Contract

- **Deterministic (`src/core/`, zero `@forge/*` imports):** File filtering, test-file correspondence, deterministic mixed-intent heuristics, section-aware Jira/Confluence slicing (`contextSlice.ts`), 3-tier auto-compaction (`contextPacker.ts`, a caller-set risk-weighted token budget — the model call's own budget is 2,000 tokens and the caller shares it — with `[ELIDED: N lines]` / `[COMPACTED: N other files summarized in diffstat]` / `[COMPACTED: N other files not listed]`, plus the bare `[COMPACTED]` that a budget too small for a count leaves behind), time-decayed risk ranking (`riskRank.ts`), set intersection, and SQL lookups.
- **Two elision vocabularies, one per stage:** `filterCleanDiff.ts` writes "… N diff lines elided from *path* (per-file budget: M lines) …" into the diff it hands on, and `contextPacker.ts` writes the `[ELIDED: N lines]` / `[COMPACTED: …]` markers into the text it packs. Both can appear in the same prompt, because the packer is fed the filter's output.
- **Advisory vs. Blocking:** Only deterministic failures block `bitbucket:mergeCheck`; `@forge/llm` findings are strictly advisory.
- **Degradation:** If Rovo/`@forge/llm` is disabled, TWG permissions are missing, Confluence is unavailable, or SQL history is empty, checks report `unknown` or `skipped` with an explicit reason — never a silent pass and never a crash.

## Tech Stack

- **Platform & Language:** Atlassian Forge (`nodejs22.x`), TypeScript (`strict: true`)
- **Atlassian Integrations:** Bitbucket (`repoPullRequestOverviewPanel`, `repoPullRequestCard`, `repoPullRequestAction`, `bitbucket:mergeCheck`, PR events), Jira (`issuePanel`, `projectPage`, issue trigger, issue creation/assignment), Confluence (architecture context), Teamwork Graph (`asUser()` curated queries with granular scopes & Jira REST fallback), Rovo (`rovo:agent`, `rovo:mcp`, `@forge/llm`)
- **Storage:** `@forge/kvs` (transition-only state, open-PR index, `audit:{diffHash}:{contextDigest}` caches) and `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, `file_bug_history`)
- **Testing & Tooling:** Vitest, ESLint, Forge CLI (`>= 13.3.0` for `rovo:mcp`)

## Repository Structure

Current repository skeleton and planned module layout:

```
src/
├── core/                  # Pure deterministic TypeScript (zero @forge/* imports)
│                          # contextPacker.ts, contextSlice.ts, filterCleanDiff.ts,
│                          # diffHash.ts, testEvidence.ts, mixedIntentHeuristic.ts,
│                          # riskRank.ts, pathOrder.ts, uuid.ts
├── llm/                   # @forge/llm prompts (static-first), forced tool schemas, grounding validator
├── data/                  # kvsStore.ts, sqlSchema.ts, ownershipRepo.ts, twgClient.ts
├── modules/
│   ├── check/             # Developer self-check pipeline, PR panel/card, mergeCheck gate
│   ├── decide/            # Risk-ordered reading guide, drift notice, two-click Lead modal
│   ├── watch/             # Overlap rebase radar + stale-PR watchdog
│   └── trace/             # Post-merge ownership index + bug attribution card
└── index.ts               # Forge function entrypoints
manifest.yml               # Atlassian Forge manifest (no permissions.external)
```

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
   forge lint
   ```
4. Run typecheck, linter, and unit tests for `src/core/`:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   ```
5. Deploy and install into **Jira** (installing into Jira is required so the Teamwork Graph API and cross-product Jira/Bitbucket flows are available; an **Org Admin** must approve the granular graph scopes `read:graph:issue:jira` and `read:graph:team:atlassian`), then optionally tunnel for local development:
   ```bash
   forge deploy
   forge install --product jira
   forge tunnel
   ```

### Verifying a Clean, Cross-Account Install (Checklist)

This checklist is for a site that has **never run this app before** and that is administered by a **different Atlassian account** than the one that built the app. It follows the steps of the setup above in the same order, then adds the degradation checks. Tick a step only when what it describes is what happened — a step that cannot be ticked is a finding, not a formality.

**A. Install, on the new account**

1. Provision a fresh developer site under the other Atlassian account, with Jira, Confluence and Bitbucket. Note whether Rovo is enabled on it.
2. `npm install` and `forge login` as the other account, then `forge lint`.
3. `npm run typecheck`, `npm run lint`, `npm test` — the whole suite, including the degradation regression files (`src/modules/check/degradation.test.ts`, `src/data/twgFallback.test.ts`, `src/core/contextPacker.giantPr.test.ts`), must be green before anything is deployed.
4. `forge deploy`, then `forge install --product jira`. An Org Admin must approve the granular Teamwork Graph scopes; record whether they were approved or denied.
5. `forge tunnel` (optional) and open a pull request in the seeded repository that names the seeded Jira ticket.

**B. The four degradations, one at a time**

Each row is turned on deliberately, one pull request is opened, and the state of the check is read from the PR panel. A check that cannot read a dependency must say so — `unknown` or `skipped`, never a pass, and never a merge block.

| # | Turn this off | What must be visible on the pull request |
|---|---------------|-------------------------------------------|
| 1 | Rovo (disable it for the site) | The AI part of the check reports `unknown` with the reason that Rovo is not enabled; the deterministic part still runs; the merge gate still answers |
| 2 | The Teamwork Graph scopes (decline them at install, or use a site without them) | The workload is read from Jira REST instead, and the answer says where it came from; it never says the person has no work |
| 3 | Confluence (or link a pull request to no page) | The architecture context is reported as unreadable; the check does not claim the code matches the design |
| 4 | The SQL history (a brand-new site has none) | The check runs; the absence of bug history is not treated as a failure |

**C. A pull request too big to read**

Open a pull request that changes more files than a review can hold (the packer falls back to the diffstat and then to the file list). The check must still finish, and the text it sent to the model must say what was left out — never present a compacted diff as the whole change.

### Measuring Credits and Handler Timings

Two figures a reviewer may ask for. **Neither is recorded in this repository, because neither has been measured.** A number that was not measured may not be written down; this is the procedure that produces them, and whoever runs it should file the result back here with the site and the date it was taken on.

**Credits consumed by one check run**

1. In the Atlassian admin console of the site, open the Rovo usage page and note the credit counter (a screenshot is the evidence).
2. Push a commit to the pull request and wait for the check to finish.
3. Note the counter again. The difference is what the run consumed. The platform bills the tokens of the request and the idle wait of the function, so both are inside that difference.
4. Push a second commit that changes only formatting, so the filtered diff is the same. The counter must not move: the answer comes from the cache.
5. Repeat with Rovo disabled. The counter must not move at all, and the check must say that it could not tell.

**Handler timings**

1. With `forge tunnel` running, trigger each handler once (a pull request event, the merge gate, the panel resolver) and read the invocation duration the platform reports for it in the Forge logs.
2. The merge gate is the one that has a deadline to meet: read that deadline from the code rather than from memory — it is stated in `src/modules/check/mergeCheck.ts`.
3. Repeat each measurement a few times and keep the worst case, not the best.

Only the hourly sweep may carry a timeout of its own: the platform allows a custom timeout on a function a scheduled trigger references, and rejects one on a function that a trigger, an action or a pull request surface reaches. Every other handler runs at the platform's default timeout, and the merge gate at the fixed one.

### Permission Scopes (`manifest.yml`)

Pranata declares minimum scopes with **no `permissions.external`** block (`Runs on Atlassian`):

- **Bitbucket (`read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`):** Read PR diffs/metadata, register `bitbucket:mergeCheck`, post Check/Watch comments, and execute two-click Lead approvals.
- **Jira (`read:jira-work`):** Read the acceptance criteria and the comments of the ticket a pull request is about. The app writes nothing to Jira: the split of a pull request is proposed in the pull request itself, and the bug attribution is the app's own verdict.
- **Confluence (`read:page:confluence`):** Read relevant architecture decision snippets via section-aware slicing. The app calls the version 2 endpoint of a page, and that endpoint is covered by this scope.
- **Forge Storage (`storage:app`):** Persist ephemeral state/caches in `@forge/kvs` and ownership/event history in `@forge/sql`.
- **Teamwork Graph (`read:graph:issue:jira`, `read:graph:team:atlassian`):** Run `asUser()` curated queries in UI resolvers and Rovo actions (requires Org Admin consent at install time; falls back to Jira REST if unavailable).

## License

[MIT](LICENSE)
