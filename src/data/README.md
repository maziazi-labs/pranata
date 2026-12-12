# The data contracts

## The KVS contract

`src/data/kvsStore.ts` is the only place in `src/` that talks to `@forge/kvs`.
This file is the contract it keeps, in the repository rather than in a plan
document, so a reviewer can check a caller against it without leaving the
pull request.

The design rules and the reasons behind them are in the module header; this
file is the reference: the keys, the shapes, the scopes and what a caller
sees when the store cannot answer.

### The keys

| Key | Value | Lifetime |
|---|---|---|
| `pr:{repoUuid}:{prId}:state` | `{ status, commitSha, decidedAt, failures[], assigneeHint }` | Deleted when the pull request is fulfilled or rejected |
| `pr:{repoUuid}:{prId}:files` | `string[]` — the changed paths of the platform | Same |
| `pr:{repoUuid}:{prId}:lastLlmRunAt` | `{ id, at, diffHash, contextDigest }` — the last run | Same |
| `pr:{repoUuid}:{prId}:claim` | `{ id, at, diffHash, contextDigest }` — the claim on the next run | Released when the run ends |
| `pr:{repoUuid}:{prId}:overlapClaim` | `{ id, at }` — the claim on the overlap comment | Given back when the comment is written; goes cold after 30 seconds |
| `pr:{repoUuid}:{prId}:overlapClaimTakeover:{coldClaimId}` | `{ id, at }` — the arbitration of the takeover of one cold claim | The expiry asked of the platform is a backstop only; the value carries the moment it was written, and an arbitration older than the hold is taken over again under a key of its own |
| `openpr:{repoUuid}:{prId}` | `{ repoUuid, prId, updatedAt }` — one entry per open pull request | 30 days |
| `watch:open-pr-manifest` | `{ keys: string[] }` — the list of the keys of the index | 30 days |
| `watch:open-pr-state` | `{ at, complete, reason }` — what the Watch module knows about the list | 30 days |
| `audit:{diffHash}:{contextDigest}` | `{ value, writtenAt }` — the validated verdict and the moment it was reached | 7 days |
| `guide:{diffHash}` | `{ value, writtenAt }` — the validated reading guide | 7 days |

The list of the keys of the index (`watch:open-pr-manifest`) is what makes
the index readable on an install where the platform cannot list the keys of a
prefix: the query API is not available on every install, and an index that
cannot be listed is an index nobody can read. The list is written by the same
event that writes the entries, and it is written **first**: a list that names
a key that is not there yet loses nothing, while an entry that is not in the
list is a pull request nobody can see. The write is checked — the list is
read back, and a key that is not there is written again — because two events
that run in the same instant can each write the list they read. The list
shrinks as well: the cleanup of a pull request drops its key from the list,
so that the list does not go on naming a pull request that is no longer
open. A list that **cannot be read** is not changed at all: the write is
refused and reported, and the list is left as it is. A list that is **not
there** is a list to create. Building a new list on a list that could not be
read would drop every other open pull request from the index — and the check
of the write would not see it, because the list it reads back is the one it
has just written.

The list and the state are written with the **same 30-day expiry as the
entries they describe**, so the whole index expires together. A list that
outlives the entries it holds goes on naming pull requests that are no longer
open, and a state that outlives the list is a statement about a list that is
not there.

`watch:open-pr-state` says whether the list could be read whole. It is what
the panel shows when the Watch module could not compare the open pull
requests, so that the blindness is not a line in a log nobody reads. Only
the hourly sweep writes it: it reads the whole list on its schedule, and it
says what it could not read. A person asking in the panel does not write it.

The claim on the overlap comment (`pr:{repoUuid}:{prId}:overlapClaim`) is
what makes the comment of a pull request a **single** comment: reading the
comment and writing it are two steps, and two runs for the same pull request
can walk between them. The claim is taken with the platform's "fail if the
key is there" policy, so two runs that read at the same instant cannot both
take it, and it is given back when the comment is written. A claim whose run
fell over goes cold after thirty seconds, and the takeover of a cold claim is
arbitrated under a key of its own, so two runs that read the same cold claim
do not both take it over. The **value** of the arbitration carries the moment
the arbitration was made, so a run that fell over half way through the
takeover cannot lock the pull request out for ever: the platform is asked to
expire the key as a backstop only — the platform deletes an expired key
asynchronously, which may take hours — and an arbitration that is older than
the hold is taken over again under a key of its own. An install that refuses
the expiry option still gets the value; the key then does not expire on its
own, and the envelope says how old the arbitration is.

