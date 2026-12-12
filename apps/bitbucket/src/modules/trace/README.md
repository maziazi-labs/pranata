# The Trace module

The Trace module writes down what a pull request delivered: **who wrote it,
who approved it, which ticket it carried, which files it changed** and
**when it landed**. That row is the trail the dashboard counts from and the
row a bug is attributed to.

It also leaves the same trail **in a comment on the pull request**, as a
block of text a person carries into the ticket of the bug. The other app of
Pranata reads Jira and may not read Bitbucket, and this app may not read
Jira: the copy of the trail reaches the attribution only where a person
pastes it. That is the second bridge of the product — the brief carries
Jira → the pull request, and the trail carries the pull request → Jira.

The module also holds the **fan-out** of the merge event: the one handler
the platform calls when a pull request lands, which drives the Trace index
*and* the overlap radar of the Watch module.

The design rules and the reasons behind them are in the header of each file;
this file is the contract a reviewer checks a caller against, in the
repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `onMergedFanout.ts` | The fan-out of the merge event: the ownership, the trail in a comment, the decision, the overlap radar and the cleanup — in that order, each of them standing on its own. |
| `onRejected.ts` | The handler of the declined event: the cleanup, and nothing else. |
| `forget.ts` | The forgetting of the trail: what a request from the site names, and what the app says it removed. |
| `../../core/overlap.ts` | The rule of the overlap: which files of two pull requests are the same file. |
| `../../core/issueKey.ts` | The ticket a pull request is about, found in its title or its description. |
| `../../../src/core/traceEnvelope.ts` | The trail of a merged pull request: how it is written and how it is read back. |
| `../../api/bitbucket.ts` | The reads of the platform: who wrote and approved the pull request, which files it changed, the comments it holds, and whether the person asking administers the workspace. |
| `../../data/ownershipRepo.ts` | The Trace index and the delivery log: the tables, the bounds, and the refusals. |
| `../../data/kvsStore.ts` | The store of the app: the scope of a write, the cleanup of a pull request, and the line of the audit of a forgetting. |
| `../watch/overlap.ts` | The detection of the overlap, of the Watch module. |
| `../watch/overlapRadar.ts` | The overlap radar of the Watch module, which the fan-out calls: the state move, the comment and the advice. |

## The fan-out

The platform calls `onMergedFanout` when a pull request lands. The handler
does five things:

| Step | What it writes | Where it writes it |
|---|---|---|
| 1. The ownership | The author, the reviewer, the ticket, the files and the moment of the merge. | `pr_ownership` and `pr_ownership_file` in `@forge/sql` |
| 2. The trail | The same ownership as a block of text, for a person to carry into the ticket of the bug. | One comment on the pull request |
| 3. The decision | The merge itself, as a `MERGED` decision. | `delivery_event` in `@forge/sql` |
| 4. The overlap | A `WATCH_WARNED` decision against every open pull request that changed a file the landed pull request changed. | `delivery_event` in `@forge/sql` |
| 5. The cleanup | Nothing — every key of the pull request goes, and the pull request leaves the index of the open ones. | The store of the app |

**One event drives two modules, and the fan-out happens inside one handler.**
The platform is never subscribed to the same event twice: the Watch module is
called by the Trace module, not by the platform.

### The steps stand on their own

A failure of the database does not keep the overlap radar from running, and a
failure of the radar does not keep the cleanup from happening. The steps are
ordered so that the two things that must always happen — the overlap check
and the cleanup — happen even when the things that may fail, fail.

What could not be done is said out loud in the log. Nothing is reported as
done that was not done.

## The guard

The **self-generated guard** is the first statement of every handler, and it
is not optional: a pull request the app itself writes to raises the very
event the app listens to, and a handler that does not stop it answers its
own event for ever.

## What is written, and what is not

| What | Where | Bound |
|---|---|---|
| The ownership of a merged pull request | `pr_ownership` | The row is under **1 KB** — the writer shortens the summary of the pull request until it fits, and the data layer refuses a row that does not. |
| The files it changed | `pr_ownership_file` | **500** files; the files that do not fit are left out and the count of them is said out loud. |
| The trail of the work | One comment on the pull request | One comment per pull request; the comment of this module is found by the tag of the envelope, and **the last comment that carries the tag is the one that is updated**. |
| The decision | `delivery_event` | The detail is a small JSON object, under **1 KB**. |
| The overlap | `delivery_event` | The files that are named are the ones that fit; the count of the ones that did not is said in their place. |
| The attribution of a bug | `delivery_event` | The detail is a small JSON object, under **1 KB**. **This app writes none of them**: the attribution is the work of the other app, in its own database. |
| The bugs a file has carried | `file_bug_history` | **100** files per statement; the count of a file is a delta of **1**. **This app writes none of them**: the table is written by the other app, in its own database. |

What is **not** written:

- **The author of the merge.** The platform does not say who merged a pull
  request, so the row carries no actor rather than a guessed one.
