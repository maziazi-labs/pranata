# Contributing to Pranata

## Workflow

- Keep PRs small, focused, and scoped to a single task.
- Use Conventional Commits scoped to modules (`check`, `decide`, `watch`, `trace`, `core`, `llm`, `data`, `rovo`), e.g., `feat(check): ...`, `fix(decide): ...`, `chore: ...`, `docs: ...`, `test(core): ...`.
- Ensure typecheck, linter, and `vitest` unit tests pass before opening or merging a PR:
  ```bash
  npm run typecheck
  npm run lint
  npm test
  ```

## Engineering Guardrails

- Do not introduce external network calls outside Atlassian/Bitbucket (`Runs on Atlassian`, no `permissions.external` in `manifest.yml`).
- Keep `src/core/` pure TypeScript with zero `@forge/*` dependencies.
- Always guard Bitbucket event handlers with `if (event.selfGenerated) return;` as the first executable line, and route `avi:bitbucket:fulfilled:pullrequest` through one fan-out handler serving **Trace** and **Watch**.
- Check the composite KVS cache (`audit:{diffHash}:{contextDigest}`, never Node.js globals) before invoking `@forge/llm`. Force structured JSON via `tool_choice`, validate findings against `changedFiles`, use Haiku/Sonnet tiering without default `temperature`/`top_p`, and keep `bitbucket:mergeCheck` reading KVS cache only (blocking only on deterministic failures).
- Write to `@forge/kvs` on state transitions only (never on panel render), unwrap repository `{uuid}` once at the boundary, and clean up `pr:{repoUuid}:{prId}:*` keys when a PR is fulfilled or rejected.
- Follow `@forge/sql` rules: no foreign keys, one statement per query, `SELECT` under 5 seconds, `LIMIT 10` on bug attribution, and paginated dashboard queries.
- Call `requestTeamworkGraph()` `asUser()` only from UI resolvers or Rovo actions (never triggers), prefer curated queries with `pranata_` `operationName`, check HTTP 200 `errors[]`, and keep automatic Jira REST fallback.
- Keep `rovo:mcp` limited to the 3 outcome-oriented tools (`get-pr-clearance`, `get-reading-guide`, `find-probable-cause`) with compact default payloads (< 300–400 tokens) and recoverable error objects.
- Never use `any` at integration boundaries; validate external payloads and model JSON responses into declared types.
- Do not invent unmeasured performance numbers.
- Keep all repository code, comments, commit messages, and tracked documentation in English.
