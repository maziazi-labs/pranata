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
| `audit.ts` | The answer of the model as a contribution to the verdict. |
| `reasons.ts` | The sentences the module says, and nothing else. |
| `../../core/issueKey.ts` | The ticket a pull request is about, found in its title, its branch or its description. |

## The order of the pipeline

```
resolveRepository()        the spelling of the repository, resolved once
readPullRequest()          the title names the ticket, the head commit is the commit
        │
        ▼
Promise.all(…)             one batch: diffstat, diff, commits, tree, issue, comments, links
        │
        ├─► the deterministic pass   test evidence, mixed intent
        │
        ▼
readConfluencePage()       the page the links name — it can only be read after them
        │
        ▼
the claim                  the burst of pushes must not spend a credit on every push
auditDiff()                the cache first, then the model
        │
        ▼
the gate                   NEEDS_FIX, READY_FOR_LEAD, or nothing at all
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
  of the ticket are still checked.

## The gate

The gate reads the verdict, and it is the only thing that writes a status.

| The verdict says | The pipeline writes |
|---|---|
| A deterministic check failed with a blocking finding | `NEEDS_FIX` |
| Every deterministic check answered, and nothing held it back | `READY_FOR_LEAD` |
| Anything else — a check that could not tell | **nothing** |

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
  costs nothing.

## What is written, and what is not

| What | When | Where |
|---|---|---|
| The state of the pull request | Only when the gate decided something | `pr:{repoUuid}:{prId}:state` |
| The changed paths | Whenever the list of the changes is the whole list | `pr:{repoUuid}:{prId}:files` |
| The entry in the index of open pull requests | On every event | `openpr:{repoUuid}:{prId}` |

The changed paths are written even when the check held nothing: the Watch
module reads them, and a pull request that is watched needs to know what it
changed. They are written only when the diffstat is **the whole list** — a
part of the list is not the list, and writing it would tell the Watch module
that the pull request changed fewer files than it did.

The index of open pull requests is written by the trigger only. A panel that
renders is not an event, and an event is the only thing that may write it.

The findings of the audit are **not** in the state: the state holds the
failures that hold the pull request. The answer of the model is in the audit
cache, under the hash of the diff and the digest of the context, and the
panel reads it from there.

## The model, and what holds it back

The model is asked **once** per question, and the question is answered by
the cache when the cache has it.

| The claim says | What happens | What a person reads |
|---|---|---|
| `claimed` | The model is asked | — |
| `already-audited` | The answer is in the cache, so the model is not asked | — |
| `held` | The run is held back: a check of this pull request just ran | "another check of this pull request just ran, so nothing was sent to the model" |
| `unavailable` | The store could not be read | "the app could not read what it remembers, so nothing was sent to the model" |

The burst of pushes holds the **model** back, and only the model: the
deterministic checks run whatever the claim says, because they cost nothing
and they are the ones that may hold a pull request.

A claim is released by the run that **took** it. A run that answered from the
cache took no claim, so it releases none: the claim of a run that is still
asking the model belongs to that run, and releasing it would let a second run
start while the first one is still going.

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
| The decision page could not be read | "Couldn't check this one — the decision page could not be read." |
| The burst of pushes held the run back | "Couldn't check this one — another check of this pull request just ran, so nothing was sent to the model." |
| The store could not be read | "Couldn't check this one — the app could not read what it remembers, so nothing was sent to the model." |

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
hold one.

The **UUID is unwrapped once**, at the boundary of the handler: the store
rejects the `{...}` form, and the reads of the repository take it either way.

## What the tests hold

| Test | What it holds |
|---|---|
| `onPullRequest.test.ts` | The guard stops the app's own event; the check runs; a second run of the same change spends nothing; a burst of pushes holds the model back; a model that is not enabled writes nothing. |
| `pipeline.test.ts` | The gate: a failed check holds, an answered check clears, a check that could not tell writes nothing, a ticket that is not there and a ticket that could not be read are named. The claim: a run that took it releases it, and a run that answered from the cache leaves the claim of another run alone. |
| `../../core/issueKey.test.ts` | The ticket is found in the title, in the branch and in the description, and a key inside a longer word is not a key. |

The clients are stood in for in these tests and used for real in their own;
the store and the reasoning layer are used as they are, because the cache,
the claim and the cooldown are what the tests are about.
