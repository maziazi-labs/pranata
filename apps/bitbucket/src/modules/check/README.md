# The Check module

The Check module is the developer's own check, before a human is asked to
look. It reads the pull request, the ticket behind it and the decisions
written down about it, and it decides one thing: whether the pull request is
**holding** or **cleared**.

The design rules and the reasons behind them are in the header of each file;
this file is the contract a reviewer checks a caller against, in the
repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `onPullRequest.ts` | The trigger handler the platform calls. The guard, the event, the scope. |
| `pipeline.ts` | The orchestration: what is read, in which order, and what is written. |
| `mergeCheck.ts` | The merge gate: the payload, the read of the state, the answer. |
| `panel.ts` | The panel and the card: the read of the state, the run on a press, the view, and every answer the panel shows when there is no state to show — the module owns the badge and the headline of those, and no caller holds a second copy of them. |
| `resolver.ts` | The two definitions the platform calls: `getCheckStatus` and `runCheckNow`. It decides nothing of its own: the answers it returns are the ones of `panel.ts`. |
| `audit.ts` | The answer of the model as a contribution to the verdict. |
| `trace.ts` | The line one run of the pipeline leaves: the pull request, the verdict, the checks that degraded and why, and whether the audit answered from the cache. |
| `reasons.ts` | The sentences the module says, and nothing else. |
| `../../core/issueKey.ts` | The ticket a pull request is about, found in its title, its branch or its description. |
| `../../core/decisionKeywords.ts` | The words a section of the decision page is matched against. |
| `../../core/filterCleanDiff.ts` | The diff the model reads, the files it holds and what it dropped. |
| `../../core/mergeGate.ts` | The rules of the gate: what holds a merge, and what only clears it. |
| `../../core/checkPanel.ts` | The rules of what the panel says: the outcome of a state, and the shape of the view. The badge and the headline of a state are chosen in `panel.ts`, and the sentences live in `reasons.ts`. |
| `../../core/guards.ts` | The guards of the domain contracts. The page and the store read the vocabularies of the core through them — the outcome of a check, the status of a pull request, a degradation, a sentence a person reads — instead of spelling the rule out again. |
| `../../core/panelContext.ts` | Where the pull request of a panel comes from: the context of the platform, and the name of the action a press carries. |
| `../../data/kvsStore.ts` | The store the module writes through: the scopes, the state, the caches, and the claim of the model. |
| `../../frontend/panel.tsx` | The page of the panel: it reads, it shows, and it holds the two buttons — "Run check" and "Copy fix instructions". |
| `../../frontend/card.tsx` | The page of the sidebar card: the badge and the headline, and nothing else. |
| `../../frontend/page.ts` | What a page shows, away from the browser: the stage and the sentence of it, the load that asks the server and holds a bridge that throws, the two slots a read and a press are written into, the answer a page shows when a press and a read both brought one, and the colour of the badge that the panel and the card share. |
| `../../frontend/answer.ts` | The two shapes the answer of the server arrives in. Every field of it is checked with a guard of the core — the commit included, which is read with the core's own rule of a sentence. |
| `../../frontend/ask.ts` | What the page asks the server, and with what. |
| `../../frontend/target.ts` | What the page sends to the server: the pull request it read from its own context. |
| `../../frontend/clipboard.ts` | The clipboard of the browser, the text of the things to fix, and the sentence a copy says. |
| `../../frontend/card.ts` | What the card shows: the badge and the headline, and nothing else. |

## The order of the pipeline

```
upsertOpenPr()             the pull request is open, whatever the check finds
resolveRepository()        the spelling of the repository, resolved once
readPullRequest()          the title names the ticket, the head commit is the commit
        │
        ▼
Promise.all(…)             one batch: diffstat, diff, commits, tree, issue, comments, links
        │
        ├─► the deterministic pass   test evidence, mixed intent
        │
        ▼
Promise.all(…)             one batch: the decision page, the history of the bugs
        │
        ▼
the claim                  the burst of pushes must not spend a credit on every push
auditDiff()                the cache first, then the model — with a claim in hand
readCachedAudit()          the cache alone, when the run holds no claim
        │
        ▼
the gate                   NEEDS_FIX, READY_FOR_LEAD, CHECKED_WITH_GAPS, or nothing at all
```

**One batch.** Every read that does not depend on another is read in a single
`Promise.all`: the changes, the commits, the tree, the ticket, its comments
and its links. Two reads cannot be in it, and both are outside for the same
reason — they depend on something the batch has not answered yet:

- The **repository** is resolved first, because every other read is addressed
  to it, and a site that knows the repository under its UUID alone answers
  every directory of the tree with a 404 under the other spellings.
- The **pull request** is read before the batch, because its title is what
  names the ticket, and the ticket is what the ticket reads are addressed to.
- The **Confluence page** is read after the batch, because the page is named
  by the remote links of the ticket. A ticket that names no page is not a
  failure: there are no written decisions to check against, and the criteria
  of the ticket are still checked. A page that is **not known** — the site of
  the ticket could not be named — is a different thing: this app may not say
  that the ticket links to no page, and the check says that the decision page
  could not be read. The **history of the bugs** is read in the same batch as
  the page: it depends on the changed files, which the first batch has
  answered, and not on the page.

## The files the model is asked about

The changed files the model is asked about are the files of the **filtered**
diff, and not the diffstat of the platform. The filter drops the lockfiles,
the generated code, the vendored directories and the binary assets; a file
that is not in the diff is not a changed file the model may be told about, and
a finding that names one is not grounded in this diff. The diffstat the model
is given is the diffstat of the platform **without** those files, so that the
list of the changed files is the same list everywhere in the message.

The path of a file is read **once**, by the filter, and the file the packer
writes into the prompt is the file the prompt names: a path git had to quote,
a path that holds a space and the path of a rename are all written the way
the filter resolved them.

The deterministic checks and the file list the Watch module reads still use the
whole diffstat of the platform: the filter is a rule about what the model is
asked about, not about what the pull request changed.

The join between the diffstat of the platform and the paths the filter
dropped is **by spelling**. A file the platform spells differently from the
path the filter resolved is therefore not recognised as dropped: it stays in
the diffstat of the platform that the model is given, and the packer may
name it in the diffstat of the message. It is **not** among the files a
finding may be about — the grounding set is the set of the filtered diff —
and the diff the model reads does not hold it, so it cannot produce a
finding. The spelling is not guessed at: two files of one repository may
carry the same name, and the wrong one taken out of the diffstat would be
worse than a name that is left in it.

## The context the model is asked about

The model is asked about the ticket, the comments of the ticket, the decisions
that were written down and the diff. That context has to be **known**:

| The read says | What the check does |
|---|---|
| The comments of the ticket could not be read, or came back in part | `unknown` — the model is not asked |
| The links of the ticket could not be read, or came back in part | `unknown` — the model is not asked |
| The acceptance criteria could not be read (a field the site refused) | `unknown` — the model is not asked |
| The decision page could not be read | `unknown` — the model is not asked |
| The diff could not be read, or could not be parsed | `unknown` — the model is not asked |
| The diff was read and holds nothing | `unknown` — there is no changed file to ask about |
| The history of the bugs could not be read | `skipped` — the answer stands; the files were ranked without the history |

A context that is only half read is a context the model may not be asked
about: the answer would be cached under the digest of a context that is not
whole, and the next run would read that answer back as if it were. A ticket
whose comments could not be read is **not** a ticket without comments.

The **history of the bugs** is a ranking input and not a check: a history that
could not be read leaves the ranking without it, and the answer of the model
stands. It is said out loud all the same, because a run that ranked the files
by half of what it could read is a run that did not do all it could. It is
said out loud **outside** the slot of the audit when the audit already
carries one — what the model could not tell takes that slot — so that the
run's own list of degradations carries it instead of dropping it.