The claim is held against the **clock of the machine the run is made on**,
never against the moment of the event the run is about. An event that is
redelivered hours later must find the claim of the run that died with it as
cold as it is, or the pull request would never be told again.

Taking the claim has four answers, and each of them says something different:
the claim is **`taken`** (this run holds it), **`held`** by the run that holds
it, **`held`** by the run that is taking a cold claim over, or
**`unavailable`** (the store could not be reached or it refused the write, so
the run cannot tell whether another run is writing, and says that another run
may write to the pull request as well).

`repoUuid` is stored **unwrapped**: Forge storage rejects the `{...}` form, so
`unwrapUuid` runs once, at the boundary, and every key builder applies it
again only because it has to be safe on its own.

The changed paths under `pr:{repoUuid}:{prId}:files` are the changed paths
of the **platform**, not the filtered ones: the filter is a rule about what
the model is asked about, and not about what the pull request changed. The
Watch module reads this key, and it has to read what the platform says.

`audit:` and `guide:` are written down in `src/core/diffHash.ts`, next to the
hashes they are built from, and `kvsStore` takes them from there. The
identity of a model run is the hash of the **filtered** diff and the digest
of the sliced context — the same two halves the audit cache is keyed by — and
never the commit SHA: a push that only touches a lockfile has the same
filtered diff, and the cache answers it for free.

The caches carry an envelope so that the value knows when it was written. The
envelope decides the age of the value whatever the platform does with the
key's expiry, and a value that lost its envelope is reported as `invalid`
rather than as a miss: a miss is a bill.

### The scopes

A write needs a scope, and only two things hold one:

- `eventScope(payload)` — for an event handler. The payload has to be a pull
  request event: an `eventType` of `avi:bitbucket:…:pullrequest`, a
  repository with a UUID and a pull request with a number. The payload of the
  merge check is refused, so the merge check cannot write.
- `actionScope(request)` — for a person who pressed a button. The request has
  to carry `payload.actionId`, `payload.actionToken` or `payload.actionVerb`.
  Which of them the platform delivers has not been measured against a live
  install.

- `scheduledScope()` — for the hourly sweep of the Watch module. Nothing in
  a request can prove where that write comes from, so the scope is narrow by
  **what it may write**: the reminder of a stale pull request, and what the
  sweep knows about the list of the open pull requests. Nothing else — no
  state of a pull request, no file list, no cache.

The scopes are handed out by this module and kept in a private registry, so a
scope that was written by hand is refused at runtime — the compiler cannot
tell an event handler from a resolver. A panel that renders holds neither
scope and may only read.

### The model run

The run is claimed, not scheduled:

1. The claim is taken with the platform's "fail if the key is there" policy,
   on a key of its own, so two handlers that claim in the same instant cannot
   both win.
2. The last-run record is written before the model runs, so a burst of
   pushes is held back by the cooldown.
3. `completeLlmRun` releases the claim when the run ends — well or badly — so
   a failed run does not lock the pull request out of the model. A claim that
   is never released is taken over once it has gone cold.

A claim is refused with `already-audited` only when the same diff and the
same context were answered **and** that answer is still in the cache **and
can be read**. The caller brings the check that says what an answer is
(`parseCachedAnswer`), so that the claim and the read of the cache agree: an
envelope around a value that cannot be read is not an answer, and the run
asks the model rather than holding no claim while it does. A run that failed
leaves no answer, so the next run is allowed once the cooldown has passed.

The claim judges the cache with the **clock of the run** (`now`), and the
caller reads the cache with the same clock: one clock, so that the claim and
the read cannot disagree about the same entry. A claim that is taken and
whose last-run record cannot be written releases the claim again — the run
that took it never learns that it holds one, so it can never release it, and
a claim that is never released holds the pull request out of the model until
it goes cold. The refusal is passed on to the caller, which reports it as
what it is: a store that could not be written to.

The **last-run record** is the record of when the model last ran. A record
that cannot be read is not a record that is absent: this app does not know
when the model last ran, so it does not spend a credit as if it knew. The
claim is refused with `unavailable`, and the record is replaced by one that
can be read, so that the next run is judged by the clock and not by a record
nobody can read. A record written **before** the claims carried an id is
still a record: it says when the model last ran, and the cooldown is judged
by it.

