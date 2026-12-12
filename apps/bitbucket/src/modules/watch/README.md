# The Watch module

The Watch module keeps looking when nobody else is. Two things go quiet
without anybody noticing, and the module is the one that says so:

- **`main` moves under a pull request that is still open.** The pull request
  changes the same files the landed pull request changed, so it may have to be
  rebased — and the author is the one who has to know it.
- **A pull request goes quiet.** It is still open, nothing has happened to it
  for hours, and it is not known whether the work is still going to happen or
  whether the pull request was left behind.

The module is called from inside the app, never by the platform on its own
for the radar: one event drives two modules, and the fan-out happens inside
one handler. The **watchdog** is the one exception — the platform calls it on
a schedule, because nobody is there to notice that time passed.

The design rules and the reasons behind them are in the header of each file;
this file is the contract a reviewer checks a caller against, in the
repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `overlap.ts` | The detection of a collision: the open pull requests that change a file the landed pull request changed, and the state of the comparison. |
| `overlapRadar.ts` | What the module does with a collision: the state move, the comment, and the advice of the model. |
| `sweepStale.ts` | The hourly sweep: which open pull requests have gone quiet, and the reminder that is given once. |
| `../../core/overlap.ts` | The rule of the overlap: which files of two pull requests are the same file. |
| `../../data/kvsStore.ts` | The store of the app: the scope of the sweep, the reminder of a stale pull request, the claim on the overlap comment, the list of the keys of the index, the state of that list, and the move to "behind `main`". |
| `../../api/bitbucket.ts` | The write that tells an author: a comment on a pull request. |
| `../../llm/client.ts` | The one door to the model. The radar asks it once per merge event. |
| `../trace/onMergedFanout.ts` | The call site of the radar: the fan-out of the merge event. |

## The overlap radar

When a pull request lands, the radar looks at the **index of the open pull
requests** — never at a scan of the keys — and compares the files of the
landed pull request with the file list every open pull request cached. Two
pull requests overlap when they change **the same file**, and the comparison
is a `Set` intersection in the deterministic core, so the answer does not
change when the model is out of reach.

For every collision the radar does three things, and each of them stands on
its own:

| Step | What it does | When it cannot |
|---|---|---|
| The state | Moves the state of the open pull request to `OUTDATED_WITH_MAIN`, so the panel and the merge gate say "behind `main`". | The state is reported as unreadable, and the pull request keeps the state it had. |
| The comment | Tells the author, on the pull request, which files the two share. | The comment is reported as not posted. |
| The advice | Asks the cheap model for one sentence about the overlap. | The model is reported as unknown, and the comment goes out without a sentence. |

### The model is asked once

One call covers **every** collision of the merge event: a call costs a
credit, and a pull request that lands over ten open pull requests must not
cost ten calls.

### The answer is data

Every file the model names must be a file the two pull requests really share,
and every pull request it names must be one that really collided. An answer
that names anything else is refused **whole** — a half-grounded answer is
worse than no answer, because half of it is still read. When the model cannot
be reached, the answer is `unknown` and the comment carries no advice; no
sentence is ever invented (R9).

The prompt is built in the radar itself, the way the Decide module builds
the reading guide and the Trace module builds the bug ranking: every module
owns the prompt of its own row, and the adapter takes the parser as an
argument, so no prompt has to change `src/llm/` to add one.

### The comment is claimed before it is written

Reading the comment and writing it are two steps, and two runs for the same
pull request can walk between them: the platform may deliver the same merge
event twice. The radar therefore takes a **claim** on the comment before it
writes it, in the store, under the key of its own pull request:

- the run that takes the claim writes the comment and gives the claim back;
- the run that does not take it writes nothing and **says so** — the comment
  is the other run's, and the run says *which* other run: the one that holds
  the claim, or the one that is taking a cold claim over;
- a claim whose run fell over goes cold, and a later run takes it over, so a
  crash cannot leave a pull request without a comment for ever.

The claim is taken with the platform's "fail if the key is there" policy, so
two runs that read at the same instant cannot both take it, and the takeover
of a cold claim is arbitrated under a key of its own, so two runs that read
the same cold claim do not both take it over. The **value** of the arbitration
carries the moment the arbitration was made, so a run that fell over half way
through the takeover cannot lock the pull request out for ever: the platform is
asked to expire the key as a backstop only — the platform deletes an expired
key asynchronously, which may take hours — and an arbitration that is older
than the hold is taken over again under a key of its own.

The claim is held against the **clock of the machine the run is made on**,
never against the moment of the merge event the run is about: an event that
is redelivered hours later must find the claim of the run that died with it
as cold as it is.

The claim has four answers, and each of them says something different:

| The answer | What the run does |
|---|---|
| `taken` | The run holds the claim: it writes the comment, and gives the claim back. |
| `held` — the holder | Another run holds a warm claim: this run writes nothing and leaves the comment to it. |
| `held` — the takeover | Another run is taking a cold claim over: this run writes nothing and leaves the comment to it. |
| `unavailable` | The store could not be reached or it refused the write: this run cannot tell whether another run is writing, so it writes the comment and says that another run may write to the pull request as well. |