- **The moment of the merge, when the platform says none.** The last change
  of a merged pull request is the merge, so `updated_on` is the moment; when
  the platform says nothing about it, the clock of the app is the moment the
  merge was seen — and a retried event is then a second row in the log.
- **Anything about a declined pull request.** Nothing was delivered, so
  there is no ownership to write down and no decision to log.
- **The cause of a bug.** This app names no cause: the pull requests it
  finds are **candidates**, and the attribution that names a cause is the
  work of the other app, in its own database. A bug that is attributed to
  nobody is better than a bug that is attributed to a guess.
- **The person who reported the bug.** The attribution is the app's own
  verdict, so the decision carries no actor rather than a guessed one.

## The ticket

The ticket of a pull request is found in its title or its description, by
the rule of `../../core/issueKey.ts`: a key that stands on its own is a
ticket, and a key inside a longer word is not.

## The trail of the work, and the person who carries it

The fan-out leaves the trail of a merged pull request in **one comment on
the pull request**: the author, the reviewer, the ticket, the files and the
moment of the merge, in a block of text marked with the tag of the envelope
(`pranata:trail:v1`).

**The comment is a carrier, not a copy.** The site app may not read
Bitbucket, and this app may not read Jira, so the trail reaches the
attribution of a bug only where a person copies it into the ticket. The
comment says so, in the comment itself.

**One pull request holds one comment of this module.** The comment that was
written before is found by what it says — it carries the tag of the envelope
— and **the last comment that carries the tag is the one that is updated in
its place**, so a merge event that is delivered twice does not leave two
comments behind. When the comments cannot be read, the comment is written
anyway and the app says that it might be written twice: a comment that may
be a duplicate is better than no trail at all.

**The envelope travels in a fenced block.** The identity of the envelope is
two HTML comments, and a rendered comment hides HTML comments: without the
fence, the person who copies the trail out of the rendered comment copies a
block with no identity in it. Inside the fence the envelope is shown whole,
HTML comments included.

The block is written by `../../../../src/core/traceEnvelope.ts`, which is
pure: the same contract on both sides of the split, tested without a
tunnel and without a quota.

## The history of the files, and what this app can rank with it

**The risk ranking of this app reads an empty table.** The history of the
files that carried a bug is written by the **other** app — the site — in
its own database: `file_bug_history` in this app's database has no row, and
the ranking of the Check module therefore weighs no file by a bug that was
blamed in the other app. The two databases are not shared, and the reader
of the history is in the app that writes it — the site app writes the
blame and reads it back out of its own database.

**The trail of a merge is a different thing, and it is here.** The
ownership of a merged pull request is written by this app, in this app's
own database, and it is read by this app's own tools — the probable-cause
search among them. That loop is closed inside this app, and it needs no
carrier.

So this app has two truths, and it keeps both: the trail of a merge is
here, and the history of the bugs is in the other app's database.

## The cleanup

The cleanup of a pull request is the store's own: `cleanupPullRequest` looks
at every key under `pr:{repoUuid}:{prId}:`, deletes them, and drops the pull
request from the index of the open ones — so that the stale-PR watchdog stops
watching a pull request that will never land.

A key that survived the cleanup is named in the log rather than left quietly
behind.

## The overlap radar

The radar of the Watch module answers one question: **which open pull
requests changed a file the landed pull request changed?** It reads the file
list the check cached for every open pull request of the same repository and
compares it with the files that landed.

The rule of the comparison is pure and lives in `../../core/overlap.ts`: a
path is the same path whatever `./` it is written with, and the result is
ordered the way paths are ordered everywhere else in the app.

The radar says what it could not look at: a pull request that was never
checked has no cached file list, and "no list" is not "no overlap".

The warning itself — what a person is told, and the badge on the pull
request — belongs to the Watch module's own work: the fan-out calls
`runOverlapRadar()`, and the radar of the Watch module moves the state,
posts the comment and asks the model for one sentence.

## The forgetting of the trail

The trail is kept on purpose — it is the record of what a pull request
delivered. But a customer who needs one pull request, one repository or a
whole installation to be forgotten needs a way to ask for it that does not
involve uninstalling the app and losing the working surface with it.

`forget.ts` is that way, and it is **the decision of what is to be
deleted** — the data layer below it is the hand that does it.

| Scope | What is removed |
|---|---|
| one pull request | its ownership row, its files and its decisions |
| one repository | every row whose key begins with the uuid of that repository and a colon |
| the whole installation | every row of every table of this app's database |

Three rules shape it:

- **A delete is a request from the site, and it is reported.** The request
  carries the account that asked for it, and a request without one is
  refused: the app never deletes its own record on its own. The answer
  carries the number of rows that were removed, and what could not be
  removed — the engine has no transaction that spans the tables, so a
  delete that fails halfway leaves the rows that went gone, and the answer
  says so instead of reporting a delete that was not one.
- **The app deletes its own record in its database and nothing else.** A
  forgotten pull request is still a pull request, its comments are still
  there and the ticket is still the ticket. The answer says so out loud.