### What a caller sees

| Situation | What the caller gets |
|---|---|
| The state is there | `{ kind: 'found', state }` |
| There is no state | `{ kind: 'missing' }` |
| The state is there but is not the shape this module writes | `{ kind: 'unreadable', reason }` |
| The store cannot be reached | `{ kind: 'unavailable', reason }` |

The changed paths answer the same way. A cached value answers `hit`, `miss`
or `invalid`. A model run answers `claimed`, `bypassed`, `held`,
`already-audited` or `unavailable`, and says whether the last-run record
could be read.

Nothing here is a silent pass: a value that cannot be read is never reported
as a value that is empty, and a store that cannot be reached never looks
like a pull request that holds nothing to block.

### What is bounded

| What | How much |
|---|---|
| Findings of one pull request | 5 |
| Lines of one finding | 2 |
| Bytes of one finding | 1024 |
| Bytes of the assignee hint | 128 |
| Changed paths of one pull request | 200 |
| Bytes of one changed path | 512 |

What does not fit is reported: `droppedFindings`, `droppedLines`,
`truncatedValues`, `droppedPaths`, `rejectedPaths` and `truncatedPaths`.

### The cleanup

When a pull request is fulfilled or rejected, every key under
`pr:{repoUuid}:{prId}:` goes — including a key this module did not write —
and the pull request is dropped from the open index. The result names the
keys that were deleted, the keys that could not be deleted, the keys that
were still there when the cleanup looked again, and whether the listing was
the whole truth.

An install without the query API can only see the keys this module writes,
so `listingComplete` is `false` there and a key another part of the app
wrote under the same prefix may have survived unseen.

---

## The SQL contract

`src/data/sqlSchema.ts` and `src/data/ownershipRepo.ts` are the only two
places in `src/` that talk to `@forge/sql`. This part of the file is the
contract they keep, in the repository rather than in a plan document, so a
reviewer can check a caller against it without leaving the pull request.

The design rules and the reasons behind them are in the module headers;
this part is the reference: the tables, the statements, the bounds and what
a caller sees when the store cannot answer.

### The tables

| Table | One row is | Written by | Read by |
|---|---|---|---|
| `pr_ownership` | one merged pull request | the Trace module | the Trace card, the dashboard |
| `pr_ownership_file` | one changed file of one pull request | the Trace module | the bug attribution lookup |
| `delivery_event` | one decision the app took | every module that decides something | the dashboard |
| `file_bug_history` | one file that has been blamed | the Trace module | the Check risk ranking |

`pr_ownership` is the index: `pr_key`, `author_id`, `reviewer_id`,
`jira_keys`, `merged_at`, `summary`. `pr_ownership_file` is the lookup
path: `pr_key`, `file_path`, `module_prefix`. `delivery_event` is the
metrics source: `id`, `pr_key`, `event_type`, `actor_id`, `occurred_at`,
`detail`. `file_bug_history` is the closed loop with the Check module:
`file_path`, `bug_count`, `last_bug_at`, `last_pr_key`.

The path of a file is stored the way every module spells it — normalised,
the way `normalizePath` in `src/core/pathOrder.ts` spells it — so one file
is one row and one lookup finds it. The module of a file is the first two
**directories** of its path: `src/core/invoice.ts` belongs to `src/core`,
`tests/invoice.test.ts` belongs to `tests`, and a file at the root belongs
to no module.

The delivery log has a key of its own over the pull request, the decision,
the instant and the actor, and the insert updates the row that is already
there. A trigger that is retried writes one decision, not two — **but only
if the retry writes the same instant**: `occurredAt` has to be the instant
of the decision, not the moment the row was written, or the retry is a
second decision. The instant is held with the thousandth of a second
(`DATETIME(3)`), so two decisions taken in the same second are two
decisions and not one row with the reason of the first lost.

There are **no foreign keys** — the engine does not support them — so a
delete removes the rows of `pr_ownership_file` first and the row of
`pr_ownership` after. The reverse order would leave files behind that
point at nothing. `deleteOwnership()` removes those two tables and
answers `{ removed, failed }` like every other scope — the decisions and
the bug history are left alone, and their count in the answer is zero.