## The stale-PR watchdog

The platform calls the sweep **every hour**. The sweep reads the index of the
open pull requests and works out which of them have gone quiet:

| The quiet time | The tier | What the sweep does |
|---|---|---|
| Under six hours | — | The pull request is still active: nothing is said about it. |
| Six hours | `stale` | The pull request is reminded about — **once**. |
| A day | `long-stale` | The pull request is reported. A pull request that was already reminded about is not commented on again; one that was never reminded about is, because that is its only chance. |

**The reminder is at most once in the whole life of a pull request.** The
claim is taken in the store *before* the comment is posted, so a sweep that
falls over half way cannot leave a pull request to be reminded about twice.
The reminder lives under the key of its pull request, so it dies with the
pull request: a pull request that was merged or closed leaves nothing behind.

The sweep never scans arbitrary keys of the store. It reads the **index of
the open pull requests** and nothing else, and when that index could not be
read whole, the sweep says so and still looks at the entries it did read.

The index is one key per open pull request, and the list of those keys is
what makes it readable where the platform cannot list the keys of a prefix:
the query API is not available on every install, and an index that cannot be
listed is an index nobody can read. The list is kept in the store, next to
the index (`watch:open-pr-manifest`), and the event that writes an entry
writes the list too.

### The state of the list

Both of the things that read the list — the radar and the sweep — answer
with a **state**: `compared` when every open pull request was looked at, and
`not-compared` when the list could not be looked at whole. The state is
named, and not left to a flag, because an empty answer has to be told apart
from an answer that could not be made: a radar that could not compare is not
a radar that found nothing.

The sweep writes what it knows about the list into the store
(`watch:open-pr-state`), and the **panel** shows it when the list could not
be read whole. That is where a person reads it: the sweep runs on a
schedule, and a line in a log nobody reads is not a report.

### The scope of the sweep

The store hands the sweep a scope of its own, the narrowest one it has: it
may write **two** keys — the reminder of a stale pull request, and what it
knows about the list of the open pull requests — and nothing else. It may
not write the state of a pull request, its file list, or a cache, and the
scope is kept in a registry of its own so that it can never be handed to a
write an event or a person may make.

## The sentences

The sentences the module says are the sentences the product says, and they
are written down here so that a reviewer can check the code against them.

| When | What the pull request reads |
|---|---|
| `main` moved under the pull request | "**`main` moved under this pull request.**", "Pull request #N changed the same files: ….", "This pull request is behind `main` — rebase before you continue. Not blocking.", and the sentence of the model when there is one. |
| The pull request has been quiet for hours | "**This pull request has been quiet for 6 hours.**", "Is this still a work in progress, or is it ready to close? — Pranata" |

Neither of them blames the author: an overlap is a fact about two pull
requests, not a fault, and a pull request that is left open is not a person
who did something wrong.

## What the tests hold

`src/modules/watch/sweepStale.test.ts`:

| The test | What it holds |
|---|---|
| leaves out a pull request that is still active | A pull request that is not quiet is not a candidate. |
| reminds a pull request that has been quiet for six hours | The tier, and the comment that goes with it. |
| does not remind the same pull request twice | The guard in the store, not a flag in the module. |
| reports a pull request that has been quiet for a day without commenting on it | The long tier is reported only. |
| reminds a pull request that has been quiet for a day when it was never reminded about | The one chance a pull request that was never reminded about gets. |
| does not give a reminder whose guard cannot be read | A guard that could not be read is a reminder that is not given. |
| does not give a reminder whose guard cannot be reached | The same, when the store is out of reach. |
| sweeps what it read when the list of the open pull requests is a part | A partial index is swept, and the gap is reported. |
| writes what it knows about the list of the open pull requests | The state of the list is in the store, so that the panel can show it. |
| leaves out an entry whose moment cannot be read | A moment that cannot be read is not a quiet pull request. |
| survives a comment that could not be posted | The claim stands, and the gap is reported. |
| survives a reminder that could not be written | The sweep does not crash. |
| writes no key other than the reminder and the state of the list | The scope of the sweep is narrow. |
| says how long the pull request has been quiet | The comment holds the measured quiet time. |

`src/modules/watch/overlapRadar.test.ts`:

| The test | What it holds |
|---|---|
| does nothing at all when nothing collided | No model call, no comment, no write. |
| moves the state of the colliding pull request to behind main | The transition of the state. |
| names the shared files and says that the overlap is not blocking | The text of the comment. |
| asks the model once for every collision and puts its sentence in the comments | One call per merge event. |
| says that the model could not answer when the model could not be reached | `unknown`, and no sentence of advice. |
| refuses an answer that names a file the two pull requests do not share | The grounding of the answer. |
| says that the state of a pull request could not be moved | The gap is reported. |
| says that a comment could not be posted, without falling over | The gap is reported, and the run goes on. |
| moves the state and posts the comment of one collision | The two steps of one collision go out together. |
| posts one comment when two runs for the same pull request overlap | One comment, and the count of the posts it saw. |
| says that the comment was left to the run that holds the claim | A run that cannot take the claim says so. |
