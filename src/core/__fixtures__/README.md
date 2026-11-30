# Fixtures

The fixtures the deterministic core is tested against. They are read by the
test files only: nothing in `src/core/` imports them, so the Forge bundler
never reaches them.

## `demo-changes.diff`

A unified diff of the demo repository (`pranata-demo`), taken from a real
commit of a local working copy of that repository's files. It holds one file
of every kind the diff filter removes — a lockfile, generated output, vendored
code and a binary asset — and one file (`src/summary.js`) that is longer than
the per-file budget of 150 lines.

## `demo-changes-alt-commit.diff`

The same change set as it arrived in a different commit, with the lockfile
churned: a different blob hash and a different version bump. The two diffs
are **not** the same bytes, and their filtered forms **are** — which is the
property the cache key rests on. A push that only touches the dependency
tree must not cost a second model call.

## `jira-issue.json`, `jira-issue-changed-criterion.json`, `jira-issue-custom-field.json`

A Jira issue in the shape the issue endpoint returns it, the same issue with
one acceptance criterion changed, and the same issue with its criteria held in
a custom field (`customfield_10101`) instead of the default one.

## `jira-comments.json`

The comments on that issue: one before the pull request was created, one
after it, and one that was never edited — it carries a `created` timestamp
but no `updated` one.

## `readFixture.ts`

The reader the tests use. It reads a fixture and checks that it holds what
the test expects, so that a fixture that changed its shape fails the test
instead of being read as an empty payload.

## `confluence-page.json`, `confluence-page-changed-heading.json`

A Confluence page in the shape the page endpoint returns it, with its body in
`body.storage.value`, and the same page with one heading changed.
