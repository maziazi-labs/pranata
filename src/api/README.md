# The boundary to the platform

Every read of an external API in `src/` goes through this folder. It is the
only place in `src/` that talks to `@forge/api`. `docs/` is gitignored, so
this file is the contract a reviewer needs.

| File | What it holds |
|---|---|
| `http.ts` | The shape every read answers with, the readers of a body, and the check a path segment has to pass |
| `bitbucket.ts` | The pull request, its diff, its diffstat, its commits, and the tree of the repository |
| `jira.ts` | The issue, its comments, the field its acceptance criteria live in, and the page it links to |
| `confluence.ts` | One page, in the storage format |

## What the boundary guarantees

1. **A read is a value, never an exception.** Every function answers
   `{ ok: true, value }` or `{ ok: false, failure }`. A failure is a **code**
   and a status: the platform answered and said no, or the answer never
   arrived, or the answer arrived in a shape this client cannot read. The
   caller turns the code into `unknown` or `skipped` — the sentences live in
   `src/llm/reasons.ts` and in the module that owns the check, and the code
   travels beside the sentence for the logs.
2. **Nothing is a silent pass.** A read that failed is not an empty list, an
   empty page or a pull request with nothing in it. A caller that cannot
   conclude anything says `unknown`.
3. **Every read runs as the app** (`api.asApp()`). The checks run on the
   pull request event, and a trigger has no user to run as. Teamwork Graph
   cannot be used here for the same reason — it only ever runs as the user.
4. **Every path is built with `route`, and every segment in it is checked
   first.** `safeSegment` refuses a segment that is empty, too long, holds a
   character that has a meaning in a path, or walks up the path — `route`
   refuses the last one by throwing, and a read that throws is a read that
   never happened.
5. **A list that was cut off says so.** A paginated read that hits the
   bounds of this client answers `complete: false`. A part of a diffstat is
   not a diffstat, and a part of a tree is not a tree: the caller may not
   draw a conclusion from either.
6. **The shape of the answer is this client's business.** The body is read
   with readers that return `null` for what they cannot read, and a value
   that is not the shape the caller needs is refused — the answer is not
   believed because the platform sent it.

## What a caller gets

```ts
type ApiFailureCode = 'not_found' | 'forbidden' | 'server' | 'unreachable' | 'unreadable';
type ApiFailure = { code: ApiFailureCode; status: number | null };
type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };
```

| What happened | What the caller gets |
|---|---|
| The platform answered 404 | `not_found` |
| The platform answered 403 | `forbidden` |
| The platform answered 5xx | `server` |
| The call never arrived | `unreachable`, with no status |
| The answer arrived in a shape this client cannot read | `unreadable` |
| The answer was a body that is not JSON | `unreadable` |
| The path could not be built from what the caller gave | `unreadable`, without a call |

A status the platform answers with that is none of these (a 302, a 429) is
`unreachable` with the status attached, so the cause is in the logs.

## The reads

| Read | Calls | Answers |
|---|---|---|
| `readPullRequest` | `GET /2.0/repositories/{repository}/pullrequests/{id}` | The title, the description, the branches and the head commit |
| `readPullRequestDiff` | `…/diff` | The raw git diff, as text |
| `readPullRequestDiffstat` | `…/diffstat` | The files, what happened to each, and the lines it changed |
| `readPullRequestCommits` | `…/commits` | The commits and the first line of each message |
| `listRepositoryPaths` | `…/src/{commit}/…` | The paths of the files of the repository, and whether the listing saw all of them |
| `readJiraIssue` | `GET /rest/api/3/issue/{key}?fields=…` | The issue and its fields |
| `readJiraComments` | `GET /rest/api/3/issue/{key}/comment` | The comments, and whether every page of them was read |
| `readConfluencePage` | `GET /wiki/api/v2/pages/{id}?body-format=storage` | The page, its title and its body |

The repository is addressed by its **UUID**, because the pull request event
carries the UUID and no slug. The slug form of the path is used when the
caller knows both halves of it — the panel knows them from the page's URL, a
trigger does not.

The diff is read as **text**: the platform answers that endpoint with
`text/plain`, and `src/core/filterCleanDiff.ts` reads that format.

The page is read in the **storage** format, which is the format the decisions
are written in. A page read in the wrong format has no headings, and a page
without headings cannot be sliced into the decisions it holds.

The acceptance criteria are read from whichever field the ticket keeps them
in: Jira Cloud's own field is `customfield_10111`, a team that keeps them in
a field of its own names that field, and `pickAcceptanceCriteriaField()`
answers which one carries them. The field that carries them is asked for by
name, and a field that is not asked for is not returned.

## What is bounded

| What | How much |
|---|---|
| Files in one page of a list | 100 |
| Pages of one list | 20 |
| Directories of one level of the tree | 16 |
| Levels of the tree | 3 |
| Comments of one issue | 20 pages of 100 |
| Characters of one path segment | 128 |

What does not fit is **reported**, not hidden: a diffstat that ran out of
pages answers `complete: false`, a list of commits answers `complete: false`,
and the tree answers `complete: false`.

## What was measured, and what was not

The Day-0 recon measured the pull request, the diff, the diffstat, the Jira
issue and the Confluence page against the dev site. The **commits endpoint,
the comments endpoint and the source endpoint were not measured** — the shapes
they are read for are the ones the platform documents, and the clients read
them defensively: a body that is a plain list of comments is read as well as
one that carries a `values` envelope, and a commit message is read as an
object with a `raw` text or as a plain string.

A path that the platform reported as **empty** is not a path: a removed file
has no new path, and the diffstat entry of a removed file is read by its old
path.

## The scopes the reads need

| Read | Scope |
|---|---|
| The pull request | `read:pullrequest:bitbucket` |
| The diff and the diffstat | `read:repository:bitbucket` |
| The issue and its comments | `read:jira-work` |
| The body of a page | `read:page:confluence` |

The **diff and the diffstat are refused with a 403 without
`read:repository:bitbucket`** — they are read from the repository, not from
the pull request. The manifest of the root app declares
`read:confluence-content.summary`, which is not enough for a page body — the
page body needs `read:page:confluence`. The manifest belongs to issue #25,
and this folder names the scope it has to carry.

## The merge check never comes here

The merge check reads the key-value store and nothing else — no REST, no
model, no SQL. It runs on the merge path, where latency is a correctness
concern.