Every table is created by a **named migration**. The names are stable, and
the platform's runner remembers the names it has applied, so applying the
schema again is a no-op rather than an error. `applySchema()` returns the
names it applied; `ensureSchema()` applies it once per module instance — a
warm container outlives an invocation — and remembers that it did. A schema
that fails to apply is **not** remembered: the failure is tried again on the
next call rather than poisoning the container.

The indexes are declared **inside** the `CREATE TABLE`. A separate
`CREATE INDEX` is not idempotent: if the index is created and the runner's
own bookkeeping then fails, the next run tries to create the index a second
time and the schema can never be applied again.

### The statements

Every string the repository runs is **one statement**. The platform does
not accept two statements in one query, and a query that grows a second
statement is a query that fails.

| Statement | Shape |
|---|---|
| `saveOwnership` | one `INSERT` with `ON DUPLICATE KEY UPDATE`, so a pull request that is recorded twice is updated rather than refused |
| `deleteOwnershipFiles` | one `DELETE` of the files of the pull request, run before the new ones go in, so a pull request that changed fewer files the second time does not keep the files it no longer has |
| `insertOwnershipFiles` | one `INSERT` with one tuple per file, in statements of at most 100 files, and an `ON DUPLICATE KEY UPDATE` so a file that is already there is updated rather than refused |
| `deleteOwnership` | one `DELETE` of the pull request, after its files |
| `deleteDeliveryEvents` | one `DELETE` of the decisions of the pull request |
| `deleteOwnershipFilesOfRepository`, `deleteOwnershipOfRepository`, `deleteDeliveryEventsOfRepository` | one `DELETE` each, with `WHERE pr_key LIKE ?` and the pattern `uuid:%` — the uuid of that repository, without the braces the platform spells it with, and a colon. The uuid carries no wildcard, no escape and no second colon — a uuid that does is refused — so the pattern names the rows of one repository and the rows of no other |
| `deleteAllOwnershipFiles`, `deleteAllOwnership`, `deleteAllDeliveryEvents`, `deleteAllFileBugHistory` | one `DELETE` each, with no condition: every row of the table |
| `countOwnershipOfPullRequest`, `countOwnershipFilesOfPullRequest`, `countDeliveryEventsOfPullRequest`, `countOwnershipOfRepository`, `countOwnershipFilesOfRepository`, `countDeliveryEventsOfRepository`, `countAllOwnership`, `countAllOwnershipFiles`, `countAllDeliveryEvents`, `countAllFileBugHistory` | one `SELECT COUNT(*)` each: the rows a delete is about to remove. The count of the whole installation carries a condition that is true of every row, so that its statement is not the same text as the statement of one pull request |
| `recordDeliveryEvent` | one `INSERT` with `ON DUPLICATE KEY UPDATE`, so a trigger that is retried writes one decision |
| `insertFileBugHistory` | one `INSERT` with one tuple per file, in statements of at most 100 files, and an `ON DUPLICATE KEY UPDATE`: the count is added to what is there, and the newest bug wins the date **and** the pull request, so the two always belong to the same bug |
| `readBugHistory` | one `SELECT` with `WHERE file_path IN (…)`, split into statements of at most 100 paths |
| `topBugAttribution` | one `SELECT` with a `JOIN`, `LIMIT 10` and a condition for each list that is not empty — a bug report names files *and* modules, and a report that names only one of them is an ordinary report. A list that is empty is left out of the statement: an `IN ()` with nothing in it is not a statement the engine can run. A lookup that names a repository adds `pr_key LIKE ?` with the pattern `uuid:%`, so a pull request lookup cannot answer with the rows of another repository that shares a module |
| `readDeliveryEvents` | one `SELECT` with `LIMIT ? OFFSET ?`, asked for one row more than the page holds, so that the page can say whether the log holds rows past it |
| `countDeliveryEvents` | one `SELECT COUNT(*)` |
| `countDeliveryEventsByType` | one `SELECT … GROUP BY event_type` |

Every read that can grow is limited and paged: a `SELECT` has to finish
inside five seconds, and one that asks for the whole table does not.

