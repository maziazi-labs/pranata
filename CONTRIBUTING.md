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
- **The rules above are enforced by the branch, not by good intentions.** `main`
  is protected and requires three status checks — `ci / verify`,
  `secrets / gitleaks` and `title / lint-title` — with the branch up to date
  before merging. Force-pushes and deletions are refused, and the protection
  applies to administrators too, because the only committer is one.
  Required reviews are deliberately **not** set: a one-person repository with
  a review requirement cannot merge anything. Revisit that when a second
  committer exists.
- **A required check must run on every pull request.** `ci.yml` used to skip
  a change that touched only markdown, which meant a documentation pull
  request never produced the check it was required to produce and could never
  merge. The filter is gone from the `pull_request` trigger; it stays on the
  `push` trigger, because a merge to `main` was already verified by the pull
  request that caused it.
- The release pull request is opened by `release-please`, whose push stops its
  workflows at the approval gate GitHub puts in front of a bot. **Approve the
  run before merging the release.** The required checks are what make this
  visible: until the run is approved the pull request has no check runs, and a
  pull request whose required checks have not run is blocked, not mergeable.

## Releases

- The version of the app is the `version` of `package.json`, and
  **release-please** is what moves it: every merge to `main` makes the
  **Versioning** workflow open a *release PR* that bumps the version, and the
  tag and the GitHub release are made when that release PR is merged.
- The release PR is an ordinary pull request — it goes through the same
  checks as any other, and **a person merges it**. The workflow never merges
  anything itself.
- The commits that reach `main` decide the bump: a `feat:` is a minor
  version, a `fix:` or a `perf:` is a patch, and a `docs:` or a `chore:` is
  no release at all.
- The **Versioning** workflow can also be run by hand from the Actions tab.

## Engineering Guardrails

- Do not introduce external network calls outside Atlassian/Bitbucket (`Runs on Atlassian`, no `permissions.external` in either manifest).
- Keep `src/core/` pure TypeScript with zero `@forge/*` dependencies.
- Keep the two apps apart: the app in `apps/bitbucket` holds pull request scopes and the app in `apps/site` holds site scopes, neither may declare a scope of the other, and neither may import a module or read the storage of the other.
- Always guard Bitbucket event handlers with `if (event.selfGenerated) return;` as the first executable line, and route `avi:bitbucket:fulfilled:pullrequest` through one fan-out handler serving **Trace** and **Watch**.
- Check the composite KVS cache (`audit:{diffHash}:{contextDigest}`, never Node.js globals) before invoking `@forge/llm`. Force structured JSON via `tool_choice`, validate findings against `changedFiles`, use Haiku/Sonnet tiering without default `temperature`/`top_p`, and keep `bitbucket:mergeCheck` reading KVS cache only (blocking only on deterministic failures).
- Write to `@forge/kvs` on state transitions only (never on panel render), unwrap repository `{uuid}` once at the boundary, and clean up `pr:{repoUuid}:{prId}:*` keys when a PR is fulfilled or rejected.
- Follow `@forge/sql` rules: no foreign keys, one statement per query, `SELECT` under 5 seconds, `LIMIT 10` on bug attribution, and paginated dashboard queries.
- Call `requestTeamworkGraph()` `asUser()` only from UI resolvers or Rovo actions (never triggers), prefer curated queries with `pranata_` `operationName`, check HTTP 200 `errors[]`, and keep automatic Jira REST fallback.
- Keep `rovo:mcp` limited to the 4 tools it exposes today — the 3 outcome-oriented tools of the pull request app (`get-pr-clearance`, `get-reading-guide`, `find-probable-cause`) and the 1 tool of the site app (`compile-pr-brief`) — with compact default payloads (< 300–400 tokens) and recoverable error objects.
- Never use `any` at integration boundaries; validate external payloads and model JSON responses into declared types.
- Do not invent unmeasured performance numbers.
- Keep all repository code, comments, commit messages, and tracked documentation in English.