The **comments** are cut at the moment the pull request was created, so that
the thread before the work started does not answer for it.

The **decisions** are read out of the page by its headings: a section is read
when its heading holds one of the words of the page's own title, of the
ticket's summary, or the key of the ticket. A section that speaks about
anything is not a section about this work. The words are picked by
`src/core/decisionKeywords.ts`: the rules about what a heading means are rules
of the core, and every caller of them has to follow the same ones.

The prompt has to **fit** the budget of the call. The room for the diff is
measured before the diff is packed, and what the packer adds on top of the
diff — the note about what it left out — is part of the message and was not
in that room. So the message is measured as it is sent, and the diff is packed
again into what is left. A message that still does not fit after the packing
is **not sent**: the check says that the context did not fit the budget, and
it spends nothing.

## The gate

The gate reads the verdict, and it is the only thing that writes a status.

| The verdict says | The pipeline writes |
|---|---|
| A deterministic check failed with a blocking finding | `NEEDS_FIX` |
| Every deterministic check answered, and nothing held it back | `READY_FOR_LEAD` |
| The **deterministic** checks answered and passed, and only an **advisory** one could not tell | `CHECKED_WITH_GAPS` |
| Anything else — a check that could not tell | **nothing** |

The third row is the one a hold would otherwise outlive. `CHECKED_WITH_GAPS`
means *not held, not passed*: the deterministic checks passed and an advisory
one could not answer — the model was out of reach, or there was nothing to
ask it about. The run says what it could and could not decide, and the gate
reads that state as `unknown`: it holds nothing, and it is not a clearance
either. A run whose **deterministic** checks could not answer writes nothing
at all, because a check that could not tell may never lift a hold (R9).

Three rules decide which row a pull request falls into, and none of them is
new here — they are the rules of the core (`src/core/checkVerdict.ts`):

- **A check that could not answer is never a pass, and never blocks.** A
  model that is busy, a ticket that could not be read and a tree that could
  not be listed are all `unknown` with the reason a person reads. They hold
  nothing, and they do not clear anything either: the status is not written,
  and the state the pull request had is still the state it has.
- **Only a deterministic failure holds a pull request.** The findings of the
  audit — a criterion nothing addresses, a decision the diff contradicts — are
  advisory. They are shown, and they never stop a merge.
- **The status is written on a transition only.** The store skips a write
  that would say what it already says, so a check that found nothing new
  costs nothing. The result of the check says whether the store wrote.

## The merge gate

The gate is the enforcement surface: the one place where the app may stop a
merge. It is therefore the smallest piece of code in the product, and it is
**separate** from the pipeline above: the pipeline writes the state, and the
gate reads it.

```
the merge check payload        the repository, the pull request, the trigger
        │
        ▼
readPrState()                  one key of the store: pr:{repo}:{pr}:state
        │
        ▼
decideMergeGate()              the rules of the core: NEEDS_FIX blocks, and only that
        │
        ▼
{ success, message }           the platform reads it and shows the sentence
```

**It reads the store and nothing else.** No model, no API, no database: a
merge check runs on the merge path, where the answer has to come back in a
moment and has to be the same every time. The gate does not re-run the
check, so it cannot decide anything the pipeline has not already decided.

**Only a deterministic failure blocks.** The pipeline writes `NEEDS_FIX` when
a deterministic check failed with a blocking finding, and the gate blocks on
that status and on nothing else. An advisory finding — one the audit or the
mixed-intent heuristic produced — never reaches the status, because the
pipeline writes only the findings that hold the pull request; that rule
belongs to the pipeline and `pipeline.test.ts` holds it. The gate's own rule
is the narrower one: it decides on the **status**, not on the list of
findings beside it.

> **A deviation from the issue text, for the owner to confirm.** The issue of
> PR-11 lists *"missing test evidence or deterministic mixed-intent
> heuristic"* as the failures that block a merge. The **mixed-intent
> heuristic is advisory** here: every finding it produces is typed
> `blocking: false` (`src/modules/check/mixedIntentHeuristic.ts`), so a
> mixed-intent finding never reaches the status and never reaches the gate.
> This was decided upstream in PR-10 and is not changed by the merge gate —
> the gate is faithful to whatever status it reads — but it is a deviation
> from the wording of the issue, and it is written down here rather than
> presented as settled.

**A check that could not answer never blocks.** A state that is missing,
unreadable or out of reach is `unknown`: the gate says that it could not
tell, and the merge goes through. It is not a clearance either — only
`READY_FOR_LEAD` says that the check passed.

**The handler never throws.** Bitbucket treats an exception inside a check
as a *failed* check, so a failure of this code would stop merges for the
wrong reason. Every problem is a message.

**The read has a deadline.** The platform measures a failed check at **24.7
seconds** and the whole work of a passing one under **20 seconds**, so a read
that hangs is a check that runs out of time — and a check that runs out of
time is a *failed* check, which stops a merge for the wrong reason. The read
is therefore given **ten seconds**, and a read that gave up is `unavailable`:
the gate holds nothing and says that it could not read what it remembers.

**A gate that answers about a state names the commit of that state.** The
state is written when the check decides something, and it names the commit it
decided at. The payload of a merge check carries no commit, so the gate
cannot say that the pull request was checked at its head — it says *which
commit it read* (`Checked at commit 3f2a1b9.`), and the reader judges the
difference. A commit that does not look like a commit is not named at all.

**A hold outlives the failure that caused it, until the pipeline decides
again.** The gate is faithful to the status it reads: while the state says
`NEEDS_FIX`, the merge stops — even when the failure behind it has been
fixed. The pipeline writes a new state only when it decided something, and
many runs decide nothing: a burst of pushes that holds the model run back, a
site with no model the check can reach, a pull request whose changed files
could not be listed — each of them writes nothing, so the state the pull
request had is the state it keeps. A hold lifts only on a run that decides
about the **deterministic** checks: a run that answers whole clears it, and
a run whose deterministic checks passed while an advisory one could not tell
writes `CHECKED_WITH_GAPS`, which the gate reads as `unknown` and never
blocks. So a hold does not outlive the deterministic failure that caused it
— and it is still lifted by nothing else.

This is written down rather than papered over, and it is **worse than it
looks**: a run that answers only half — the deterministic checks pass and an
advisory heuristic is unknown — writes nothing either, so a hold survives even
the failure that caused it. The rule of the fix is the pipeline's, not the
gate's: only a deterministic failure may hold a merge, and a run that could
not answer may never lift a hold. It is tracked as **issue #53**, and the
merge gate cannot settle it, because the merge-check payload is not known to
carry the commit of the pull request.

What the gate does **not** know is written down rather than guessed at: the
head commit of the pull request is **not known to be in the payload** — what
the recon recorded of a live merge check was the pull request id, the
repository uuid wrapped in braces, and the trigger — so the gate cannot tell
whether the state it read was reached at the commit that is about to be
merged. The check runs on every push, and the state it writes carries the
commit it was decided at — but the gate does not compare the two, because it
may not call the platform to learn the commit. It names the commit it read
instead, and leaves the comparison to the person reading it.

A payload that names no pull request is refused **before a single key is
read**: a repository that carries nothing but braces and spaces names no
pull request, so the gate reads nothing and says that it could not tell which
pull request it was about.

The module the platform shows is named in the naming document, like every
other string a person reads: the check is called **Pranata**, and it says
that it "Checks the pull request against the ticket before it merges. Blocks
the merge only while a deterministic check is holding it."

## The panel and the card

The panel is the surface a developer reads about a pull request, and the card
is the same answer in the sidebar. Both **read**: rendering either one writes
nothing to the store, and neither asks the model. The rules of what they say
live in `src/core/checkPanel.ts`, and the sentences live in `reasons.ts`.

