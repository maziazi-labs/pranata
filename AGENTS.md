# AGENTS.md

Instructions for AI coding agents working in **Pranata** (*PR Context Engineering for Atlassian*). Read this before touching anything.

---

## What this project is

**Pranata** is an Atlassian Forge app for Codegeist 2026 (*Apps for Software Teams*; bonus categories: *Best Agents*, *Atlassian MCP*, *Teamwork Graph*, *Marketplace*) that evaluates pull requests against Jira, Confluence, and Bitbucket context. Atlassian Forge is the native serverless foundation (`Runs on Atlassian`, zero external egress), hosting the backend runtime, merge gate, storage (`@forge/kvs` + `@forge/sql`), Bitbucket/Jira UI surfaces, and hybrid AI (`@forge/llm` + `rovo:agent` + `rovo:mcp`).

It consists of four modules in a closed loop (**Check → Decide → Watch → Trace**):

- **Check** *(formerly Preflight)*: developer self-check (acceptance criteria, test evidence, mixed intent) + blocking `bitbucket:mergeCheck`
- **Decide** *(formerly Tower)*: reviewer risk-ordered reading guide, requirement-drift detection, and two-click Lead actions (*Approve & split the rest* / *Send back with fix plan*)
- **Watch** *(formerly Drift)*: overlap rebase radar when `main` moves + stale-PR watchdog
- **Trace** *(formerly Blackbox)*: post-merge ownership trail and `file_bug_history` in `@forge/sql` + bug attribution card & one-click author assignment

Deadline: **22 December 2026, 12:00 pm PT**.

## Read these first, in this order

1. **[`docs/00-PLATFORM-CONSTRAINTS.md`](docs/00-PLATFORM-CONSTRAINTS.md)** — authoritative. Records what the Forge platform actually does, verified against documentation on 2026-11-20. **If any other document, comment, or prior knowledge contradicts it, it wins.**
2. **[`docs/04-EXECUTION-RULES.md`](docs/04-EXECUTION-RULES.md)** — twelve rules, each with the specific failure it prevents. Treat as a review checklist.
3. **[`docs/02-SPEC.md`](docs/02-SPEC.md)** — architecture, module map, data model, degradation contract.
4. **[`docs/03-USE-CASES.md`](docs/03-USE-CASES.md)** — the four module pipelines.
5. **[`docs/08-NAMING.md`](docs/08-NAMING.md)** — user-facing strings and naming conventions. Do not invent new strings.
6. **[`docs/05-PLAN.md`](docs/05-PLAN.md)** — the PR you are working on, and what it depends on.

## Non-negotiable platform & engineering rules

