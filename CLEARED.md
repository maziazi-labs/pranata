# Cleared — the specification of Pranata

**Pranata** is a Forge app that puts the context of a pull request *next to*
the pull request: the Jira ticket that names it, the Confluence page that
records the decisions behind it, and the bug history of the files it touches
— where one exists (§ 1).
It is one product in two apps, it runs entirely on Atlassian's own runtime
(*Runs on Atlassian*), and it degrades honestly — a check that could not
answer says so and never passes for a silence.

This document is the specification a reviewer reads first. It holds the
**contract**, not the implementation: what the product promises, where each
promise is kept, and what it deliberately does not do. Every claim here is
checked against the code, and the file that holds it is named.

The name of the document is the name of the product's own word: a pull
request is **cleared** when the gate let it merge, and **held** when it did
not. Those are the two words the whole product is built around.

---

## 1. The loop

One pull request, four surfaces, one loop that is meant to close on itself.

```
   the ticket  ──►  the brief  ──►  the check  ──►  the verdict
   (Jira)          (acceptance        (deterministic +    (panel,
                    criteria,         reasoned)            card,
                    decisions)                              merge gate)
                          │                                     │
                          │                                     ▼
                          │                            the Lead's decision
                          │                            (propose → confirm)
                          │                                     │
                          ▼                                     ▼
                    the drift  ◄──  a requirement that changed  ──►  the split
                 (requirement vs. code)                          (new requirement,
                                                                  separate pull request)
                          ↑ the drift is read from the brief, against
                            the brief of the open — see below
                                                                        │
                            ┌───────────────────────────────────────────┘
                            ▼
                     the bug, the owner, the trail
                  (the trail gives the app a candidate; the app attributes
                   the bug to a pull request that probably caused it, in its
                   own delivery log; bug history → the risk of a file → the
                   next pull request)
                     ↑ closes through the brief envelope — see below
```

The drift arrow is drawn with the same honesty as the last one: **the pull
request app cannot read the ticket, so the drift is read from the brief**
instead — the criteria reach that app as the brief, carried by a person into
the pull request description, and not by reading Jira (§ 3).

The last arrow is the part that is not a code review tool: a bug that is
reported against a file raises the weight of that file in the **next** pull
request that touches it, so the history of what went wrong is an input to
the next decision rather than a report that is read once.

**One of the two arrows of the trail now closes, and this specification says
which one.** The pull request app leaves the trail of a merged pull request in
**one comment on the pull request** (`apps/bitbucket/src/modules/trace/
onMergedFanout.ts` → `writeTrailComment()`), and a person carries that trail
into the description of the ticket, exactly as with the brief. The site app
then writes **its own copy** of the ownership — `pr_ownership` and
`pr_ownership_file` — ranks the candidates, records the attribution and writes
the history of the files (`file_bug_history`), all of it in the site app's own
database (`apps/site/src/modules/trace/onBugCreated.ts`). A bug is not
attributed to a guess: when the app has **no candidate at all** — no trail was
ever carried into this installation, or the model could not be reached — the
answer is `unknown`, and no history is written for it. The candidates of an
earlier trail stay in this app's own database, so a bug whose own report
carries no trail may still be attributed to the pull request of that earlier
trail, among the ten newest that touched the files the report names.

**The other arrow closes through the brief envelope.** The two apps keep two
separate databases because the platform does not let one app hold a pull
request scope and a site scope at the same time (§ 2), so the pull request app
cannot read the site app's `file_bug_history` table directly. Instead, when
the site app compiles a `pranata:brief:v1` envelope for a ticket, it includes
the historical bug counts of the relevant files; when a person stages that
brief in a pull request description, the Check pipeline merges those entries
with its own local history (`apps/bitbucket/src/modules/check/pipeline.ts` →
`bugHistoryOfBrief(brief)` merged with `readHistoryOf()`), so files that
carried bugs in the site app are ranked first in the next review. Without a
staged brief, the pull request app sees only its own database. End-to-end live
observation of this closed-loop ranking has not yet been logged in
`docs/MEASUREMENT-LOG.md`.