```
the platform's context         extension.pullRequest.id, extension.repository.uuid
        │
        ├─► getCheckStatus      a read: the context **alone** — the words of the
        │                       page are not a fallback — then readPrState() and
        │                       nothing else
        │
        └─► runCheckNow         a press: the context **alone** as well, then
                                runCheck() with a press scope, and the state again
```

**The panel asks the platform whether the person may read the pull
request.** The app holds `read:pullrequest:bitbucket` for the whole site, so
a read made as the app would answer "yes" to everybody and guard nothing.
Before the panel reads anything, the platform is asked **as the person**
(`readAccessOf()` in `../readAccess.ts`, which runs `canReadPullRequest()` —
an `asUser()` read). A person who may not read the pull request is refused
with one sentence, and the sentence names neither the pull request nor the
cause: a pull request that comes back 403 and one that comes back 404 are one
refusal, because an answer that named the cause would tell the caller whether
a pull request they cannot see exists (ECOHELP-195876).

The question is asked **under the address of the site**: the platform answers
a repository under its workspace and its slug and never under the repository
alone, so the panel asks with the workspace the context of the platform names.
An address the platform does not know is not a verdict about the person — a
read under it comes back 404 whatever the person's permissions are — so the
answer there is that the app could not check (`REASON_PANEL_UNVERIFIED`),
never that the person may not read.

**The panel also says what the Watch module could not do.** The Watch module
compares the open pull requests with each other — the rebase radar and the
stale watchdog — and both of them need the whole list of them. When that
list could not be read whole, the panel says so next to the standing of the
pull request: a person who reads "cleared" must not read it as "everything
was compared". The state comes from the store (`watch:open-pr-state`), which
is where the hourly sweep of the Watch module leaves what it knows; the
panel reads it and does not import the Watch module.

**A render and a press are different paths.** The platform cannot tell them
apart — both are the same kind of request to a resolver. What tells them
apart is the **path**: `getCheckStatus` takes no scope and writes nothing,
and `runCheckNow` needs a scope that only a request naming the pressed
action (`panelAction`) can get. A request that names no pressed action is
refused, and nothing is run.

**Only the panel's own button may write.** The store refuses a press scope
that names an action the panel does not have: the closed set of the pressed
actions lives in `src/core/panelContext.ts`, and the button that asks for a
run is the only name in it. A request that names some other action is not
a press of this panel, and it is refused at the store rather than after a
run has already started. The **resolver reads the same closed set**, so the
two cannot drift apart: a resolver that compared against a literal of its own
would refuse a button the store accepts, and the press would die without
saying why.

**The field that names the pressed action has one spelling.** The core holds
it (`PANEL_ACTION_FIELD`), and the page that sends the press, the resolver
that reads it and the store that hands out the scope of a press all name it
from there. Two spellings of it would refuse every press — and the refusal
would say that the app could not answer, and not why.

**A manual run ignores the cooldown, and not the cache.** The burst of
pushes holds a run back, but the person pressing the button is waiting for a
fresh answer. The cache of the audit is a different thing: a diff that was
already answered is answered, and the model is not asked for it again.

**A press does not steal the claim of a run that is in flight.** The press
skips the cooldown, but a claim that is still **warm** belongs to a run that
is asking the model right now: taking it would leave that run asking without
holding one, and two runs would ask the model at the same time — which spends
two credits. The press is therefore told that the run is held, and the panel
shows what the run that is in flight concludes. A claim that has gone **cold**
is taken over, and that is what makes a press work while the cooldown of the
last run still lasts. A claim that could not be **read** is not taken either:
the press may not take a claim it cannot see, and it is told that the store
could not be reached.

**Two presses at the same instant do not both win.** A press that takes a
claim that is **not there** writes it with the store's `FAIL_IF_EXISTS`
policy: the record may be written only if it is not there yet. Two presses
in the same moment race for that one key, and one of them is told that the
run is held — the other one wrote the record and read it back, and it knows
the claim is its own. A press that wrote the record and lost the race
releases nothing, because it never held a claim.

**A press and an event take the claim the same way.** The press differs in
the cooldown it ignores, and in nothing else. The claim is read **before** it
is written, so a run that finds a claim that is warm is told that the run is
held and never takes that claim away — the run that is asking the model right
now keeps it. The claim is read **again** after the takeover is arbitrated,
so a run that took a cold claim over never lands on a claim that another run
took in the meantime, and a claim that appeared in the meantime is held
rather than overwritten.

**A cold claim is taken over by one press only.** The takeover of a claim
that has gone cold is an overwrite, and an overwrite cannot be atomic — so
the takeover has a key of its own, taken with the same `FAIL_IF_EXISTS`
policy, and the key carries the id of the claim that went cold. Two presses
that read the same cold claim in the same instant do not both take it over:
one of them takes the takeover, and the other is told that the run is held.
A takeover that has itself gone cold — the press that took it fell over — is
taken over again, so a run that died never locks the pull request out of the
model. That takeover is arbitrated under a key **of its own**, and it is never
a delete and a write: two presses that read the same cold takeover could both
delete it and both write their own, and both would believe they hold the
claim. Every takeover is therefore one atomic step, and the chain of keys is
bounded — a chain that is too deep starts again under a key of its own, so
the takeovers that went cold are never a lock-out for good, and the chain
cannot circle.

**A press that could not write the claim releases the takeover it took.** The
takeover says that a press is taking a cold claim over **right now**, and a
press that fell over is not taking it over any more. The takeover is released
— only when it still holds that press's own record — so that the next press
is not told that a run just ran for a whole hold, although no run is in
flight. A takeover that cannot be released goes cold by itself, and the pull
request is locked out of the model for one hold and no longer.

**A press of a diff that has not changed spends nothing.** The answer is in
the cache, and the cache is asked before the model is: a press that finds the
answer there asks no model and spends no credit.

**The panel never guesses a pull request.** A context that names no pull
request leaves the panel with nothing to ask about, and it says that it could
not tell which pull request it is about. The words of the page are not a
fallback: the page is not trusted to name a pull request, and a pull request
named by it would be one the app reads for a person who may not read it
(ECOHELP-195876).
And a context that names a pull request but **no repository** is read past:
the two spellings of the repository are read one after the other, and the
first that names a repository wins — a spelling that names nothing is not
the end of the search.

**A field that is absent says nothing.** The answer of the server is read,
not taken as it is: a field that is absent is a field that says nothing, and
the page takes it as the `null` the core writes — an absent commit, an
absent status, an absent list of what the run could not tell. A field that
is **wrong** is refused, and a wrong field refuses the whole answer: the
page says that the app could not answer rather than showing half of one.

**The guard on what the run could not tell is the core's own.** The page
reads the rule from `src/core/guards.ts` (`isDegradation`) instead of
spelling it out: a degradation without a sentence to show is a check that
silently did nothing, which is the failure this project cares about most. A
reason that is blank is a **wrong** field, and the whole answer is refused —
an empty box would otherwise reach the screen. A page that were laxer than
the core would let that box through, and the core's reason for the rule
would be a sentence the page does not show.

**The guards of what the page reads are the core's own.** The outcome of a
check and the status of a pull request are vocabularies of the core, and the
page asks the core whether a value belongs to one of them
(`isCheckOutcome`, `isPullRequestStatus` in `src/core/guards.ts`) instead of
spelling the rule out again: a page that were laxer than the core would show
what the core refuses. The store reads the status of a stored state through
the same guard, so the two cannot drift apart — a status the core tightened
would be refused by both of them on the same day.