The counts are the exception. The two the dashboard reads are counted as
one: the dashboard's numbers are totals, and a total is a scan of the log.
The log holds one row per decision a person took, so it grows with the
decisions the app makes and not with the traffic it sees. The counts a
delete takes are the other exception: they ask for the whole table of the
scope the delete is about — one pull request, one repository, or the whole
installation — because that is the number the answer has to carry, and a
delete is asked for once rather than on every request. A `COUNT(*)` that
answers without a row is refused rather than read as zero: zero decisions
is a number the dashboard would draw, and zero rows removed is a number a
site would be told.

### The forgetting of the trail

The trail is kept on purpose, but a customer who needs it to be forgotten
needs a way to ask. The data layer answers three scopes, and **who may
ask and what a request means is the decision of the module above** — the
Trace module of the pull request app owns that, in
`apps/bitbucket/src/modules/trace/forget.ts`.

| Scope | What is removed |
|---|---|
| one pull request | its ownership row, its files and its decisions |
| one repository | every row whose key begins with the uuid of that repository and a colon |
| the whole installation | every row of every table of this app's database |

**The answer says how many rows were removed.** The rows are counted
before the delete, and the number the engine reports for the write is
preferred when it reports one — a runtime that answers a write with a list
of rows has said nothing about the count, and the count taken before the
delete is used then. The count is by table, because the tables are what
the trail is made of: `prOwnership`, `prOwnershipFile`, `deliveryEvent`
and `fileBugHistory`.

**The answer says what could not be removed, too.** The engine has no
transaction that spans the tables, so a delete that fails halfway leaves
the rows it did remove gone. Every table stands on its own: a delete that
fails does not stop the deletes that follow, and the rows that could not be
removed are named in the answer rather than hidden behind the failure of
another table. A count that cannot be read means the delete cannot run, so
nothing of that table was removed either, and that is reported the same
way. The answer of a scope is `{ removed, failed }`, and `removed` is
always a number per table — never a count that was invented.

**The audit of a forgetting is not among the rows it removes.** The rows a
forgetting removes *are* the trail, so the record of the request cannot live
among them: the installation scope removes every row of every table. The
record is written to the key-value store instead, under the prefix
`forget:audit:`, and it is written **before** the rows are removed — a
forgetting that happened is a forgetting that was written down, and a store
that refuses the line stops the removal rather than losing the record of it.
The line holds the kind of scope, the repository when the scope was one
repository, the account that asked and the moment; it is kept for a year,
and it is written by the person who confirmed, through a scope of its own
(`forgetPressScope`), so a render path cannot write one.

**The line of the audit is written for the wider scopes.** A forgetting of
one pull request writes no line: the scope that removes one pull request is
the scope a person may use without being an administrator of the workspace,
and the line is written for a forgetting of a whole repository or of the
whole installation.

**The year of the line is not a promise the store may refuse.** The expiry
of the line is asked for with the write, and a platform that refuses it would
keep the line for ever — which is not the life the app promises. The line is
then taken back out and the write is refused (`expiry-refused`), so the
forgetting is not carried out at all: a forgetting that cannot be written
down with the life it promises is not a forgetting the app is willing to
carry out.

**The record of a proposal is not among the rows it removes either.** The
first click of the forget surface writes it to the key-value store, under
the prefix `forget:proposal:` and under the id of the proposal, which is
the key of the record. The record holds the scope that was proposed, the
account that asked, the moment and the id; it is kept for a day, and the
platform expires it on its own schedule rather than at that exact moment.
The record is written with the platform's "fail if the key is there" policy,
so a proposal is never silently overwritten, and a record that is already
there is kept as it is. The second click reads the record back and refuses a
request the server knows no record for, and it **spends** the record before
it removes anything: one proposal is one forgetting. The record is written
through a scope of its own (`forgetProposalScope`), which the scope of the
confirmation cannot open and which cannot open the write of the line.

**The bug history is not part of the trail of a pull request, nor of the
trail of a repository.** The rows of that table are keyed by the path of a
file, and their count is a total over every pull request that ever touched
that file: a row cannot be split between the pull requests that filled it.
Deleting it would take the counts of the pull requests that were not
named, and keeping it leaves a row that names a pull request that is
gone. The counter of the files belongs to the files.

**The counter a customer has is the one of the site app.** The only writer
of that table is the site app — `apps/site/src/modules/trace/onBugCreated.ts`
— and each app has a database of its own, so the counter lives in the site
app's database. A delete of the pull request app's rows does not touch it:
the `fileBugHistory` count of an answer of that app is zero — the table is
empty there because that app never writes it — and the answer of its module
says out loud that the counter of the files is not removed here.