| The names the review vocabulary uses | The names this product uses | Where it lives |
|---|---|---|
| Preflight | **Check** | `apps/bitbucket/src/modules/check/` |
| Tower | **Decide** (the Lead's modal; the requirement drift is read inside it, in `requirementDrift.ts`) | `apps/bitbucket/src/modules/decide/` |
| Drift | **Watch** (the overlap radar and the stale watchdog) | `apps/bitbucket/src/modules/watch/` |
| Blackbox | **Trace** (bug attribution and the trail) | `apps/bitbucket/src/modules/trace/`, `apps/site/src/modules/trace/` |
| — | **Brief** (the site app: the compiled context) | `apps/site/src/modules/brief/` |

The review vocabulary names **four** of the five surfaces; the fifth, the
Brief, is this product's own. The product's own names are the ones in the
code and in the interface, and the **Drift** of the review vocabulary is the
**Watch** module — the overlap radar and the stale watchdog, renamed in
`26f943f` — not the drift of a requirement against the code, which is read
inside **Decide**.

## 2. Two apps, one product

The platform does not let one Forge app hold a pull request scope and a site
scope at the same time. So Pranata is published as **two** apps, and each
holds only what it reads.

| | **Pranata Bitbucket** | **Pranata** |
|---|---|---|
| Lives in | a Bitbucket workspace | a Jira/Confluence site |
| Reads | pull requests, diffs, repositories | Jira tickets, Confluence pages, the Teamwork Graph |
| Surfaces | pull request panel, pull request card, Decide modal, merge check | Jira issue panel (bug trace), Jira issue panel (brief), the MCP tool `compile-pr-brief` |
| Holds | `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`, `read:repository:bitbucket`, `storage:app` | `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:graph:issue:jira`, `read:graph:user:atlassian` |
| Database | its own | its own |

The two apps share the code under `src/` and **nothing else**: a module of
one app does not import a module of the other, and neither reads the other's
storage. A consequence the reviewer will notice on the screen is written down
in §7.

## 3. The surfaces

| Surface | Manifest key | App | What it is |
|---|---|---|---|
| The panel of a pull request | `bitbucket:repoPullRequestOverviewPanel` | Bitbucket | the verdict, the things to fix, and what it could not tell |
| The card of a pull request | `bitbucket:repoPullRequestCard` | Bitbucket | the same verdict in a badge and one sentence |
| The Lead's modal | `bitbucket:repoPullRequestAction` | Bitbucket | the reading guide, the drift of the requirements, and the two clicks |
| The merge gate | `bitbucket:mergeCheck` | Bitbucket | the only surface that may stop a merge |
| The bug panel of a Jira issue | `jira:issuePanel` | Site | the likely owner of a bug, their workload, and the one click that assigns it |
| The brief panel of a Jira issue | `jira:issuePanel` (`pranata-pr-brief`) | Site | the compiled brief, to be pasted into the pull request |
| The Rovo agent | `rovo:agent` | Bitbucket | one question answered from the same verdict the panel shows |
| The MCP server | `rovo:mcp` | both | four read-only tools (`get-pr-clearance`, `get-reading-guide`, `find-probable-cause`, `compile-pr-brief`) |

**The drift is read from the brief, against the brief of the open.**
The pull request app declares **no Jira scope** — `read:pullrequest:bitbucket`,
`write:pullrequest:bitbucket`, `read:repository:bitbucket` and
`storage:app` — so the read of a ticket always fails
(`apps/bitbucket/src/api/jira.ts`). The criteria reach that app as the
**brief**, carried by a person into the description of the pull request, and
not by reading Jira. The **first check** that finds a brief keeps it as the
brief of the open (`pr:{repo}:{id}:briefAtOpen`), and the Lead's modal
compares the brief of the description now against that snapshot
(`apps/bitbucket/src/modules/decide/modal.ts`). The drift is therefore
**known** where the criteria can be placed, and it stays `unknown` where they
cannot: the description carries no brief (the ticket cannot be read), the
brief carries no moment of its compilation, or the snapshot of the open is
missing while the brief was compiled after the pull request was opened —
then the modal says so rather than guessing.
**Approve & split the rest** is what the modal offers when the drift is
known, and the split carries the criteria that drifted.

## 4. The verdict, and the gate

The pipeline writes **one** status, and the gate reads **only** that status.

| The verdict says | The status written | The gate |
|---|---|---|
| A deterministic check failed with a blocking finding | `NEEDS_FIX` | **holds** the merge |
| Every deterministic check answered and nothing held it back | `READY_FOR_LEAD` | clears it |
| The deterministic checks passed and only an **advisory** check could not tell | `CHECKED_WITH_GAPS` | holds nothing, clears nothing (`unknown`) |
| Anything else — a check that could not tell | **nothing is written** | holds nothing, clears nothing (`unknown`) |

Three rules decide which row a pull request falls into, and they are the rules
of the core (`src/core/checkVerdict.ts`, `src/core/mergeGate.ts`):

1. **A check that could not answer is never a pass and never blocks.** A
   missing status, an unreadable state, a model that could not be reached:
   all of them hold nothing, and they clear nothing either.
2. **Only a deterministic failure holds a pull request.** The findings of the
   audit — a criterion nothing addresses, a decision the diff contradicts —
   are advisory. They are shown; they never stop a merge.
3. **The merge gate reads the key-value store and nothing else.** No model,
   no REST, no SQL, on the merge path, where the answer has to be the same
   every time.

## 5. The degradation contract

A dependency that is missing is reported, never absorbed. The two words the
product uses are **`unknown`** (it could not tell) and **`skipped`** (the
answer stands, one input was left out).

| The dependency that is missing | What the product says | Where it is held |
|---|---|---|
| The model is not enabled on the site | `unknown`, with the reason that the AI is not enabled | `src/llm/reasons.ts` (`REASON_AI_NOT_ENABLED`) |
| The ticket, its comments, its criteria, the page or the diff could not be read | `unknown` — the model is not asked about a half-read context | `apps/bitbucket/src/modules/check/pipeline.ts` |
| The history of the bugs could not be read | `skipped` — the answer stands, the files were ranked without the history | `apps/bitbucket/src/modules/check/pipeline.ts` |
| The Teamwork Graph denied the read | the workload is read from the Jira REST API instead, and the answer says where it came from — **never an empty list** | `apps/site/src/data/twgFallback.test.ts` |
| The store could not be reached | `unknown`; nothing is spent on a blind guess | `src/data/kvsStore.ts` |
| The pull request is too big for one call | the diff is compacted in three tiers and the text says what was left out | `src/core/contextPacker.giantPr.test.ts` |

Every one of these is held by a test that fails when the state is lost. The
scenario suites are `apps/bitbucket/src/modules/check/degradation.test.ts`,
`apps/bitbucket/src/modules/check/mergeCheck.test.ts`,
`apps/site/src/data/twgFallback.test.ts`,
`apps/site/src/modules/brief/briefCompiler.test.ts` and
`src/core/contextPacker.giantPr.test.ts`.

## 6. The data

The key-value store holds what is ephemeral, and the SQL database holds the
trail. The manifests are the contract.

### The key-value store (`src/data/kvsStore.ts`)

| Key | Holds | Lifetime |
|---|---|---|
| `pr:{repoUuid}:{prId}:state` | the status, the commit, the failures | deleted when the pull request is fulfilled or rejected |
| `pr:{repoUuid}:{prId}:files` | the changed paths of the platform | same |
| `pr:{repoUuid}:{prId}:lastLlmRunAt` | the moment of the last model run, and the hashes it ran against | same |
| `pr:{repoUuid}:{prId}:claim` | the claim on the next run | released when the run ends |
| `pr:{repoUuid}:{prId}:takeover:{coldClaimId}` | the arbitration of the takeover of one cold claim | released only when the run that took it could not write the claim; otherwise it is not deleted and goes cold by itself — the value carries the moment it was written |
| `pr:{repoUuid}:{prId}:overlapClaim` | the claim on the overlap comment | given back when the comment is written |
| `pr:{repoUuid}:{prId}:staleReminder` | the moment a quiet pull request was reminded about, once | deleted when the pull request is fulfilled or rejected |
| `pr:{repoUuid}:{prId}:overlapComment` | the comment the overlap radar posted, and its text | same |
| `openpr:{repoUuid}:{prId}` | one entry per open pull request | 30 days |
| `watch:open-pr-manifest` | the list of the keys of the index | 30 days |
| `watch:open-pr-state` | what the Watch module knows about the index | 30 days |
| `audit:{diffHash}:{contextDigest}` | the validated verdict | 7 days |
| `guide:{diffHash}` | the validated reading guide | 7 days |
| `cutoff:{diffHash}:{contextDigest}` | the marker that says the answer to this diff was cut off | trusted for an hour; the platform expires it after 7 days |
| `forget:proposal:{id}` | the record of a proposal to forget | 1 day |
| `forget:audit:{…}` | the audit of a forgetting | 365 days |

**The cache is keyed by the hash of the filtered diff, never by the commit
SHA** (`src/core/diffHash.ts`). A push that only reformats a lockfile
produces an identical filtered diff, so it is answered from the cache and the
model is not asked again; keying on the SHA would ask the model again on
every push. What that costs in credits is not stated here, because the AI
meter of the platform has not been read. The context digest is in the key of
the verdict so that a changed acceptance criterion invalidates a verdict that
was reached against the older criteria.

### The database (`src/data/sqlSchema.ts`)

Four tables, one engine (MySQL, the platform's TiDB), no foreign keys, one
statement per query, and the indexes inside the `CREATE TABLE`.

| Table | One row is |
|---|---|
| `pr_ownership` | one merged pull request: who wrote it, who approved it |
| `pr_ownership_file` | one changed file of one pull request |
| `delivery_event` | one decision the app recorded |
| `file_bug_history` | one file that has been blamed, and how often |

Every number a reader would want is an **aggregate over `delivery_event`
computed at read time**, and the reads are paginated — a `SELECT` has to
finish inside five seconds on the platform. Nothing is stored pre-computed.

## 7. What this product deliberately does not do

Three things are absent on purpose. A reviewer who finds them should read
the reason, not the absence.

| It is not there | Why |
|---|---|
| **A delivery dashboard** | The counts live in the database of the pull request app, and a Jira page would have to live in the site app, which may not read that database. A dashboard there would be a chart of one number and four empty ones — so there is none. The aggregates and the pagination are in the data layer, and the demo says this out loud. |
| **A card on a Jira issue that names a pull request of the pull request app** | The site app may not read Bitbucket at all — the platform forbids a site scope and a pull request scope in one app. A panel that named a pull request it cannot see would claim something it does not know. The panel names **only** the pull request **this app traced the bug to**, out of its own database: that pull request was carried into the ticket as text by a person, and this app attributed the bug to it. Beside that, the panel answers the question it *can* answer: **who likely owns this bug**, measured from the Jira issues that mention the module the report names, with their workload read from the Teamwork Graph, and one click that assigns the bug to that owner. |
| **A number that was not measured** | The latency of the check handler is measured and written down: the cold run took **18667 ms** and the warm run **7804 ms**, and the cache answered **10863 ms** faster — 58 % of the duration of the cold run. No figure of a time saved appears anywhere in this repository, and no figure of the credits of a run appears either, because neither has been measured: the credits are the AI meter of the platform, the only source of truth for a credit, and it has not been read. The procedure that produces them is in `README.md` § "Measuring Credits and Handler Timings", and the log it fills in is `docs/MEASUREMENT-LOG.md`. |

## 8. The rules of the code

| Rule | Where it is kept |
|---|---|
| `src/core/` imports nothing from `@forge/*` — the core is pure and runs fast under vitest | `src/core/` |
| TypeScript is strict, and no boundary takes an `any` | `tsconfig.json` |
| Every read that does not depend on another is in a single `Promise.all` | the pipeline in `apps/bitbucket/src/modules/check/pipeline.ts` |
| A repository UUID arrives wrapped in `{}` and is unwrapped once, at the boundary | `src/core/uuid.ts` |
| Every sentence a person reads is written down once, with a reason code | `src/llm/reasons.ts`, `src/core/decideModal.ts`, `apps/bitbucket/src/modules/check/reasons.ts`, `apps/site/src/modules/brief/reasons.ts`, `apps/site/src/modules/trace/reasons.ts` |
| Every destructive or state-mutating action takes two clicks, and the second one is enforced by the server | `src/core/decideModal.ts`, `src/core/forgetSurface.ts` |
| A trigger handler stops the events the app itself caused | the first line of `onPullRequest.ts`, `onMergedFanout.ts`, `onRejected.ts`, `onBugCreated.ts` |

## 9. Where the evidence lives

| What | Where to read it |
|---|---|
| The pipeline of the check, the gate, the panel | `apps/bitbucket/src/modules/check/README.md` |
| The Lead's modal, the reading guide, the drift | `apps/bitbucket/src/modules/decide/` |
| The overlap radar, the stale watchdog | `apps/bitbucket/src/modules/watch/README.md` |
| The fan-out, the cleanup, the forgetting of the trail | `apps/bitbucket/src/modules/trace/README.md` |
| The bug panel and the likely owner | `apps/site/src/modules/trace/README.md` |
| The Rovo agent and the MCP tools | `apps/bitbucket/src/rovo/README.md`, `apps/site/src/rovo/README.md` |
| The reasoning layer and every sentence | `src/llm/README.md` |
| The keys, the scopes, the SQL | `src/data/README.md`, `src/api/README.md` |
| What has been *observed*, and what has not | `docs/RUBRIC-EVIDENCE.md` |
| The listing copy, the Devpost copy, the resubmission steps | `MARKETPLACE.md`, `docs/DEVBEST.md` |
| How a judge installs and runs it | `docs/JUDGE-GUIDE.md` |

## 10. The documents this repository keeps

| File | What it is | Tracked? |
|---|---|---|
| `README.md` | the product, the setup, the runbooks | yes |
| `CLEARED.md` | this document — the specification | yes |
| `docs/JUDGE-GUIDE.md` | how a judge installs, seeds and reads the app | yes |
| `docs/DEVBEST.md` | the write-up of the submission, and the evidence of each prize | yes |
| `MARKETPLACE.md` | the listing copy and the console steps | yes |
| `docs/RUBRIC-EVIDENCE.md` | what has been observed, and what has not | yes |
| `docs/MEASUREMENT-LOG.md` | the log the credits and the timings are written into | yes |
| `docs/DEMO-BEATS.md` | the beat sheet of the five-minute demo | yes |
| `AGENTS.md` | the rules for an agent that works in this repository | yes |
| `docs/00-PLATFORM-CONSTRAINTS.md`, `docs/02-SPEC.md`, `docs/03-USE-CASES.md`, `docs/04-EXECUTION-RULES.md`, `docs/05-PLAN.md`, `docs/08-NAMING.md` | the working notes of the maintainer | **no — local only, by `.gitignore`** |

The working notes are local on purpose: they change while the work changes,
and the repository keeps only what a reader of the product needs. The
specification a judge reads is this document.