**The badge and the headline are sentences.** The two words the panel and
the card show are the whole value of the surface, and the page asks the core
what a sentence is (`isSentence` in `src/core/guards.ts`): a badge, a
headline or a thing to fix that is empty or only spaces is refused like any
other wrong field, because an empty box on the screen is the failure this
project cares about most. The card colours its badge with the outcome of the
answer it holds, and it never spells a word of the core's vocabulary of its
own.

**The module owns every word of the panel.** The badge and the headline of a
state are chosen in `panel.ts`, and so are the ones of the answers that have
no state to show — a panel that could not tell which pull request it is
about, and a panel that could not read what it remembers. The resolver
returns those answers; it does not write a badge or a headline of its own.
A second copy of the badge of a state would be a second thing to change
when the badge changed, and the test that asserts the constant would stay
green.

**The page asks the server always.** The server reads the context of the
platform itself, and it is the server that knows which pull request the
panel was opened for. A page that could not read its own context still
asks, and the sentence about a pull request the panel could not tell comes
back in the answer of the server. The page does not decide which pull
request it is about: it shows what the server said.

**A bridge that throws is a bridge that could not answer.** The load of a
page asks the server and tells the page what came back: an answer, or the
sentence of a failure. A bridge that throws and an answer the page cannot
show are the same thing, and neither of them throws out of the load — a page
that throws shows nothing at all. The rule is `loadAnswer()` in
`src/frontend/page.ts`.

**The page has no catch of its own.** The reader of the context of the panel
never throws, and the bridge is asked through the load that holds the
failure — the read and the press alike: a `catch` in the page could never be
reached, and a test that held it would hold a path nobody walks. The failure
is held by the load, and the page is told that the answer did not come. The
two ways of a press that did not happen — an answer the page cannot show, and
a bridge that threw — are therefore **one** way in the page, and they say one
sentence.

**The resolver holds no catch of its own.** The module is the one that holds
the failures it knows about: a store that fell over is a read that could not
be made, and a run that fell over is said beside the state the pull request
still has. The resolver refuses every request the app may not answer — the
action that was pressed is read with the core's own reader and refused
against the core's own closed set, and the pull request of a write comes
from the server's own context — and what is left cannot fall over. A catch
around a call that cannot fail is a path nobody walks.

**A sentence has one shape.** The sentence that says a run did not happen
reaches the reader in **one** box — the very box the degradations are shown
in — whether the server said it as a degradation or the page said it because
the answer did not come. The same words in two forms are two sentences, and the
reader has to tell them apart.

**A sentence is said once.** The same rule the other way round: a degradation
that says the same words as the failure the page holds is not shown beside it.
The page shows the degradations of the answer it shows, minus the one the page
already says on its own — so the reader never sees the very same sentence in
two boxes. The rule is `degradationsToShow()` in `src/frontend/page.ts`.

**The panel may be taken off the screen.** The page is asked, the press is in
flight, or the copy is in flight, and the panel is closed before the answer
comes: the answer has nobody to show it to, and the state it would write is
nobody's. The flag is the same for the load, for the press and for the copy,
so the three cannot drift apart, and none of them writes to a page that is
gone.

**The answer of a press is not overwritten by a read.** The read of the
server and the answer of a press are two answers, and the page keeps them
apart: a press is a person asking, and the read that was asked before the
press must not overwrite what the press brought — nor may a read that
arrives after the press erase the sentence that says what the press could
not tell. A press that brought **no** answer leaves the read alone: a run
that failed does not hide the state the pull request has, and the panel
shows that state and says beside it that the run failed. The two rules are
`slotsAfter()` and `answerToShow()` in `src/frontend/page.ts`, and it is the
page that decides them, not the browser.

**The write path names the pull request from the server's own context.** The
words of the page are a fallback for the **read** only: a write spends a
credit and writes down what the check found, so it is made for a pull request
the server itself knows. The run writes under the same repository the panel
reads: `resolveRepository` keeps the uuid it was given, so the two cannot
drift apart.

