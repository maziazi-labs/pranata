# The Trace module

The Trace module writes down what a pull request delivered: **who wrote it,
who approved it, which ticket it carried, which files it changed** and
**when it landed**. That row is the trail the dashboard counts from and the
row a bug is attributed to.

The module also holds the **fan-out** of the merge event: the one handler
the platform calls when a pull request lands, which drives the Trace index
*and* the overlap radar of the Watch module.

And it holds the **attribution of a bug**: the handler the platform calls
when a Jira issue is created, which finds the pull requests that touched
the files the report names, has them ranked, and writes the bug down in the
history of those files — the closed loop the risk ranking of the Check
module reads.

The design rules and the reasons behind them are in the header of each file;
this file is the contract a reviewer checks a caller against, in the
repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `onMergedFanout.ts` | The fan-out of the merge event: the ownership, the decision, the overlap radar and the cleanup — in that order, each of them standing on its own. |
| `onRejected.ts` | The handler of the declined event: the cleanup, and nothing else. |
| `onBugCreated.ts` | The handler of the bug report: the filter, the cache, the candidates, the decision and the closed loop. |
| `attribution.ts` | The attribution itself: the scope of the report, the ranking of the candidates, the grounding of the answer and the prompt. |
| `../../core/overlap.ts` | The rule of the overlap: which files of two pull requests are the same file. |
| `../../core/issueKey.ts` | The ticket a pull request is about, found in its title or its description. |
| `../../api/bitbucket.ts` | The two reads of the platform: who wrote and approved the pull request, and which files it changed. |
| `../../api/adf.ts` | The text of a field of a ticket, whether it is written as a text or as a document. |
| `../../data/ownershipRepo.ts` | The Trace index and the delivery log: the tables, the bounds, and the refusals. |
| `../../data/kvsStore.ts` | The store of the app: the scope of a write, and the cleanup of a pull request. |
| `../watch/overlap.ts` | The detection of the overlap, of the Watch module. |
| `../watch/overlapRadar.ts` | The overlap radar of the Watch module, which the fan-out calls: the state move, the comment and the advice. |

## The fan-out

The platform calls `onMergedFanout` when a pull request lands. The handler
does four things:

| Step | What it writes | Where it writes it |
|---|---|---|
| 1. The ownership | The author, the reviewer, the ticket, the files and the moment of the merge. | `pr_ownership` and `pr_ownership_file` in `@forge/sql` |
| 2. The decision | The merge itself, as a `MERGED` decision. | `delivery_event` in `@forge/sql` |
| 3. The overlap | A `WATCH_WARNED` decision against every open pull request that changed a file the landed pull request changed. | `delivery_event` in `@forge/sql` |
| 4. The cleanup | Nothing — every key of the pull request goes, and the pull request leaves the index of the open ones. | The store of the app |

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
| The decision | `delivery_event` | The detail is a small JSON object, under **1 KB**. |
| The overlap | `delivery_event` | The files that are named are the ones that fit; the count of the ones that did not is said in their place. |
| The attribution of a bug | `delivery_event` | The detail is a small JSON object, under **1 KB**. |
| The bugs a file has carried | `file_bug_history` | **100** files per statement; the count of a file is a delta of **1**. |

What is **not** written:

- **The author of the merge.** The platform does not say who merged a pull
  request, so the row carries no actor rather than a guessed one.
- **The moment of the merge, when the platform says none.** The last change
  of a merged pull request is the merge, so `updated_on` is the moment; when
  the platform says nothing about it, the clock of the app is the moment the
  merge was seen — and a retried event is then a second row in the log.
- **Anything about a declined pull request.** Nothing was delivered, so
  there is no ownership to write down and no decision to log.
- **The cause of a bug, when the model could not be reached.** No pull
  request is named as the cause and nothing is written down: a bug that is
  attributed to nobody is better than a bug that is attributed to a guess.
- **The person who reported the bug.** The attribution is the app's own
  verdict, so the decision carries no actor rather than a guessed one.

## The ticket

The ticket of a pull request is found in its title or its description, by
the rule of `../../core/issueKey.ts`: a key that stands on its own is a
ticket, and a key inside a longer word is not.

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

## The attribution of a bug

The platform calls `onBugCreated` when a Jira issue is created. The handler
is the entry of the attribution: it finds the pull requests that touched the
files the report names, has them ranked, and writes down what the bug says
about the files it is about.

