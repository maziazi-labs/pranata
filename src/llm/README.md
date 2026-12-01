# The reasoning layer

The only place in `src/` that asks a model a question, and the only place that
spends credits. `docs/` is gitignored, so this file is the contract a
reviewer needs.

| File | What it holds |
|---|---|
| `schemas.ts` | The four tools the app may ask the model to fill, the shape of the audit, the parser that reads an answer, and the grounding gate |
| `prompts.ts` | The prompts, and the order their sections are sent in |
| `client.ts` | The adapter: the cache, the call, the grounding, the degradation |

## What the layer guarantees

1. **The cache is asked before anything is spent.** The answer is stored under
   the hash of the **filtered** diff and the digest of the sliced context
   (`audit:{diffHash}:{contextDigest}`), so a push that only reformats a
   lockfile is answered for free. The key is never the commit SHA.
2. **A cache that cannot be read is not a cache that holds nothing.** The
   store throws when it cannot be reached, and the caller answers `unknown`
   rather than spending a call on a blind guess. A miss is a bill, and the
   free allowance is zero credits.
3. **The answer is data, and it is checked.** Every call declares a tool and
   forces it (`tool_choice` names the function), the answer is read out of the
   tool call, and the parser refuses what it cannot read. A refused answer is
   `unknown` with a reason — never a silent pass.
4. **Nothing ungrounded is used.** The paths the model named are checked
   against the files the diff changed. A path that is not in the diff is
   dropped, and a finding whose every path was dropped goes with it.
5. **A failure is `unknown`, with a sentence a person reads.** The reasons
   are written for the panel: "Couldn't check this one — the model could not
   be reached." An `unknown` never blocks a merge and never passes as a
   check.
6. **The budget is a ceiling.** A prompt that does not fit the 2,000-token
   budget of one call is refused before it is sent, and `temperature` and
   `top_p` are never sent at all.

## What the caller gets

```ts
type LlmOutcome<T> =
  | { kind: 'answered'; value: T; model: string | null; fromCache: boolean; cached: boolean; grounding: GroundingResult | null }
  | { kind: 'unknown'; reason: string };
```

`model` is `null` when the answer came from the cache: no model was asked.
`grounding` is `null` for an answer that came from the cache — it was
grounded before it was stored.

## The models

The class of the model is a property of the job: the cheap class answers the
audit, the overlap summary and the bug ranking; the stronger one answers the
reading guide the Decide module asks for, because that is the answer a person
reads before they decide. The class is not a model id: the catalogue the
platform lists at run time is read, and the first **active** model of the
class is used, so the app follows the platform rather than a model id written
down here. Only when the catalogue cannot be read at all does the documented
id of the cheap class (`claude-haiku-4-5-20251001`) stand in.

## What is not here yet

- **The other three tools are declared, not called.** The reading guide, the
  overlap summary and the bug ranking arrive with their own rows (Decide,
  Watch, Trace), each with its own parser. The adapter takes the parser as an
  argument, so no row has to change this folder to add one.
- **The Check pipeline is not wired to this yet.** That is the next row: it
  fetches the context, packs the diff, builds the prompt and turns the answer
  into findings.
- **No live tool call has been measured.** The Day-0 recon measured a plain
  `chat()` call on the dev site, but not a call that asks the model to fill a
  tool. The fixtures in `__fixtures__/` are hand-written in the shape the
  platform's types describe, and the client accepts both forms the arguments
  arrive in (an object and a JSON string). A live tool call is still owed.

## The merge check never comes here

The merge check reads the key-value store and nothing else — no model, no
REST, no SQL. It runs on the merge path, where latency is a correctness
concern.