**A press that could not be made does not take the state with it.** A press
the server cannot attribute to a pull request it knows runs nothing and writes
nothing — but the state the panel was showing is still the state the pull
request has: it is read again through the **same target the read path used**
(the server's own context first, the words of the page as a fallback), and the
sentence that says the run did not happen is said **beside** it. A press
that erases the standing of the pull request would leave the developer worse
off than before they pressed the button, and a press that says nothing at all
would leave them wondering. When **nothing** names a pull request, there is
no state to keep: the panel says that it could not tell which pull request it
is about, and it says beside it that the run did not happen.

> **What is not measured about the press.** The press path runs the whole
> pipeline — the reads of the platform and, when the cache does not have the
> answer, a call to the model. `docs/00-PLATFORM-CONSTRAINTS.md` records the
> budget of the **merge check**, which reads the store and nothing else; no
> budget has been measured for a UI resolver, and none is claimed here. The
> press is a person waiting, and the panel says that the check is running
> while it runs.

> **What is not measured about the context of the resolver.** The write path
> takes the pull request from the **server's own context**, and the context of
> a resolver on a Bitbucket pull request panel has not been measured — the
> measurement on disk is of the **page's** own context (`view.getContext()`),
> which is another thing. The read falls back to the words of the page, so a
> read works either way; a press does not fall back for the **run**, and the
> run does not happen when the server's own context names no pull request. The
> **state** is still read the way the read path reads it, and the panel keeps
> what it was showing and says beside it that the run did not happen. The
> **card's** context has not been measured either, and the card reads through
> the same definition — so the card works either way as well. No test can
> settle either: every test stands the context in for. Nothing is claimed
> about them until a panel says otherwise.

**The card is the short form.** It shows the badge and the headline and
nothing else: it never lists the things to fix and it never holds a button.
It guards **once**, and it guards the answer itself: there is an answer, or
there is nothing to show but the sentence of the stage the card is in. A
guard that named two things would hide a change in one of them — the card
would show the sentence of a failure where it should show the badge.

> **Two deviations from the issue text, for the owner to confirm.** The issue
> of PR-08 asks the panel for a **"Send to lead"** button; that button is
> **not** in this pull request, because the two-click Lead actions belong to
> the **Decide** module (plan row PR-09) and a button that mutates the
> decision state is not the Check panel's to have. And the **state holds the
> messages of the findings and not the file or the ticket each finding is
> about**: the panel shows what to fix as a sentence, and the state of the
> pull request (`pr:{repoUuid}:{prId}:state`) keeps the shape the merge gate
> and the pipeline agreed on. Both are written down here rather than presented
> as settled.

## What the audit is asked about

The model is asked about a pull request that this app **knows**: the list of
the changed files is the whole list, the diff is there to read, the ticket is
read whole, and its comments and its links are read whole. A read that came
back in part is not asked about: the answer would be cached under the digest
of a context that is only half there, and the next run would read that
answer back as if it were whole.

Three things are therefore never asked about, and each of them says why:

- **A list of the changed files that is a part of one.** The model would be
  asked about a pull request that is not this one: the file it does not see
  may be the one that answers the criterion.
- **A diff that holds nothing.** The hash of an empty diff is not the key of
  an answer, and there is nothing in it to answer about. A pull request that
  only touches a lockfile has no changed file to check, and the check says so
  — it is not a diff that could not be read.
- **A message that does not fit the budget of the call.** Nothing is sent,
  and the check says that the context did not fit.

The degradations a run carries are the degradations of the **whole verdict**:
a deterministic check that could not answer says so as well, and not only
the audit. The run carries its **own** degradations as well — the things
that happened outside the verdict, a store that refused a write, and the
things the audit had no slot for — and the two lists are read together.

## What is written, and what is not

| What | When | Where |
|---|---|---|
| The entry in the index of open pull requests | On every event, first of all | `openpr:{repoUuid}:{prId}` |
| The state of the pull request | Only when the gate decided something | `pr:{repoUuid}:{prId}:state` |
| The changed paths | Whenever the list of the changes is the whole list | `pr:{repoUuid}:{prId}:files` |

The index of the open pull requests is written **first**, and on every event:
it says that the pull request is open, and that is true whatever the check
finds or fails to find. The Watch module reads it. Only the trigger writes
it: a panel that renders is not an event.

The changed paths are written even when the check held nothing: the Watch
module reads them, and a pull request that is watched needs to know what it
changed. They are written only when the diffstat is **the whole list** — a
part of the list is not the list, and writing it would tell the Watch module
that the pull request changed fewer files than it did.

The findings of the audit are **not** in the state: the state holds the
failures that hold the pull request. The answer of the model is in the audit
cache, under the hash of the diff and the digest of the context, and the
panel reads it from there.

A write the platform **refuses** is not a crash: the run says that the app
could not read what it remembers, the state that is not there is still the
state the pull request has, and the result says that nothing was written. A
refused store is `unknown` and never a pass.

## The model, and what holds it back

The model is asked **once** per question, and the question is answered by the
cache when the cache has it.

| The claim says | What happens | What a person reads |
|---|---|---|
| `claimed` | The model is asked | — |
| `bypassed` | The cooldown was bypassed; the model is asked unless the answer is in the cache | — |
| `already-audited` | The answer is in the cache **and can be read**, so the model is not asked | — |
| `held` | The run is held back: a check of this pull request just ran | "another check of this pull request just ran, so nothing was sent to the model" |
| `unavailable` | The store could not be read, or the record of the last run could not be read | "the app could not read what it remembers, so nothing was sent to the model" |

A **press** is the only path that returns `bypassed`: it is the one that
ignores the cooldown of the pull request.

A press ignores the record of the last run **as well**, even when that
record cannot be read: the press ignores the whole clock of the last run,
and the reason it ignores the cooldown — a person is waiting for a fresh
answer — is the same reason. The credit is not spent blindly: the **cache
of the audit** is asked before the model, so a press of a diff that was
already answered is still answered for free. An **event** is not like that:
it cannot spend a credit as if it knew when the model last ran, so a record
of the last run that cannot be read stops it with `unavailable`.

The burst of pushes holds the **model** back, and only the model: the
deterministic checks run whatever the claim says, because they cost nothing
and they are the ones that may hold a pull request.

`already-audited` means the answer is **really** in the cache: the claim and
the read of the cache use one check for what an answer is, so an envelope
around a value that cannot be read is not an answer, and the model is asked
rather than told that there is nothing to learn. A run that asks the model
always holds a claim.

The claim and the read of the cache also use **one clock**: the clock of the
run. An entry that is fresh for it is fresh for both, so the two cannot
disagree about the same entry — and an entry that expires between the two
reads cannot turn the second one into a miss. The **answer** and the **marker
of a cut-off answer** are written with that clock too: the moment a value was
written is the moment the run happened, and a run that judges from another
one would read its own answer as too old.

A run that holds **no** claim may not ask the model, and does not: it reads
the cache — with the clock of the run — and answers from it, or it says that
the answer of an earlier check was no longer in the cache. The model is never
asked without a claim to hold, so two runs cannot pay for the same answer at
once.

A claim is released by the run that **took** it, and only that claim: the
token of the claim says whose it is, and a run that releases a claim of
another one would let a second run start while the first one is still going.
A run that answered from the cache took no claim, so it releases none. A run
that **falls over** releases the claim too, or the pull request would stay
locked out of the model until the claim goes cold. A claim that was taken and
whose record could not be written is released by the store that took it, for
the same reason: the run never learns that it holds a claim, so it can never
release it.

The identity of a run is the hash of the **filtered** diff and the digest of
the sliced context, never the commit SHA: a push that only touches a
lockfile has the same filtered diff, and the cache answers it for free.

## The sentences

Every sentence the module says is written down in `reasons.ts`, once, in the
shape the naming document fixes: "Couldn't check this one — <what was
missing>." The sentences of the reasoning layer live in `src/llm/reasons.ts`
and are not repeated here; the module uses the ones the layer hands it.

| When | What the user reads |
|---|---|
| The pull request could not be read | "Couldn't check this one — the pull request could not be read." |
| The repository could not be read | "Couldn't check this one — the repository could not be read." |
| The changes could not be read | "Couldn't check this one — the changes could not be read." |
| No ticket was found | "Couldn't check this one — no ticket was found for this pull request." |
| The ticket could not be read | "Couldn't check this one — the ticket could not be read." |
| The acceptance criteria could not be read | "Couldn't check this one — the acceptance criteria of the ticket could not be read." |
| The comments of the ticket could not be read | "Couldn't check this one — the comments of the ticket could not be read." |
| The links of the ticket could not be read | "Couldn't check this one — the links of the ticket could not be read." |
| The decision page could not be read | "Couldn't check this one — the decision page could not be read." |
| The history of the bugs could not be read | "Couldn't check this one — the history of the bugs could not be read, so the files were not ranked by it." |
| The burst of pushes held the run back | "Couldn't check this one — another check of this pull request just ran, so nothing was sent to the model." |
| The store could not be read | "Couldn't check this one — the app could not read what it remembers, so nothing was sent to the model." |
| The answer of an earlier check was no longer in the cache | "Couldn't check this one — the answer of an earlier check was no longer in the cache, so nothing was sent to the model." |
| The pull request has no changed file to check | "Couldn't check this one — this pull request has no changed files to check, so nothing was sent." (from `src/llm/reasons.ts`) |

And the sentences the **merge gate** says:

| When | What the user reads |
|---|---|
| The check is holding the pull request | "Blocked by Pranata: Check is holding — 2 things to fix first." followed by the findings that hold it |
| The check is holding the pull request and names nothing to fix | "Blocked by Pranata: Check is holding — it did not say what to fix." |
| The check answered and found nothing to fix | "Cleared for review — Pranata's check found nothing to fix." |
| The gate answers about a state | "Checked at commit 3f2a1b9." — the commit the state was reached at, and nothing more |
| The payload names no pull request | "Couldn't check this one — the merge check could not tell which pull request it is about. Not blocking." |
| Nothing is stored for the pull request | "Couldn't check this one — Pranata has not checked this pull request yet. Not blocking." |
| The state could not be read | "Couldn't check this one — the app could not read what it remembers about this pull request. Not blocking." |
| The lead sent the pull request back | "Your lead sent this back with a fix plan. Not blocking." |
| The pull request is behind `main` | "This pull request is behind `main` — rebase before you continue. Not blocking." |
| The pull request was merged already | "Merged. Ownership recorded. Not blocking." |

The sentences of a **finding** — the ones the model wrote, or the ones the
grounding gate wrote — are not written here either: the shape that names the
thing a finding is about lives in `reasons.ts` as well.

And the sentences the **panel** and the **card** say — the two pages show the
same words, and the panel says more of them:

| When | What the user reads |
|---|---|
| The button that runs the check | "Run check" |
| The button that takes the things to fix to the clipboard | "Copy fix instructions" |
| The check found nothing to fix | "Cleared for review" — with the badge "Cleared" |
| The check is holding the pull request | "Holding — 2 things to fix first" (or "Holding — 1 thing to fix first") — with the badge "Holding" |
| The check is holding and names nothing to fix | "Holding — it did not say what to fix." — with the badge "Holding" |
| The lead sent the pull request back | "Your lead sent this back with a fix plan." — with the badge "Sent back" |
| The pull request is behind `main` | "This pull request is behind `main` — rebase before you continue." — with the badge "Behind main" |
| The pull request was merged already | "Merged. Ownership recorded." — with the badge "Merged" |
| Nothing is stored for the pull request | "Couldn't check this one — Pranata has not checked this pull request yet." — with the badge "Not checked" |
| The state could not be read | "Couldn't check this one — the app could not read what it remembers about this pull request." — with the badge "Unknown" |
| The panel could not tell which pull request it is about | "Couldn't check this one — the panel could not tell which pull request it is about." — with the badge "Unknown" |
| The run is in flight | "Running the check…" |
| The run could not be answered | "Couldn't run the check — the app could not answer." |
| The clipboard took the instructions | "Copied to the clipboard." |
| The clipboard was not reachable | "Couldn't reach the clipboard — copy the text above." |
| The state names the commit it was reached at | "Checked at commit 3f2a1b9." |

The **badges** are the seven short words that say the same thing on the panel
and on the card: "Cleared", "Holding", "Sent back", "Behind main", "Merged",
"Not checked" and "Unknown". The colour of a badge is not a word and is not
written here: it is the appearance of the outcome, and it is decided in
`src/frontend/page.ts`.

## The trigger

The handler is called for `avi:bitbucket:created:pullrequest` and
`avi:bitbucket:updated:pullrequest`. Both are the same check: a push is a
new answer to an old question.

The **first line of the handler** is the guard:

```ts
if (event.selfGenerated) return;
```

It is not optional and it is not a matter of style: a pull request that the
app itself writes to raises the very event the app listens to, and a handler
that does not stop it answers its own event for ever.

The handler takes its **scope from the event**: `eventScope(payload)` refuses
anything that is not a pull request event, so a panel that renders can never
hold one. The handler asks the same question **before** it asks for a scope,
and returns quietly when the event is of another shape — the platform sends
events for more than the trigger listens to, and one of them is not an error.

The **UUID is unwrapped once**, at the boundary of the handler: the store
rejects the `{...}` form, and the reads of the repository take it either way.

The **number of the pull request** is checked the same way: it is a positive
number that fits in a JavaScript number. An event that carries no number, a
number that is zero, a negative one, a fractional one or one that does not fit
is not about a pull request this app can read, and the handler returns
quietly rather than throwing for an event it was not written for.

Every run of the pipeline leaves **one line** in the log of the app: the
pull request, the state the run reached — or the fact that it reached none —
the checks that could not tell and the reasons they gave, and whether the
audit answered from the cache or from the model. The line is written by the
pipeline, so the trigger, the panel and the agent all leave it.

A run that decides nothing writes no state, and the state store cannot tell
it apart from a run that never happened: the line is the only trace of it.
The line carries no number about latency, duration or credit — the app
cannot observe those, and the AI meters are the only source of truth for
credits.

What the check could not tell is **said out loud** in the same line: until
the panel of the pull request exists, the log is the only place where a
check that could not tell is visible.

The handler **never throws** for a check that could not be given: a store
that refuses a write is a result and not a crash, and a check that falls
over in a way it did not plan for is said out loud in the log as well.

## What the tests hold

| Test | What it holds |
|---|---|
| `onPullRequest.test.ts` | The guard stops the app's own event; the check runs; an event that is not a pull request event is left alone; an event that carries no number, or a number that is not the number of a pull request, is left alone; the sentences of a check that could not tell are said — in the one line the run leaves; a second run of the same change spends nothing; a burst of pushes holds the model back; a model that is not enabled writes nothing; a store that refuses a write does not make the handler throw, and the claim it took is released. |
| `pipeline.test.ts` | The gate: a failed check holds, an answered check clears, a check that could not tell writes nothing, a pull request whose only finding is advisory is cleared and writes no findings, the state holds only the findings that hold the pull request, a ticket that is not there and a ticket that could not be read are named. The context: the decisions written down reach the model, the comments are cut at the creation of the pull request, and a read that failed is `unknown` and asks nothing. The files: a file the filter dropped is not named to the model, a pull request that only touches a lockfile has no changed file to check, the file the packer writes is the file the filter resolved, and a file the platform spells differently is not among the files a finding may be about. The history: a history that could not be read is said out loud, and the answer stands — and it is said out loud even when the audit already carries a degradation. The budget: the prompt fits the call. The writes: the state is written on a transition only, the index is written even when the pull request could not be read, and a store that refuses a write is reported and writes no state. The claim: a run that took it releases it, a run that fell over releases it too, a run that answered from the cache leaves the claim of another run alone, a cached answer that cannot be read is not an answer that is already there, the claim and the read of the cache use one clock, and a run that holds no claim asks the model nothing. The press: a run a person asked for writes the state of the pull request and not the index of the open pull requests — a panel that renders is not an event — and it releases the claim it took. A press that arrives while a run is in flight is held, and the model is not asked. The trace: one line per run, and the line names the pull request and the verdict it reached — the run that reached no verdict says so — the checks that degraded and the reasons they gave, and whether the audit answered from the cache or from the model. The line says nothing about credits or duration. |
| `../../core/issueKey.test.ts` | The ticket is found in the title, in the branch and in the description, and a key inside a longer word is not a key. |
| `mergeCheck.test.ts` | The gate: a deterministic failure blocks the merge and names the things to fix, a state that holds nothing a person could act on says so instead of counting nothing, the count is the count of the findings that are shown, a finding is shown without the spaces around it, a cleared pull request merges, the gate decides on the status and not on the findings beside it, a state that is missing, unreadable or out of reach does not block and says that it is not blocking, a state that does not hold the pull request says what it is, a payload that names no pull request — or no repository — does not block and reads no key, a payload that throws while it is read does not block, the log says what was thrown even when what was thrown is a string, a number, a symbol or an object that is not one, the handler never throws, not even when the store falls over in a way nobody planned for, the path reads one key and writes nothing, the repository is unwrapped once, a repository that arrived wrapped twice still reads the key of the pull request, a repository that arrived wrapped three times reads a key that names no pull request and does not block, the number of a pull request is read as a number, as digits, and as nothing at all when it is neither, and the sentences of a hold and of a clearance are asked directly, so that the arms the gate never reaches on its own are held, a read of the store that never answers is given up on and does not block, and the commit the state was reached at is named — and is not named when it does not look like a commit. |
| `imports.test.ts` | The merge path reaches the key-value store and nothing else. The chain is walked from the manifest, so a client, a reasoning layer or a database added anywhere behind the handler fails the test, and not only the handler's own imports. The source is read with the **compiler's own parser**, so a comment, a string and a regular expression are each what they are: a sentence about an import is not an import, a `fetch(` in a string is not a call, and a regular expression may hold anything without hiding what comes after it. The walk sees every way a module can be loaded — a plain import, a re-export, the `import =` form, a dynamic import, a `require` bare, on a namespace, in brackets or in a template, under parentheses, under an assertion or under a `satisfies` — and it **allowlists** the one package outside the platform, `node:crypto`, so a package nobody thought of fails the test — the test holds that every package the chain reaches is on the list, and not that the list is exactly what the chain reaches today, so that a chain that stops reaching one of them does not fail over a safe change. A module whose name is **computed** cannot be followed, so the walk refuses it rather than passes over it: a name that is a concatenation, a condition, a template that holds something in it, or nothing at all is refused, whatever it starts with; a `require` that is held rather than called is refused too, whether it is bare, on a namespace or in brackets; a global that runs code — `eval`, `new Function` — is refused, because what it loads is written in a string; a built-in that the runtime loads without an import — `process.getBuiltinModule`, `process.binding`, `process.dlopen` — is refused as well, and so is a constructor that is reached without naming it, a name that is computed on a global that holds a way out (`globalThis`, `process`, `module`), and a name that is computed in a binding. A network call is a network call however it is written — on the global, in brackets, in a template, or held in a variable — and the walk cannot rule out that it is called; the socket global of the runtime is read the same way. The `fetch(` the walk cannot see as an import is looked for in every file the handler reaches. The walk is held by tests of its own: a file that fetches, a file that mentions a call in a comment, in a block comment and in a string, a file that loads a module whose name is computed in five ways, a module loaded by `require` in seven forms, a module imported for its side effects alone, an import written without a space, an import that comes after a regular expression, after a division and after a template that holds a template, a file that imports another file, a file that imports itself, a file named by a directory, a file named by a declaration of types, a file named with a `.js` extension and a file that is not TypeScript at all, a file that runs beside a declaration of types — the declaration is read after the file that runs, so the file that can load something is never left unseen — an import that names no file, a property that is named `require` and a name in a type, which are neither of them a thing the code holds, and the two ways a module of the manifest can be bound to nothing. |
| `../../core/mergeGate.test.ts` | The rules of the gate: one status holds a merge, one status clears it, and everything else is `unknown` — which holds nothing and is not a clearance. The status travels with the decision, so that a gate that blocked nothing may still name the state it found. A state that carries findings and a status that does not hold the pull request is read as it is, whichever status it carries. |
| `../../core/checkPanel.test.ts` | The rules of what the panel says: a state that is missing is `skipped`, a state that cannot be read is `unknown`, a pull request that is holding is `fail`, and a pull request that is cleared is `pass`. A status that is neither — one the check did not decide — is `skipped` and never a pass. And a hold whose findings are **all blank**: the hold stands, and it names nothing to fix. And a **cleared** state that carries findings: the findings are dropped, because a pull request that was cleared has nothing to fix. And a finding **padded with spaces**: it is trimmed and it is still counted — trimming it is not the same as dropping it. |
| `../../core/guards.test.ts` | The guards of the domain contracts: the outcomes of a check, the outcomes of a heuristic, the status of a pull request, a degradation with a sentence to show, a finding, a result, a verdict. The guard of a **status** is the one the page and the store both read, so it is held here: every status of the core is taken, and anything else is refused. And the guard of a **sentence**: a text that is empty or only spaces is an empty box on the screen, and it is refused. |
| `../../core/panelContext.test.ts` | Where the pull request comes from: the context of the platform first, the words of the page as a fallback, the uuid unwrapped once, and a uuid that still carries braces after one unwrap is refused rather than guessed at. And the action a press names: a request that names none, or names an empty one, names no press. And the reading **past** a candidate that names nothing: a spelling of the repository that names none does not hide the other spelling — not even one that holds something that is not a text at all. And the two halves are read **independently**: the number of one spelling and the repository of the other are put together, because a context that names the pull request under one spelling and the repository under the other still names a pull request. And the **payload** refuses what the context refuses: a repository that carries the braces twice is not a spelling of a uuid, and it is refused on both paths. And the **closed set of the actions a panel presses**: every action of the set is taken, a name that is a **prefix** of an action of the set is not one of them, and the set is the core's own — the resolver that refuses a request and the store that hands out the scope of a press read the same set, so the two cannot drift apart. |
| `../../data/kvsStore.test.ts` | The store the module writes through: the uuid unwrapped once at the boundary, the state written on a transition only, the findings and the paths bounded and cut, a scope refused that was written by hand, the claim and the cooldown of the model — and the **press**: a press does not steal a claim that is warm, does not take a claim it could not read, takes over a value that is not a claim at all, only one of two presses at the same instant wins, and a request that is not a request at all is refused a scope. The takeover of a cold claim: one press takes it over, the other is told that the run is held, one of two runs that read the same cold claim takes it over, a takeover that has gone cold is taken over again, a cold takeover is arbitrated under a key of its own so that two presses that read it do not both take it over, the takeover of a value that is not a claim goes cold as well, a chain of takeovers that is too deep starts again under a key of its own, a takeover that could not be read is not taken, a press that could not write the claim releases the takeover it took, a takeover that could not be released goes cold by itself, a claim that cannot be read back says that the store could not be read, a second claim is held even when the platform ignores the policy, and a press that names **another action** is refused by the store itself — not only by the resolver, and a payload that is an **array** names no pressed action either. And the run that comes along: a run does not take the claim a press took in the same instant, and a run that took a cold claim over steps aside when a press holds a warm one. And a **press** against a record of the last run that cannot be read: the press ignores the clock of the last run as it ignores the cooldown, the record is reported as unreadable and replaced by one that can be read, and the cache of the audit still answers an unchanged diff for free. |
| `panel.test.ts` | The panel of the module: the read writes nothing and asks no model, the state the check wrote is what the panel shows, a store that never answers is given up on **after ten seconds** — the clock of the test — and is `unknown`, a store that **throws** is given up on as well — it could not be reached, and the panel does not fall over with it — and a failure that is not an `Error` at all (a number, a symbol, a plain object) is a failure all the same, the scope of a press is taken only for a request that names the pressed button, the run goes out under that scope with the cooldown bypassed, and a run that fell over does not take the state the pull request had with it. A state of another shape is `unknown`, and not a state nobody wrote. And the state the **run** wrote: the panel reads the state again after the run, so the panel shows the state that is there now and not the one that was there before the press. And the badge and the sentence of the states that are **not** the check's own verdict — the lead sent it back, it is behind `main`, it was merged — which no test of the core reaches. And the state after the **run**: a read that never answers is given up on as well, and a commit that does not look like a commit is not named. And a context that names the pull request but no repository falls back to the words of the page. And a run that falls over: the panel catches it, the state the pull request had is still the state it has, and the sentence that says the run did not happen is said beside it. And the uuid: the panel runs the check under the uuid it reads the state under, and the state the run wrote is found under that uuid. And the **headlines**: a cleared pull request is named in a sentence of its own, a hold counts the things that are shown — one thing, two things — and a hold whose findings are all blank says that it did not say what to fix. And a run that **decided nothing** writes nothing, and the standing state is still the state the pull request has. And the state after such a run is read again — and a value of another shape there is `unknown`, exactly as it is on the read path. And the **answers the module owns**: the answer of a panel that knows nothing, the answer of a panel that could not read what it remembers — the one answer of a state it could not read, not a second copy of it — and the answer of a press that named no pull request; the badge and the headline of the first two are the ones the panel shows everywhere else, and the third says both things. |
| `reasons.test.ts` | The sentences of the panel: the headline of a hold names how many things there are to fix, and a hold that names nothing says that it did not say what to fix. And the sentence that names the commit: a commit of seven characters is named whole, a longer one by its short form, and a text that is not a commit names no commit. |
| `press.test.ts` | The press of the panel, through the pipeline: a press asks the model for an answer that is not there, and a press of a change that is already in the cache of the audit asks the model **nothing** — the press answers from the first press. The cache is keyed by the change and not by the run: a change the cache has never seen is asked for again. And a press that arrives while another run holds a **warm** claim: the press is told that the run is held, and the model is not asked. And a press whose answer was **cut off**: the marker says so, and the events that come afterwards do not pay for the same cut-off answer again. The cache and the marker are written with the **clock of the run**, so that a run does not read its own answer as too old. And the state a press writes is the state the **merge gate** reads: a press that changed a source file and no test writes `NEEDS_FIX`, and the gate holds the merge on it. And the changed paths a press writes are the ones the Watch module reads. And the state is written under the uuid the **panel reads**, so that the two cannot drift apart: `resolveRepository` keeps the uuid it was given, and the panel's own read finds the state the run wrote — and the stand-in for the repository answers with **the uuid it was given**, the way the real one does, so that a run that wrote the state under another uuid would fail this test instead of passing it. |
| `resolver.test.ts` | The two definitions of the platform: `getCheckStatus` reads and writes nothing, `runCheckNow` runs only for a request that names the panel's own button **and** a pull request the server's own context names, a request that names another action is refused, a request that names no pull request is refused, and an unknown function is refused. And the rule of the write path is the **core's closed set**: every action in it is served, so the resolver and the store that hands out the scope of a press cannot drift apart. The run is made for the pull request the server knows, and not for the one the page names. And the resolver holds **no catch of its own**: the module holds the failures it knows about — a store that fell over and a run that fell over — and the guards of the resolver refuse every request the app may not answer. And a press whose pull request the server cannot name **keeps the state the panel was showing** — read through the same target the read path used — and says beside it that the run did not happen; when nothing names a pull request at all, the panel says both things. And the card's own request — whose context is not measured and may name no pull request at all — is answered through the words of the page. And the card's context, **when it names a pull request**, wins over the words of the page: what the server knows is the truth, for the read as well as for the write. And the resolver writes **no word of its own**: the badge and the headline of the answers it returns are the ones of the module, and the sentences it answers with are the ones a person reads on the panel. |
| `../../frontend/page.test.ts` | What a page of the panel shows: the wait while it is still asking, the answer when the server answered, the failure when the server could not answer, and the sentence each of them says — a failure of the server is not blamed on the pull request. The colour of the badge: one rule for every page, so that the panel and the card cannot disagree about it. And the answer a page shows: the answer of a press is not overwritten by a read, whichever order the two arrived in, and a press that brought none leaves the read alone. And the answer of the press shows even when the read **failed after it**. And what the run could not tell: it is said **beside** the state, and it is read out of the answer the page shows. And the **load**: an answer of the server comes back as it is, an answer the page cannot show and a bridge that throws are the same thing, and neither of them throws out of the load. And the **slots**: the read is written into the slot of the read, the press into the slot of the press, a read that arrives after the press keeps the press, and a press that brought no answer leaves the slot alone. And the **copy of the things to fix** is taken from the view that is **shown** — the view of the press when there is one — so that a copy never pastes the things to fix of a pull request the page is not showing. And a degradation that says the same words as the failure the page holds is **not shown beside it**, and a sentence the answer names twice is said once: one sentence is said once — with the **real** sentence, the one the page and the module both use. And the things to fix are shown as **findings**, and the sentence of a failed press is said **beside** the view and not inside it. And a second press **replaces** the answer of an earlier one, and a second read writes the slot of the read. |
| `../../frontend/panel.test.ts` | The page of the panel, read rather than rendered: it asks the server always, it keeps the answer of a press apart from the answer of the read, it holds exactly the two buttons — the labels looked for in the **render**, not in the name — the button is disabled while a run is in flight, it takes the things to fix to the clipboard, it shows what the run could not tell, it asks the server in **one place for the read and in one for the press** — what that holds is the source, and the effect of the mount may run twice in development, where React mounts it twice — and the late read does not erase the failure of the press — nor the sentence of the clipboard. The checks look for the **call** and not for the name: a name that the import alone satisfies holds nothing. A press that failed leaves the answer of the first press alone. And the two answers live in **two slots** — the read in one and the press in the other — so a read that arrives after the press cannot land on the answer the press brought. And the notice of the clipboard reaches the screen: it is written from the copy itself. And a later press replaces the answer of an earlier one. And the two sentences are kept apart — the failure of a press and the sentence of the clipboard have a slot each, so a copy cannot erase the failure. And a press that is made **before the read has answered** still goes out: the page has no pull request of its own yet, and the server names it. And a press that answered **before the read failed** keeps its answer: the failure is told to the page, and the slot of the press is left alone. And the copy is taken from the view that is **shown** — the view of the press when there is one — and the button for the clipboard is there only when there is something to copy. And the two ways of a press that did not happen — an answer the page cannot show, and a bridge that threw — are **one** way in the page: the press is asked through the load, and the sentence belongs to the branch that knows the run did not happen. And the page asks through the **load**, and the load holds a bridge that throws: the page is told that the answer did not come, and it does not fall over with it. And the page has **no catch of its own** — the read and the press alike: the reader of the context never throws, and a catch that could never be reached would be held by a test that could never reach it. And the sentence that says the run did not happen has **one shape** — the very box the degradations are shown in. And the panel that is taken off the screen while it is asking, while a press is in flight, and while a copy is in flight, **writes nothing**: the answer that comes back has nobody to show it to. And a run always **ends**: the button is enabled again when the answer came, a failed press included. And a new press **clears** the sentence of the last failure, so the sentence of a failure that is no longer true does not stay on the screen. And the press sends the pull request the page read — the fallback of the server's failed-press path. And the page names the commit the state was reached at. And the **Run check** button — the one that spends a credit — is the button that is disabled while a run is in flight: the test looks at that button's own element, because a presence check over the whole file cannot tell the two buttons apart. And the copy button is disabled on the same terms. |
| `../../frontend/answer.test.ts` | The two shapes the answer of the server arrives in — the answer on its own, and the answer in the envelope — that a shape the page cannot show is nothing rather than a half-shown answer, and that every field the page reads is **checked** and not asserted: the things to fix, the outcome, the status, the commit and what the run could not tell. And the fields that are **absent**: an absent commit and an absent status are nothing, an absent list of what the run could not tell is the empty list, and the whole answer is nothing when a field is wrong. And an envelope whose **body is absent**: it carries no answer at all. And the guard on a degradation is the **core's own**: a blank reason is a wrong field, and the whole answer is refused — an empty box would otherwise reach the screen. And the degradations the server **really** produces: a status the core does not know would turn every panel into a failure, and the test says so. And the guard of the page is the **core's own list**: every status in it is taken, and the list is read from the core rather than written down in the page. And so is the guard of the **outcome**: the page asks the core whether a value is one of its outcomes, and the core's guard of a **status** is the one the store reads too. And the **sentences**: a badge, a headline or a thing to fix that is blank is a wrong field, and the whole answer is refused — an empty box would otherwise reach the screen. And the **commit** is read with the core's own rule of a sentence: a commit that is blank says nothing, so the whole answer is refused rather than shown with an empty sentence. |
| `../../frontend/ask.test.ts` | What the page asks the server: it asks **even when it read nothing**, because the server reads the context of the platform itself, and a press names the action of the panel whether the page read a pull request or not. And the field that names the pressed action is the **core's own**: the page and the server name it the same way, and the core's reader finds it in what the page sent. |
| `../../frontend/card.test.ts` | What the card shows: the badge and the headline, and nothing else — and the page of the card holds no button and lists nothing. The card that could not read says so in a sentence — and the card says so when the bridge throws as well, and when the server answers **nothing at all**. And the card asks the server **even when it could not read its own context**, like the panel does — and a card that was taken off the screen asks nothing. And the card **guards once**, and it guards the answer itself: a guard that named two things would hide a change in one of them. And the badge and the headline of a state the check did **not** decide — sent back, behind `main`, merged — reach the card in the words of the module. And the colour of the badge follows the outcome of the answer the card holds, so a state the check did not decide is not coloured like a pass. And the card asks the **read** of the server and never the run: the card is read in a list of pull requests, and a card that asked for a run would spend a credit of the app on every pull request a person looked at. And the page of the card has **no catch of its own**: the reader of the context never throws, and the bridge is asked through the load that holds the failure. |
| `../../frontend/clipboard.test.ts` | The copy of the things to fix: it says that the text reached the clipboard, and it says that the clipboard was out of reach when there is none and when the write throws. And the **text** itself: one thing to fix per line, empty when there is nothing to fix, and the text that reaches the clipboard is that text. And the **clipboard of the browser**: the page asks the browser for its clipboard, and there is one or there is none — a frame of the platform does not always have one, and a copy that has none says so and the person takes the text by hand. |
| `../../frontend/target.test.ts` | What the page sends to the server: what it read from its own context, and nothing when the context names no pull request or could not be read. |

The clients are stood in for in these tests and used for real in their own;
the store and the reasoning layer are used as they are, because the cache,
the claim and the cooldown are what the tests are about.