1. **Three-lane hybrid AI (`@forge/llm` + `rovo:agent` + `rovo:mcp`).** Never call Rovo from a backend trigger. Programmatic automated reasoning (Check, Decide, Watch, Trace) uses `@forge/llm` (`chat()`, `llm` module). `rovo:agent` is user-initiated and reads cached verdicts from `@forge/kvs` (single source of truth; 0 extra `@forge/llm` tokens on cache hit). `rovo:mcp` exposes exactly 3 outcome-oriented tools (`get-pr-clearance`, `get-reading-guide`, `find-probable-cause`) with 6-component descriptions, compact default output (< 300–400 tokens, `detailLevel`/`filePath` progressive disclosure), and recoverable error objects. Never claim the UI "Copy fix instructions" clipboard button as an MCP integration.
2. **Never call Teamwork Graph from a trigger.** `requestTeamworkGraph()` runs `asUser()`, which does not exist in triggers. Use TWG in UI resolvers / Rovo actions (`src/data/twgClient.ts`) with granular scopes (`read:graph:issue:jira`, `read:graph:team:atlassian`) and install the app in Jira. Prefer curated TWG queries (`atlassianUserAssignedJiraWorkItems`, `atlassianTeamMembers`) over persisted Cypher, set `operationName` with `pranata_` prefix, check `!json.errors?.length && json.data` (TWG can return HTTP 200 with `errors`), and always fall back to Jira REST automatically.
3. **Always check composite KVS cache before calling `@forge/llm`.** LLM free allowance is **0 credits** and bills twice (tokens + idle function GB-seconds). Key cache by `audit:{diffHash}:{contextDigest}` (hash of filtered diff + hash of sliced Jira AC & Confluence rules), never the commit SHA, and never store cache in Node.js global variables (Lambda containers can be reused across tenants). Apply lightweight burst-push cooldown (`lastLlmRunAt`) while preserving a manual "Run check now" trigger, and set measured `timeoutSeconds` on LLM-calling functions.
4. **First line of every Bitbucket trigger handler:** `if (event.selfGenerated) return;` to prevent infinite event loops. Use a single fan-out handler (`on-pr-merged-fn`) for `avi:bitbucket:fulfilled:pullrequest` to serve both **Trace** and **Watch**.
5. **Merge check reads KVS only & blocks only on deterministic failures.** `bitbucket:mergeCheck` must never invoke LLMs, external/REST calls, or SQL queries. Only deterministic failures (missing test evidence or deterministic mixed-intent heuristics) may block merge; `@forge/llm` findings are strictly advisory.
6. **Zero external egress.** Keep all calls within Atlassian/Bitbucket platform APIs (`Runs on Atlassian`); never add `permissions.external` to `manifest.yml`.
7. **Strict TypeScript, KVS discipline, & Forge SQL constraints.** Use `strict: true`, avoid `any` at boundaries, unwrap Bitbucket repository `{uuid}` once via `unwrapUuid()` at the boundary. Write to `@forge/kvs` only on state transitions (overwrite latest state + 1–2 line summary, never unbounded append, never write on panel render), delete all `pr:{repoUuid}:{prId}:*` keys on `fulfilled`/`rejected`, and maintain a structured open-PR index for **Watch**. In `@forge/sql` (`pr_ownership`, `pr_ownership_file`, `delivery_event`, and `file_bug_history` for closed-loop risk history), use no foreign keys, one statement per query, `SELECT` within 5 seconds, `LIMIT 10` on bug attribution, and pagination on dashboard queries.
8. **Pure deterministic core.** Keep `src/core/` free of `@forge/*` imports so unit tests run fast under `vitest`. Implement deterministic 3-tier auto-compaction (`~2,000` token budget, risk-weighted by `churn x past_bug_count x AC_relevance` with time decay on `last_bug_at`: `1.0` < 30d, `0.5` 30–90d, `0.2` > 90d) in `src/core/contextPacker.ts` & `riskRank.ts`, and section-aware Jira/Confluence slicing in `src/core/contextSlice.ts`.
9. **LLM prompt, tool-calling, & grounding discipline.** `@forge/llm` has no native `response_format` / strict `json_schema`: define 1 tool with a strict JSON schema and force it via `tool_choice`, then validate output in TypeScript with a grounding gate that drops any finding referencing files outside `changedFiles`. Use Claude Haiku (`claude-haiku-4-5-20251001` or `claude-haiku-5-5`) for `Check`, `Watch`, and `Trace`, and Claude Sonnet (`claude-sonnet-4-6` or `claude-sonnet-5`) for `Decide` reading guides. Do not pass `temperature` or `top_p` by default. Order prompts static-first: System & schema -> Confluence rules -> Jira AC -> Risk-packed diff.
10. **Graceful degradation.** Missing or disabled Rovo/AI, TWG permission denial, unavailable Confluence, or empty SQL history must report `unknown` or `skipped` clearly—never silently pass and never crash.
11. **No fabricated metrics.** Never include unmeasured latency or time-saved numbers.
12. **Language.** Write repository code, comments, and tracked docs in English; follow Conventional Commits (`feat(check): ...`, `fix(decide): ...`, `chore: ...`, `docs: ...`).

## Code conventions

- `src/core/` imports nothing from `@forge/*`. Pure functions over plain data (`contextPacker.ts`, `filterCleanDiff.ts`, `contextSlice.ts`, `diffHash.ts`, `testEvidence.ts`, `mixedIntentHeuristic.ts`, `riskRank.ts`); tested under `vitest` with no tunnel and no quota.
- `src/llm/` (`prompts.ts`, `schemas.ts`, `client.ts`) for `@forge/llm` prompt builders, forced tool schemas, grounding validators, and fallback handling.
- `src/data/` (`sqlSchema.ts`, `ownershipRepo.ts`, `kvsStore.ts`, `twgClient.ts`) for `@forge/sql`, `@forge/kvs`, and Teamwork Graph boundaries.
- `src/modules/{check,decide,watch,trace}/` for orchestration. Decision gates live here; business rules belong in `src/core/`.
- `src/rovo/` (`agent.ts`, `mcpTools.ts`) for `rovo:agent` and `rovo:mcp` action handlers.
- Every independent API call inside one handler goes in a single `Promise.all()`.
- Repository UUIDs arrive from Bitbucket wrapped in `{}` and Forge storage rejects that form. Apply `unwrapUuid` at the boundary, once.

## Testing

- The deterministic core is unit-tested against real fixture diffs under `vitest`.
- **Prompt iteration happens against recorded fixtures, not the live API.** Call the live API once to capture a response, commit the fixture, then iterate offline.
- Trigger handlers are tested by invoking them with captured event payloads, not by pushing to Bitbucket.
- CI runs typecheck, lint, and tests on every PR.

## Scope discipline

- One PR per row in [`docs/05-PLAN.md`](docs/05-PLAN.md). Do not merge two.
- Do not add features that are not in the plan.
- If you believe the plan is wrong, say so and stop. Do not improve it silently.

## Things that are deliberate, not oversights

Do not "fix" these:

- **Acceptance-criteria and cross-doc-drift findings are advisory, not blocking.** Only deterministic failures block a merge.
- **Every destructive or state-mutating Lead action takes two clicks**, one to propose and one to approve.
- **An unavailable check reports `unknown`, never a pass, and never blocks.**
- **The merge check reads KVS and nothing else** — no LLM, no REST, no SQL.
- **Dashboard metrics are computed from `delivery_event` at read time**, never stored pre-computed.
- **No performance number appears in any document or pitch unless it was measured.**