**What a delete does not do** is as much a part of the contract as what
it does: it does not touch the pull request, its comments, its diff or the
ticket — the app deletes its own record of them and nothing else — and it
does not touch the rows of the other app, because the two apps do not
share a database. It does not touch the keys of the store either: the
cached verdicts, the reading guides and the cut-off markers are keyed by
the hash of a diff and the digest of its context — the guide by the hash
of the diff alone — and not by a pull request, so a request cannot name
them. The verdict and the guide are trusted for seven days, and the
cut-off marker for an hour.

### What is bounded

| What | How much |
|---|---|
| Bytes of one ownership row | 1024 |
| Characters of one column | the width of that column, checked before the write |
| Characters of the detail of one decision | 1024 |
| Changed files of one pull request | 500 |
| Files in one `INSERT` | 100 |
| Files named by one attribution lookup | 100 |
| Modules named by one attribution lookup | 100 |
| Rows of one page of the delivery log | 100 |
| How far the delivery log may be paged | 10 000 |

What does not fit is **refused** with `SqlDataError('too-large')`, never
truncated: a truncated row is a row that lies. A value is checked against
the width of the column it goes into — the widths live in `COLUMN_LIMITS`
in `src/data/sqlSchema.ts`, and the DDL is written from them, so the width
of a column and the bound that protects it cannot drift apart. What the
engine would refuse is refused here first, with a reason, instead of
failing in the engine as something that looks like an outage.

### What a caller sees

| What happened | What the caller gets |
|---|---|
| The write or the read worked | the rows, or nothing at all for an empty table |
| The store could not be reached | `SqlDataError` with the code `unavailable` |
| A row does not make sense | `SqlDataError` with the code `invalid` |
| A value does not fit | `SqlDataError` with the code `too-large` |
| A value the module will not accept | `SqlDataError` with the code `refused` |

A failure is never an empty list. An empty list is what the dashboard
would draw as "nothing has happened yet", and a store that cannot answer
must not look like a store that found nothing.

A value that cannot be **read** is refused too: a date that does not parse,
a column that is not the string it should be, is an `invalid` row, not a
row that is repaired into an empty string. The message of an `unavailable`
names what the statement was about and keeps the text of the engine in the
`cause`, for the log and not for the reader.

A decision this version of the app does not know — one a later release
added — is **skipped and counted**, not refused: the log outlives the
deployments that wrote it, and one decision of a kind this version cannot
name must not cost the dashboard the whole page. `readDeliveryEvents()`
answers `{ rows, unknownTypeCount, hasMore }` and `countDeliveryEventsByType()`
answers `{ counts, unknownTypeCount }` for exactly that reason.

A page of the delivery log can come back **shorter than it asked for**,
because the rows of a decision this version cannot name are skipped. A short
page is therefore not the end of the log, and the page says so: `hasMore` is
true when the log holds rows past the page. The dashboard reads it rather
than guessing.

### The dashboard reads, it does not store

Every number on the dashboard is an aggregate over `delivery_event`
computed **at read time** — `countDeliveryEvents()` and
`countDeliveryEventsByType()`. No metric is written as a number, because a
stored metric is a metric nobody can audit. The decisions themselves are
the vocabulary in `src/core/types.ts`: `DELIVERY_EVENT_TYPES`.

### The statements, against a real engine

The unit tests check the statements by reading them. `src/data/sqlEngine.test.ts`
runs them: it applies the schema to a real MySQL and executes every
statement with real values, so a statement that does not parse is caught
before the first install. The engine is not part of the ordinary test run —
there is no database in CI — so the file is skipped unless
`PRANATA_SQL_URL` points at one:

```
docker run -d --name pranata-mysql -p 3307:3306 \
  -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=pranata mysql:8
PRANATA_SQL_URL=mysql://root@127.0.0.1:3307/pranata npm test
```

The platform's engine is TiDB, which speaks the MySQL protocol and
understands the same statements; MySQL 8 is the closest thing to it that
runs on a laptop.

**The test empties the tables it uses.** It drops the four tables of the
schema at the start and deletes their rows at the end, so that it can be run
again and always answer the same. Point it at a database that holds
something you want to keep, and the test will take it away.

