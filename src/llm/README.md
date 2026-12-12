# The reasoning layer

The only place in `src/` that asks a model a question, and the only place that
spends credits. The working notes beside it in `docs/` are gitignored, so this
file is the contract a reviewer needs.

| File | What it holds |
|---|---|
| `schemas.ts` | The four tools the app may ask the model to fill, the shape of the audit, the parser that reads an answer, and the grounding gate |
| `prompts.ts` | The prompts, the order their sections are sent in, and the budget the context has to fit in |
| `client.ts` | The adapter: the call, the model, the degradation |
| `audit.ts` | The cached audit: the audit of a diff, and the read of the cache that holds it |
| `reasons.ts` | Every sentence a person reads, written down once |

Every sentence the product says is in `reasons.ts` and registered in the
naming document (`docs/08-NAMING.md` §3). A refusal is not composed at the
call site: the panel gets one of those sentences, and the cause travels
beside it as a code.

## What the layer guarantees

1. **The cache is asked before anything is spent.** The answer is stored under
   the hash of the **filtered** diff and the digest of the sliced context
   (`audit:{diffHash}:{contextDigest}`), so a push that only reformats a
   lockfile is answered for free. The key is never the commit SHA.
2. **A cache that cannot be read is not a cache that holds nothing.** The
   store throws when it cannot be reached, and the caller answers `unknown`
   rather than spending a call on a blind guess. A miss is a bill, and the
   free allowance is zero credits. A cached value the parser refuses is
   `invalid`, not a hit: the model is asked again and the answer is written
   over. The check that says what an answer is lives here, in
   `cachedAuditParser()`, and every reader of that cache uses it — the claim
   that says "already audited" and the read that answers from the cache have
   to agree, or a run may hold no claim while it asks the model for an answer
   it already has. They agree on the **clock** as well: both judge the entry
   with the clock of the run, so an entry that expires between the two reads
   cannot turn the second one into a miss.
3. **The answer is data, and it is checked.** Every call declares a tool and
   forces it (`tool_choice` names the function), the answer is read out of the
   tool call, and the parser refuses what it cannot read — a wrong shape, an
   empty sentence, a file list that holds something that is not a path. A
   refused answer is `unknown` with a reason — never a silent pass. The
   refusal carries a code, so the cause is in the logs without being a
   sentence of its own.
4. **Nothing ungrounded is used.** Three things are checked against the
   prompt: the **paths** the model named (against the files the diff changed,
   compared by the spelling rule of `src/core/pathOrder.ts`), the
   **criteria** it named (against the acceptance criteria the prompt carried)
   and the **documents** it named (against the pages the prompt carried). A
   path that is not in the diff is dropped. A criterion that is not on the
   ticket is not a criterion of this pull request and is dropped. A page that
   was never in the prompt was never read, and the contradiction goes with it.
   A criterion with nothing behind it — an empty line, a checkbox with no
   text — is not a criterion, and a page without a title is not a page a
   finding can be named against: both are out of the sets the answers are
   checked against, and a finding about one is dropped rather than reported
   against nothing.
5. **A dropped coverage does not disappear.** A covered criterion whose every
   file was taken out moves to the uncovered list with the reason written
   down: a criterion the model called covered and that nothing in the diff
   supports has to be counted as not covered. A criterion of the ticket the
   model did not mention at all is put in the uncovered list too, with a
   reason of its own. A criterion that is in both lists is one criterion.
   A mixed-intent claim whose every file was taken out is neither a finding
   nor the opposite of one — it is `couldNotTell`, and it stays that way
   through the cache.
6. **A failure is `unknown`, with a sentence a person reads.** The sentences
   are in `reasons.ts` and are registered in the naming document
   (`docs/08-NAMING.md` §3). An `unknown` never blocks a merge and never
   passes as a check. What the platform said — the status, the code, the
   trace id — travels beside the sentence for the logs, and the failure has a
   machine code of its own (`LLM_FAILURE_CODES`).
7. **The budget is a ceiling.** A request that costs more than the budget of
   one call is refused before it is sent. The budget counts **everything that
   goes into the request**: the system message, the context, and the tool
   schema. The model's own answer is capped separately, by
   `MAX_OUTPUT_TOKENS`, and the two are different numbers.
   `auditUserMessageBudget()` is what is left for the whole user message once
   the schema and the system message are counted, and `auditDiffBudget()`
   takes what the other sections cost **and the frame of the diff section**
   (`auditDiffFrame()` — the heading, the changed files, the markers, the
   note) and answers what is left for the diff text itself. The parts are
   measured as the message is sent — the other sections, the separator
   between them and the frame, joined — because measuring them apart rounds
   twice, and a diff packed to the last token of the budget is then one token
   over it. The diff section and the frame are the same layout: the section
   is the frame with the diff written into the empty line the frame holds for
   it, so the two cannot drift apart. `auditDiffRoom()` is the one the
   pipeline calls: it builds the sections around the diff and the frame of
   the diff section itself, and hands them to `auditDiffBudget()`, so that
   the room the diff is packed into is measured the way the message is sent.
