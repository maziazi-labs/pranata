# The KVS contract

`src/data/kvsStore.ts` is the only place in `src/` that talks to `@forge/kvs`.
This file is the contract it keeps, in the repository rather than in a plan
document, so a reviewer can check a caller against it without leaving the
pull request.

The design rules and the reasons behind them are in the module header; this
file is the reference: the keys, the shapes, the scopes and what a caller
sees when the store cannot answer.

## The keys

| Key | Value | Lifetime |
|---|---|---|
| `pr:{repoUuid}:{prId}:state` | `{ status, commitSha, decidedAt, failures[], assigneeHint }` | Deleted when the pull request is fulfilled or rejected |
| `pr:{repoUuid}:{prId}:files` | `string[]` — the filtered changed paths | Same |
| `pr:{repoUuid}:{prId}:lastLlmRunAt` | `{ id, at, diffHash, contextDigest }` — the last run | Same |
| `pr:{repoUuid}:{prId}:claim` | `{ id, at, diffHash, contextDigest }` — the claim on the next run | Released when the run ends |
| `openpr:{repoUuid}:{prId}` | `{ repoUuid, prId, updatedAt }` — one entry per open pull request | 30 days |
| `audit:{diffHash}:{contextDigest}` | `{ value, writtenAt }` — the validated verdict and the moment it was reached | 7 days |
| `guide:{diffHash}` | `{ value, writtenAt }` — the validated reading guide | 7 days |

`repoUuid` is stored **unwrapped**: Forge storage rejects the `{...}` form, so
`unwrapUuid` runs once, at the boundary, and every key builder applies it
again only because it has to be safe on its own.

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

## The scopes

A write needs a scope, and only two things hold one:

- `eventScope(payload)` — for an event handler. The payload has to be a pull
  request event: an `eventType` of `avi:bitbucket:…:pullrequest`, a
  repository with a UUID and a pull request with a number. The payload of the
  merge check is refused, so the merge check cannot write.
- `actionScope(request)` — for a person who pressed a button. The request has
  to carry `payload.actionId`, `payload.actionToken` or `payload.actionVerb`.
  Which of them the platform delivers has not been measured against a live
  install.

The scopes are handed out by this module and kept in a private registry, so a
scope that was written by hand is refused at runtime — the compiler cannot
tell an event handler from a resolver. A panel that renders holds neither
scope and may only read.

## The model run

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
same context were answered **and** that answer is still in the cache. A run
that failed leaves no answer, so the next run is allowed once the cooldown
has passed.

## What a caller sees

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

## What is bounded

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

## The cleanup

When a pull request is fulfilled or rejected, every key under
`pr:{repoUuid}:{prId}:` goes — including a key this module did not write —
and the pull request is dropped from the open index. The result names the
keys that were deleted, the keys that could not be deleted, the keys that
were still there when the cleanup looked again, and whether the listing was
the whole truth.

An install without the query API can only see the keys this module writes,
so `listingComplete` is `false` there and a key another part of the app
wrote under the same prefix may have survived unseen.