---

## The Teamwork Graph contract

`apps/site/src/data/twgClient.ts` is the only place in the site app that
talks to the Teamwork Graph. This part of the file is the contract it keeps,
in the repository rather than in a plan document, so a reviewer can check a
caller against it without leaving the pull request.

The design rules and the reasons behind them are in the module header; this
part is the reference: the read, the query, the shape of the answer, the
fallback and the bound.

### The read

| Read | What it answers | The curated field it asks for |
|---|---|---|
| `readAssignedWorkItems` | the Jira work items assigned to a person | `atlassianUserAssignedJiraWorkItems(userId: ID!)` — it returns a `JiraWorkItem`, so it needs `read:graph:issue:jira`, and it starts from an `AtlassianUser`, so it needs `read:graph:user:atlassian` |

The field is a **curated** field of the graph, and it answers with a Relay
connection: `edges { node { … } }` and `pageInfo { hasNextPage endCursor }`.
There is no `jiraWorkItem` at the root of a query — that was measured on the
live schema on 2026-11-30 — so a direct object fetch is not asked for.

The query runs under the operation name `pranata_assignedWorkItems`. Every
operation this app runs under the graph carries the `pranata_` prefix.

The untrusted text never reaches the query. The account id is **validated**
first — it has the shape `<digits>:<uuid>` — and then handed to the graph as
a GraphQL **variable**: `$userId: ID!`, whose value is the account id wrapped
as an Atlassian resource identifier, `ari:cloud:identity::user/<accountId>`.
An input that does not fit is refused with a failure and no call at all.

The **node of a work item** is read as a `JiraWorkItem`, which is the type
the measured query answers with, and it carries `id key summary webUrl`. The
node is selected with an inline fragment on that type, so a node of another
type carries none of those fields, the entry cannot be read, and it is left
out of the list.

### The shape of the answer

Every read answers with a `TwgOutcome<T>`:

| Field | What it holds |
|---|---|
| `ok` | whether a value was produced |
| `value` | the value, or `null` |
| `source` | `'teamwork-graph'`, `'jira-rest'`, or `null` when there is no value |
| `failure` | the code, the status and the sentence of the failure, or `null` |
| `complete` | whether every entry of the value could be read |
| `degradations` | what did not happen, in the vocabulary of `src/core/types.ts` |

**A failure is never an empty list.** "There is none" and "it could not be
read" are two different things: an empty connection is an answer — an empty
list, `ok: true`, `complete: true` — and a failure answers `ok: false`,
`value: null` and `source: null`, with the reason in `failure`.

A node that cannot be read is **dropped**: the list is then a part of one,
`complete` is `false`, and a degradation says how many entries were left
out. So is a list that the graph says holds more than the read asked for.

### The fallback

The fallback is **automatic**. The graph does not answer when it denies the
read (401, 403), when it answers 200 with a non-empty `errors` array, when
the body cannot be parsed or carries no `data` object, or when the call
never arrives. The read then goes to Jira REST:

| Read | The fallback asks |
|---|---|
| `readAssignedWorkItems` | `GET /rest/api/3/search/jql?jql=assignee="<accountId>" ORDER BY updated DESC&fields=key,summary&maxResults=<n>` |

The graph runs as the **user**, always: `requestTeamworkGraph` exists on
`asUser()` and nowhere else. So does the Jira REST fallback: this client is
reached only from a panel resolver, and an app-level call from there would
show the panel what the person looking at it may not read. That is the
authorization bypass the Marketplace security scan reads as AMS-80761, so
there is no app runner to ask for.

When the fallback answers, the outcome carries `source: 'jira-rest'` and a
degradation that names the cause of the fallback. When it does not answer,
`source` stays `null` and the failure names what happened.

### The bound, and the rule about triggers

At most **25 entries** are read on either side of the fallback — the most a
curated field takes. A list that holds more than the bound was cut short,
and the read says so rather than passing a part of a list for the whole.

This client is **never imported by a trigger module**. The graph runs as the
person who is looking, and a trigger has no person: `requestTeamworkGraph`
does not exist there. `apps/site/src/data/twgClient.test.ts` reads the
manifest, walks the imports of every trigger handler, and fails when the
graph is reachable from one of them. The scan is not vacuous: a second test
asserts that the resolver of the panel **does** reach this client.
