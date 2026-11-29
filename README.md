# Pranata — PR Context Engineering for Atlassian

Context-aware pull request clearance and post-merge ownership attribution built on **Atlassian Forge** for [Codegeist 2026](https://codegeist2026.devpost.com/) (*Apps for Software Teams*).

## Why Pranata

Context for a pull request lives in **Jira** (tickets and acceptance criteria) and **Confluence** (architecture decisions), while code review happens in **Bitbucket**. **Pranata** bridges that gap across a four-stage loop:

1. **Preflight** — Checks acceptance criteria alignment, test evidence, and mixed intent before review, blocking merges via `bitbucket:mergeCheck` when holding.
2. **Tower** — Orders diffs by risk, surfaces requirement changes after PR creation, and supports two-click Lead decisions (*Approve & split the rest* or *Send back with fix plan*).
3. **Drift** — Detects file overlaps when `main` advances so authors can rebase early, alongside a stale-PR watchdog.
4. **Blackbox** — Records compact merge ownership in Forge SQL and helps attribute incoming bugs to the probable PR/author while feeding historical risk back into Preflight.

```
   Preflight ──► Tower ──► merge ──► Blackbox
       ▲                                 │
       │          Drift                  │ bug arrives,
       └──────── (main moved) ◄──────────┘ attribution points
                                           at a module
```

Blackbox feeds back into Preflight: a file with a bug in its history raises the risk weight on the next PR that touches it, closing the loop.

### The AI Boundary

Most of Pranata is deterministic TypeScript in `src/core/`. `@forge/llm` is only asked questions of *meaning*, and its outputs are schema-validated and cached by the hash of the filtered diff:

- **Deterministic:** file filtering, test-file correspondence, set intersection, elapsed time, churn, risk ranking, SQL lookups.
- **Model (`@forge/llm`):** acceptance-criteria coverage, mixed-intent detection, architecture-decision contradiction, probable-cause ranking.
- **Degradation:** A check that cannot run reports `unknown` or `skipped` with the reason stated — never a silent pass.

**Runs on Atlassian.** Zero external egress — no third-party API keys, no data leaving the Atlassian platform.

## Tech Stack

- **Platform & Language:** Atlassian Forge, Node.js, TypeScript (`strict: true`)
- **Atlassian Integrations:** Bitbucket (PR panels, card, action modal, `bitbucket:mergeCheck`, PR events), Jira (issue panel, project page, issue creation/assignment, issue trigger), Confluence (architecture context), Teamwork Graph API (*as user* with Jira REST fallback), Rovo (`rovo:agent`, `rovo:mcp`, `@forge/llm`)
- **Storage:** `@forge/kvs` (ephemeral state & diff-hash-keyed caches) and `@forge/sql` (ownership index & delivery events)
- **Testing & Tooling:** Vitest, ESLint, Forge CLI (`>= 13.3.0`)

## Repository Structure

```
src/
├── core/                  # Pure deterministic TypeScript (zero @forge/* imports)
├── modules/
│   ├── preflight/         # Pre-flight check pipeline, PR panel/card, mergeCheck gate
│   ├── tower/             # Risk-ordered reading guide, drift notice, two-click Lead modal
│   ├── drift/             # Overlap rebase radar + stale-PR watchdog
│   └── blackbox/          # Post-merge ownership index + bug attribution card
└── index.ts               # Forge function entrypoints
manifest.yml               # Atlassian Forge manifest
```

## Setup & Local Development (Judges & Contributors)

1. Create an Atlassian developer site with **Jira**, **Confluence**, and **Bitbucket**, and activate **Rovo** (without Rovo, AI checks report `unknown` while deterministic checks and the merge gate continue to run).
2. Install dependencies and log in to Forge CLI:
   ```bash
   npm install
   forge login
   ```
3. Run typecheck, linter, and unit tests for `src/core/`:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   ```
4. Deploy and install into **Jira** (installing into Jira ensures Teamwork Graph and cross-product Jira/Bitbucket flows work properly), then optionally tunnel for local development:
   ```bash
   forge deploy
   forge install --product jira
   forge tunnel
   ```

## License

[MIT](LICENSE)