8. **The text of other people is data.** The decisions, the ticket, the
   comments of the ticket and the diff are fenced between markers, and the
   system message says that what is between the markers is never an
   instruction. A closing marker inside the
   text is broken up, so the text cannot end the fence early — and the
   replacement is as long as what it replaces, so the escaping costs the
   text nothing and the diff that was measured for the room is the diff that
   is sent.
9. **A cut-off answer is paid for once, and it never looks like an answer.**
   The answer is cut off by the cap on the answer, and the same diff is asked
   about again on the next event. The cut-off is marked under a key of its own
   (`cutoff:{diffHash}:{contextDigest}`) and the marker is trusted for **one
   hour** (`CUT_OFF_MARKER_TTL_MS`): the next run says "it was cut off"
   without paying for the same cut-off answer again, and an hour later the
   question is asked again. The marker is not an answer, so it never makes a
   pull request look audited, the merge gate never reads it, and a person who
   presses "Run check" is never held back by it — the marker is for the
   events. The budget of the request is checked **before** the marker is
   read: a request that cannot be sent at all is refused whatever the marker
   says, and the marker only ever saves a call that could have been made.
10. **The "could not tell" is the gate's own.** The model cannot set it: the
   tool does not ask for it, the parser reads an answer that carries one and
   leaves it aside, and the flag is restored when a stored answer is read
   back. An answer that says the diff mixes intents **and** that it could not
   be told contradicts itself and is refused.

## What the caller gets

```ts
type LlmOutcome<T> =
  | { kind: 'answered'; value: T; model: string | null; fromCache: boolean; cached: boolean; grounding: GroundingResult | null; detail?: LlmErrorDetail }
  | { kind: 'unknown'; reason: string; code: LlmFailureCode; detail?: LlmErrorDetail };

type LlmErrorDetail = {
  status?: number;        // the status the platform answered with
  platformCode?: string;  // the code the platform answered with
  refusalCode?: string;   // the code this layer refused the answer with
  traceId?: string | null;
};
```

`model` is `null` when the answer came from the cache: no model was asked. The
counts of what the grounding gate took out are stored with the answer, so a
run that answers from the cache says the same thing about the answer as the
run that paid for it. `detail` is for the logs and never reaches the panel: it
carries what the platform said, the code the parser refused an answer with, or
what the catalogue said when the catalogue could not be read and the
documented model stood in.

## The models

The class of the model is a property of the job: the cheap class answers the
audit, the overlap summary and the bug ranking; the stronger one answers the
reading guide the Decide module asks for, because that is the answer a person
reads before they decide. The class is not a model id: the catalogue the
platform lists at run time is read, and the **cheapest active** model of the
class is used — the order the platform happens to list them in is not a rule.
Only when the catalogue cannot be read at all does the documented id of the
cheap class (`claude-haiku-4-5-20251001`) stand in.

## What is not here yet

- **The other three tools are declared, not called.** The reading guide, the
  overlap summary and the bug ranking arrive with their own rows (Decide,
  Watch, Trace), each with its own parser. The adapter takes the parser as an
  argument, so no row has to change this folder to add one.
- **The Check pipeline is wired to this now.** It calls `auditDiff()` with the
  prompt its own packer builds and the parser `cachedAuditParser()`, and it
  reads the cache on its own through `readCachedAudit()` when it holds no
  claim — a run that may not ask the model may only read what the cache
  already holds, and it judges the entry with the clock of the run, so that
  the claim and the read cannot disagree about the same entry.
- **No live tool call has been measured.** The Day-0 recon measured a plain
  `chat()` call on the dev site, but not a call that asks the model to fill a
  tool. The fixtures in `__fixtures__/` are hand-written in the shape the
  platform's types describe, and the client accepts both forms the arguments
  arrive in (an object and a JSON string). A live tool call is still owed.

## The merge check never comes here

The merge check reads the key-value store and nothing else — no model, no
REST, no SQL. It runs on the merge path, where latency is a correctness
concern.
