# Contributing to Pranata

## Workflow

- Keep PRs small, focused, and scoped to a single task.
- Use Conventional Commits: `feat(...)`, `fix(...)`, `chore(...)`, `docs(...)`, `test(...)`.
- Ensure typecheck, linter, and `vitest` unit tests pass before opening or merging a PR:
  ```bash
  npm run typecheck
  npm run lint
  npm test
  ```

## Engineering Guardrails

- Do not introduce external network calls outside Atlassian/Bitbucket (`Runs on Atlassian`).
- Keep `src/core/` pure TypeScript with zero `@forge/*` dependencies.
- Always guard Bitbucket event handlers against `event.selfGenerated` as the first executable line.
- Always check the filtered-diff-hash cache before invoking `@forge/llm`, and keep `bitbucket:mergeCheck` reading KVS cache only.
- Never use `any` at integration boundaries; validate external payloads and model JSON responses into declared types.
- Do not invent unmeasured performance numbers.
- Keep all repository code, comments, commit messages, and tracked documentation in English.