- **The two apps do not share a database.** What this app forgets is what
  this app holds; the rows of the other app are its own.

The **counter of the files that have carried a bug** is not part of the
trail of a pull request, nor of the trail of a repository: its rows are
keyed by the path of a file and their count is a total over every pull
request that ever touched that file, so a row cannot be split between the
pull requests that filled it. The whole installation is the other way
round — it is every file there is, so the rows this app holds go with it.
The counter a customer has, either way, is written by the other app — the
site — in its own database, so it is not removed here, whatever the scope
is. The answer names that, so a site is not left to guess.

The **cached verdicts, the reading guides and the cut-off markers** are
not removed either: the verdict and the marker are keyed by the hash of a
diff and the digest of its context, and the guide by the hash of a diff
alone — none of them by a pull request, so a request cannot name them.
The verdict and the guide are trusted for seven days, and the cut-off
marker for an hour.

**The caller is the authorization.** The module checks that a request says
who asked for it, and carries that account into the answer so that the
surface can be audited — but it cannot check the account itself: it does
not know who may ask, and the installation scope removes every row of the
database. That check belongs to the surface that calls this module, and it
has to happen there.

The surface makes that check as a **read of the caller's own permissions**,
made `asUser()`: a pull request needs the caller's own read of the pull
request, and a repository and an installation need the administration of the
workspace. The app's own read would answer "yes" to everybody and guard
nothing, so it is never used for this. A read that cannot be made refuses
the scope rather than allowing it, and the refusal names the permission
that was missing.

The surface that carries the request is not part of this module: it is the
decision of the platform where a person may press something, and the
manifest of the app is where that is written down.

**The two clicks are enforced by the server, not by the page.** The first
click — the proposal — writes the record of the proposal into the key-value
store, under the prefix `forget:proposal:` and under the id of the proposal,
which is the key of the record; the record is kept for a day and the
platform expires it on its own schedule. The second click reads that record
back and refuses a request the server knows no record for, so a caller
cannot confirm a forgetting the app never was asked to propose, and it
**spends** the record before it removes anything, so one proposal is one
forgetting. The record is written through a scope of its own, which the
scope of the confirmation cannot open.

## The trigger

| Event | Handler | What it does |
|---|---|---|
| `avi:bitbucket:fulfilled:pullrequest` | `onMergedFanout` | The fan-out: the ownership, the trail in a comment, the decision, the overlap and the cleanup. |
| `avi:bitbucket:rejected:pullrequest` | `onRejected` | The cleanup, and nothing else. |

## What the tests hold

| The event the app itself caused is stopped | A handler that answers its own event. |
| The ownership, the decision and the warning are written | A step that was skipped. |
| The trail of the work is left in one comment of the pull request, and the last comment that carries the tag of the envelope is the one that is updated in its place | A trail nobody can carry, or two comments of the same pull request |
| The envelope travels in a fenced block, and the trail is read back out of the comment that carries it | A trail a rendered comment hides, and a copy of it that names no pull request |
| The store is cleaned even when the database refused the ownership, and even when the radar fell over | A cleanup that depends on something else succeeding. |
| The store is cleaned when the repository could not be addressed | A pull request that lands and leaves its keys behind. |
| The ownership row stays under a kilobyte when the title is enormous | A title that is written whole into a row that is bound. |
| Nothing is read when the event carries no repository, no number, or is not about a pull request | A handler that reads the outside world for an event it was not written for. |
| A declined pull request writes nothing down | An ownership that is written for a pull request that delivered nothing. |
| A request that does not say who asked for it is refused, and nothing is deleted | The app deleting its own record on its own. |
| A request that is not a request, that names no scope, or that names a scope the app does not know, is refused | The app reading a request it does not understand. |
| An ordinary reader is refused the repository and the installation scopes, at both clicks, and the refusal names the permission that was missing | A wipe that removes every row of the database on the say-so of a reader |
| A permission read that could not be made refuses the scope, and removes nothing | A right that could not be read, read as a right that is held |
| A forgetting of more than one pull request writes the line of the audit before it removes anything | A forgetting that happened and was not written down anywhere |
| A confirmation the server holds no record of a proposal for is refused, and nothing is removed | A forgetting that the first click never asked for |
| The record of the proposal is spent by the confirmation, so the same proposal cannot be confirmed twice | One proposal removing twice |
| A store that would not keep the line of the audit for its year refuses the forgetting, and nothing is removed | A line that outlives the life the app promises |
| The answer names the pull request, the comments and the diff as things that are **not** removed | A site that thinks the pull request itself is gone. |
| A delete that fails is named in the answer, and the rows that went are still counted | A delete that is reported as done and was not. |
| The answer says that the counter of the files is not part of the trail of a pull request | A site that thinks the counts of the other pull requests went with it. |
| The answer says that the rows this app holds went with the installation, and names the cached verdicts and the guides as things that are not removed | A site that thinks the caches went with the pull request, or that the counter of the files stayed behind in this app's own database. |