| Step | What it does | Where it writes it |
|---|---|---|
| 1. The guard | The event the app itself caused is stopped, as it is of every handler. | — |
| 2. The filter | Only a **bug** or an **incident** is attributed. A story and a task are not bugs, and an issue whose kind cannot be read is not a bug either — it is said out loud. | — |
| 3. The cache | A bug that has already been attributed is not asked about again. | The delivery log, read |
| 4. The candidates | The merged pull requests that touched the files or the modules the report names — **at most ten**, the newest first. | `pr_ownership_file` joined with `pr_ownership`, read |
| 5. The ranking | The model says which of them probably caused the bug, on the cheaper class, and the answer is **grounded**: a pull request that is not a candidate is dropped. | — |
| 6. The decision | The attribution itself, as a `BUG_ATTRIBUTED` decision. | `delivery_event` in `@forge/sql` |
| 7. The closed loop | The files the report names carry the bug from now on. | `file_bug_history` in `@forge/sql` |

### The two states of the attribution

The answer is either **attributed** or **unknown**, and it says which one it
is:

- **unknown** — the model could not be reached, the report names no file,
  or no merged pull request ever touched those files. **No pull request is
  named as the cause and nothing is written down**: a bug that is
  attributed to nobody is better than a bug that is attributed to a guess.
- **attributed** — a pull request is named. It is either the verdict of the
  model (`source: 'model'`) or the **deterministic fallback**
  (`source: 'fallback'`): the candidates ranked by the moment they landed,
  which is what the answer is when the model answered but named none of the
  candidates. The source travels with the answer, so a fallback is never
  read as the verdict of the model.

### The cache of the attribution

The cache is the **delivery log**: it is the one thing this handler writes
that says a bug has been attributed, and its rows are read newest first.
The store of the app does not hand out a write scope for a Jira event — the
scope is only issued for a pull request event — so the cache of the app
cannot be used here.

The log is read in three pages of a hundred decisions, and a bug that was
attributed longer ago than that is asked about again.

### The closed loop

The risk ranking of the **Check** module reads `file_bug_history`, so a
file that has been blamed before is ranked above a file that has not. The
count is a **delta**: a file that has carried three bugs and is blamed again
is written with `1`.

The decision is written **before** the closed loop, on purpose: the decision
is what says that the bug has been attributed, and a bug that is attributed
twice carries a count of two for one bug. A failure of the closed loop
therefore costs a missing risk weight, and it is said out loud; the other
order would cost a count that is wrong.

## The trigger

| Event | Handler | What it does |
|---|---|---|
| `avi:bitbucket:fulfilled:pullrequest` | `onMergedFanout` | The fan-out: the ownership, the decision, the overlap and the cleanup. |
| `avi:bitbucket:rejected:pullrequest` | `onRejected` | The cleanup, and nothing else. |
| `avi:jira:created:issue` | `onBugCreated` | The attribution: the filter, the cache, the candidates, the ranking, the decision and the closed loop. |

## What the tests hold

| What the test says | What it would catch |
|---|---|
| The event the app itself caused is stopped | A handler that answers its own event. |
| The ownership, the decision and the warning are written | A step that was skipped. |
| The store is cleaned even when the database refused the ownership, and even when the radar fell over | A cleanup that depends on something else succeeding. |
| The store is cleaned when the repository could not be addressed | A pull request that lands and leaves its keys behind. |
| The ownership row stays under a kilobyte when the title is enormous | A title that is written whole into a row that is bound. |
| Nothing is read when the event carries no repository, no number, or is not about a pull request | A handler that reads the outside world for an event it was not written for. |
| A declined pull request writes nothing down | An ownership that is written for a pull request that delivered nothing. |
| An issue that is not a bug, or whose kind cannot be read, is not attributed | A story that is blamed on a pull request. |
| The model is not asked about a bug that has already been attributed | A bug that is counted twice. |
| The model is not asked when the cache could not be read | A bug that is asked about without knowing what the app remembers. |
| A pull request the model invented is dropped, and the fallback takes over | A verdict about a pull request that never touched the file. |
| The model that cannot be reached names no pull request at all | A guess that is dressed as the verdict of the model. |
| The decision is written before the closed loop, and the loop is left alone when the decision fails | A count of two for one bug. |
| The prompt of the ranking fits the budget of one call | A call that the platform refuses to make. |
