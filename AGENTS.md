# AGENTS.md

Instructions for AI coding agents working in **Pranata** (*PR Context Engineering for Atlassian*). Read this before touching anything.

---

## What this project is

**Pranata** is an Atlassian Forge app for Codegeist 2026 (*Apps for Software Teams*; bonus categories: *Best Agents*, *Atlassian MCP*, *Teamwork Graph*, *Marketplace*) that evaluates pull requests against Jira, Confluence, and Bitbucket context. Atlassian Forge is the native serverless foundation (`Runs on Atlassian`, zero external egress), hosting the backend runtime, merge gate, storage (`@forge/kvs` + `@forge/sql`), Bitbucket/Jira UI surfaces, and hybrid AI (`@forge/llm` + `rovo:agent` + `rovo:mcp`).

- **Check**: developer self-check (acceptance criteria, test evidence, mixed intent) + blocking `bitbucket:mergeCheck`
- **Decide**: reviewer risk-ordered reading guide, requirement-drift detection, and two-click Lead actions (*Approve & split the rest* / *Send back with fix plan*)
- **Watch**: overlap rebase radar when `main` moves + stale-PR watchdog
- **Trace**: post-merge ownership trail in `@forge/sql` + bug attribution card & one-click author assignment

Deadline: **22 December 2026, 12:00 pm PT**.

## Read these first, in this order

**Tracked — these are in the repository, and a judge reads them too:**

1. **[`CLEARED.md`](CLEARED.md)** — the specification: the loop, the surfaces, the verdict and the gate, the degradation contract, the data model, and what the product deliberately does not do. **If any other document, comment, or prior knowledge contradicts it, the code holds the truth and the document is what has to be fixed.**
2. **[`README.md`](README.md)** — the product, the setup, the runbooks of the demo and of the measurement.
3. **[`docs/JUDGE-GUIDE.md`](docs/JUDGE-GUIDE.md)** — how a judge installs, seeds and reads the app.
4. **[`docs/DEVBEST.md`](docs/DEVBEST.md)** — the write-up of the submission and the evidence of every prize claim.
5. **[`docs/RUBRIC-EVIDENCE.md`](docs/RUBRIC-EVIDENCE.md)** — what has been observed, and what has not.
6. **[`MARKETPLACE.md`](MARKETPLACE.md)** — the listing copy and the console steps of a resubmission.

**Local working notes — the six notes below live in `docs/` but are gitignored, so they are not in the repository and may be absent in a fresh clone. The other documents in `docs/` are tracked and are part of the repository. The notes are the maintainer's, not the contract; where they differ from the tracked files above, the tracked file wins.**

1. `docs/00-PLATFORM-CONSTRAINTS.md` — what the Forge platform actually does, and where the code holds the constraint.
2. `docs/04-EXECUTION-RULES.md` — twelve rules, each with the specific failure it prevents. Treat as a review checklist.
3. `docs/02-SPEC.md` — architecture, module map, data model, degradation contract.
4. `docs/03-USE-CASES.md` — the four module pipelines.
5. `docs/08-NAMING.md` — user-facing strings and naming conventions. Do not invent new strings.
6. `docs/05-PLAN.md` — the PR you are working on, and what it depends on.

## Non-negotiable platform & engineering rules

1. **Never call Rovo from a backend trigger.** Programmatic reasoning uses `@forge/llm` (`chat()`); `rovo:agent` is user-initiated and reads cached results.
2. **Never call Teamwork Graph from a trigger.** TWG runs as the current user (`asUser()`), which does not exist in triggers. Use TWG in UI resolvers / Rovo actions (with Jira REST fallback) and install the app in Jira.
3. **Always check cache before calling `@forge/llm`.** LLM free allowance is **0 credits** and bills twice (tokens + idle function wait). Key cache by the hash of the **filtered** diff, never the commit SHA.
4. **First line of every Bitbucket trigger handler:** `if (event.selfGenerated) return;` to prevent infinite event loops.
5. **Merge check reads KVS only.** `bitbucket:mergeCheck` must never invoke LLMs, external/REST calls, or SQL queries.
6. **Zero external egress.** Keep all calls within Atlassian/Bitbucket platform APIs (`Runs on Atlassian`).
7. **Strict TypeScript & boundary validation.** Use `strict: true`, avoid `any` at boundaries, unwrap Bitbucket repository `{uuid}` once at the boundary, and follow Forge SQL constraints (no foreign keys, one statement per query, `SELECT` within 5 seconds).
8. **Pure deterministic core.** Keep `src/core/` free of `@forge/*` imports so unit tests run fast under `vitest`.
9. **Graceful degradation.** Missing or disabled AI/TWG/Confluence/history must report `unknown` or `skipped` clearly—never silently pass and never crash.
10. **No fabricated metrics.** Never include unmeasured latency or time-saved numbers.
11. **Language.** Write repository code, comments, and tracked docs in English; follow Conventional Commits (`feat(check): ...`, `fix(decide): ...`, `chore: ...`, `docs: ...`).

## Code conventions

- `src/core/` imports nothing from `@forge/*`. Pure functions over plain data; tested under `vitest` with no tunnel and no quota.
- `apps/bitbucket/src/modules/{check,decide,watch,trace}/` and `apps/site/src/modules/trace/` for orchestration. Decision gates live here; business rules belong in `src/core/`.
- The two apps share the code at `src/` and nothing else: a module of one app may not import a module of the other, and neither may read the other's storage. An app may not hold a pull request scope and a site scope at the same time — the platform refuses a manifest that mixes the two families.
- Every independent API call inside one handler goes in a single `Promise.all()`.
- Repository UUIDs arrive from Bitbucket wrapped in `{}` and Forge storage rejects that form. Apply `unwrapUuid` at the boundary, once.

## Testing

- The deterministic core is unit-tested against real fixture diffs under `vitest`.
- **Prompt iteration happens against recorded fixtures, not the live API.** Call the live API once to capture a response, commit the fixture, then iterate offline.
- Trigger handlers are tested by invoking them with captured event payloads, not by pushing to Bitbucket.
- CI runs typecheck, lint, and tests on every PR.

## Scope discipline

- One PR per row in `docs/05-PLAN.md`. Do not merge two.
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
