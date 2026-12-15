# The Rovo surfaces of Pranata

This folder holds the two Rovo surfaces of the app:

- the **Chat agent** (`agent.ts`) — the surface a developer asks *"what did
  the check find in this pull request?"* from inside Atlassian's chat, and the
  answer they get;
- the **MCP tools** (`mcpTools.ts`) — the three tools another agent may call
  over `rovo:mcp`, and the answer each of them gives.

Both are **readers**. They answer with the verdict the Bitbucket pull request
panel already shows, and neither decides anything of its own: neither
approves, merges, assigns nor sends a pull request back.

- `agent.ts` — the agent itself (the logic and the handler).
- `agent.test.ts` — the unit tests, under `vitest`, with `@forge/kvs`,
  `@forge/sql`, `@forge/llm` and the check pipeline mocked at the module
  boundary.
- `mcpTools.ts` — the three MCP tools (the envelope, the request reader and
  the handlers).
- `mcpTools.test.ts` — the unit tests of the tools, under `vitest`, with
  `@forge/kvs`, `@forge/sql` and `@forge/llm` mocked at the module boundary.

The rest of this file is the Chat agent. **The MCP tools are below**, under
[The MCP tools](#the-mcp-tools).

## The exported API

`src/rovo/agent.ts` exports:

| Export | What it is |
| --- | --- |
| `MUTATING_ACTIONS` | The closed set of the actions the agent refuses to carry out: `approve`, `merge`, `assign`, `send-back`, `split`. |
| `MutatingAction` | One of the actions of that set. |
| `AnswerSource` | Where an answer came from: `cache` or `none`. |
| `AgentRequest` | The request as it was read: `pr`, `question`, `confirmed`, `mutation`, `workspace`. |
| `AgentAnswer` | The answer: `answer`, `outcome`, `status`, `failures`, `pr`, `source`, `files`, `jiraKeys`, `confluenceTitles`, `degradations`, `panel`. |
| `REASON_AGENT_NO_TARGET` | The sentence said when the request named no pull request. |
| `REASON_AGENT_REFUSED` | The sentence said when the person may not read the pull request. |
| `REASON_AGENT_UNVERIFIED` | The sentence said when the app could not check whether the person may read the pull request. |
| `REASON_AGENT_NOT_CHECKED` | The sentence said when nobody has checked the pull request yet. |
| `REASON_AGENT_FAILED` | The sentence said when the app could not answer at all. |
| `readAgentRequest(input)` | Reads the request tolerantly and returns an `AgentRequest`. Never throws. |
| `answerAgent(input)` | Answers the request and returns an `AgentAnswer`. Never throws. |
| `handler(input)` | The handler of the Rovo action. Returns the readable answer as a string. Never throws. |

`handler` is the one the manifest points at.

## What the agent answers

### On a cache hit

The store already holds the verdict of the check, so **the check is not run**:
no `@forge/llm` call, no token, no model. The answer is built by the panel's
own reader (`readPrState`) and the panel's own rules (`toPanelView`), so it is
the same verdict the Bitbucket panel shows — the badge, the headline, the
things to fix and the status.

The grounding (the files, the ticket keys and the Confluence page titles) is
read out of the **cached verdict of the last model run** of that pull request,
through the store's own readers (`readLastLlmRun`, `readAuditCache`) and the
reasoning layer's own parser (`cachedAuditParser`). Every path, key and title
the answer names is one that was read; nothing is invented.

### On a cache miss

Nobody has checked the pull request. The action the agent calls is a **read**
(`actionVerb: GET`): it reads the app's own cache and nothing else, and a
read may not run the check — a run spends a credit and writes down what the
check found. So the answer is the panel's own "not checked" answer, with the
place where the check is run beside it (`REASON_AGENT_NOT_CHECKED`), and the
outcome is `unknown`. The check is run from the pull request panel, where a
person presses the button and the app holds a scope for the press.

Whatever the agent could not tell is reported as a degradation (`unknown` or
`skipped`), and an `unknown` degradation makes the outcome `unknown` — a
thing that could not be told is never a pass.

### On a person who may not read the pull request

Before anything is read, the platform is asked **as the person** whether that
person may read the pull request (`readAccessOf()`, which runs
`canReadPullRequest()` — an `asUser()` read, on purpose). The app holds the
site's own read permission, so a read made as the app would answer "yes" to
everybody and guard nothing.

A person who may not read the pull request is refused with one sentence
(`REASON_AGENT_REFUSED`), and the sentence names neither the pull request nor
the cause: a pull request that comes back 403 and one that comes back 404 are
one refusal, because an answer that named the cause would tell the caller
whether a pull request they cannot see exists. When the check itself could
not be carried out, the answer is `REASON_AGENT_UNVERIFIED` — a platform that
did not answer has said nothing about this person's permission.

The question is asked **under the address of the site**: the platform answers
a repository under its workspace and its slug and never under the repository
alone, so the agent asks with the workspace the context of the platform names.
An address the platform does not know is not a verdict about the person — a
read under it comes back 404 whatever the person's permissions are — so the
answer there is `REASON_AGENT_UNVERIFIED` as well, never a refusal.

### On a failure

Nothing here throws; every failure is an answer that says so:

| Failure | What the agent answers |
| --- | --- |
| The request names no pull request | `REASON_AGENT_NO_TARGET` — the outcome is `unknown`. |
| The store could not be read | The panel's own `unknown` view for that read, with the outcome `unknown`. |
| The person may not read the pull request | `REASON_AGENT_REFUSED` — the outcome is `unknown`, and the pull request is not read at all. |
| The app could not check the access | `REASON_AGENT_UNVERIFIED` — the outcome is `unknown`, and the pull request is not read at all. |
| Nobody has checked the pull request | The panel's own "not checked" answer, with `REASON_AGENT_NOT_CHECKED` — the outcome is `unknown`. |
| The app fell over | `REASON_AGENT_FAILED` — the outcome is `unknown`. |

### On a request to change something

A request that asks for a state-mutating action is refused **before anything
is read**. The refusal is a sentence a person reads, and it says that nothing
was done:

- without an explicit confirmation — *"Nothing was done — approving this pull
  request needs an explicit confirmation, and this request carried none."*
- with one — *"Nothing was done — approving this pull request is a person's
  decision in the pull request itself, even when you confirm it here."* The
  verdict is read and shown anyway, because that is what the person needs to
  make the decision themselves.

The set of phrases is closed on purpose: *"what does the merge commit
change?"* is a question, not a request to merge, and a refusal that fired on
it would be worse than no refusal at all.

## The manifest

Two modules were added to `manifest.yml`, and nothing else in the file
changed:

```yaml
  function:
    - key: pranata-rovo-agent
      handler: rovo/agent.handler

  action:
    - key: pranata-rovo-action
      function: pranata-rovo-agent
      actionVerb: GET
      name: Pranata Check
      description: …
      inputs:
        repoUuid: { title: Repository UUID, type: string, required: true }
        prId: { title: Pull request id, type: integer, required: true }

  rovo:agent:
    - key: pranata-rovo-agent-definition
      name: Pranata Check
      description: ...
      prompt: ...
      actions:
        - pranata-rovo-action
```

The `actions` list names the **action** key (`pranata-rovo-action`), not the
function key: the platform's processor resolves an action of the agent to the
action module a caller may invoke. `repoUuid` and `prId` are **required**
inputs of every Bitbucket action, so a call that leaves one of them out is
not a call the platform makes.

The `rovo:agent` module carries the instructions the agent follows: it reads
the verdict of the Check module, it grounds every file, ticket and page in
what the app read, it reports `unknown` when something could not be told, and
it **never** approves, merges or assigns — every state-mutating action is a
person's decision in the pull request itself, and an explicit confirmation is
required for anything of that kind.

## What could not be verified

These are the parts of the Rovo contract that are **not** documented in the
SDK and were **not** measured on a live install. They are written down here
rather than guessed at in the code:

1. **The shape of the payload a Rovo action receives.** The tutorial of the
   platform shows an action handler receiving a payload and a context, but the
   field names are not in `@forge/*`. The agent therefore reads the request
   *tolerantly*: the input may be an object, an object under `payload`, a JSON
   string of either, or a plain sentence; the pull request may be named by the
   platform context, by the payload, or by the words of the request ("audit PR
   #45"). Every field is optional, and a request that names nothing is
   answered with `unknown` instead of an exception.
2. **The shape of the answer a Rovo action is expected to return.** The
   tutorial shows a plain string being returned, so `handler` returns the
   readable sentence (`answer.answer`). Whether the platform expects a
   string, an object or a `{result: …}` envelope was not confirmed against a
   live install; the structured `AgentAnswer` is available one call away
   (`answerAgent`) for a caller that wants the verdict rather than the
   sentence.
3. **How a Rovo action is marked inside the payload.** The action scope the
   store hands out needs a marker, and the field that carries it is not
   documented. The consequence of the agent no longer running the check is
   that the marker is no longer needed: the agent reads, and a read writes
   nothing, so it takes no scope at all.
4. **`action:` modules versus `function` modules.** The `rovo:agent` schema in
   `@forge/manifest` declares `actions` as "the key for an action extension in
   your descriptor / manifest". The manifest therefore declares an `action:`
   module (`pranata-rovo-action`) that points at the `function` module
   (`pranata-rovo-agent`), and the `actions` list of the agent names the
   **action** key. The same shape is used for the MCP server below: a
   `rovo:mcp` module's `tools` list names `action:` module keys, not
   `function:` keys. Whether the platform expects anything else here was not
   verified against a live install.
5. **The `rovo:agent` module was not deployed.** No `forge` command was run
   for this change (the task forbids it), so the manifest was not linted,
   installed or exercised on the platform. The manifest was validated against
   the schema shipped in `@forge/manifest` instead.

---

# The MCP tools

`src/rovo/mcpTools.ts` holds **three** outcome-oriented tools, exposed as one
`rovo:mcp` server (`pranata-mcp-server`). Each tool answers one question that
the app has **already answered for itself**, in a shape that fits in a prompt.

The rules, in one place:

- **The tools read. They never write, never run a model and never spend a
  credit.** Every answer comes out of the store the check wrote (the state of
  the pull request, the cached verdict of the last model run, the cached
  reading guide) or out of the app's own ownership table.
- **The panel is the truth about the verdict.** The outcome, the badge and
  the headline are the panel's own (`toPanelView`), never a second
  implementation of the rules.
- **The default answer is small.** A compact answer holds at most five
  findings, five gaps, five reading-guide entries and five candidates, one
  sentence of reason and one artifact reference. It never holds a raw diff:
  the diff is the thing the caller already has.
- **The caller can ask for more.** `detailLevel: 'full'` returns every item
  instead of five, and `filePath` narrows the answer to one file. The counts
  always carry the total of the list, so a caller can tell that a list was
  capped.
- **A failure is an object, not an exception.** Every handler returns a JSON
  string that holds either an answer or an error with a code, a sentence and
  — where one exists — the format a caller may pass to recover. **A handler
  never throws.**

## The three tools

| Tool | Question it answers | Read from |
| --- | --- | --- |
| `get-pr-clearance` | What did the check decide about this pull request, and what is still uncovered? | the state the check wrote, plus the cached verdict of the last model run |
| `get-reading-guide` | In which order should this pull request be read? | the cached reading guide of the last model run |
| `find-probable-cause` | Which merged pull requests probably caused this bug? | the app's own ownership table (Trace module) |

## The request every tool takes

The request is read **tolerantly** — the platform does not document the shape
of the payload a Rovo action receives, so the input may be an object, an
object under `payload`, or a JSON string of either, and every field may be
missing.

| Field | Type | Required | What it is |
| --- | --- | --- | --- |
| `repoUuid` | string | yes | The UUID of the Bitbucket repository. A wrapped UUID (`{uuid}`) is unwrapped at the boundary. |
| `prId` | integer | yes | The number of the pull request. A digit string is read as a number. |
| `detailLevel` | `'compact' \| 'full'` | no | How much of the answer to give. The default is `compact`. A value that is neither is an `invalid_input` failure, never a silent default. |
| `filePath` | string | no | The one file to narrow the answer to. Every file when it is left out. |

A request that names no pull request is an `invalid_input` failure.

## The answer every tool gives

Every answer is the same envelope:

```ts
{ "ok": true, "tool": "get-pr-clearance", "data": { … } }
{ "ok": false, "tool": "get-pr-clearance", "error": { "code": "…", "message": "…", "expected": "…" } }
```

- `ok` — whether the tool answered.
- `tool` — the name of the tool that answered.
- `data` — the answer (on a success).
- `error.code` — one of the five codes below.
- `error.message` — one sentence, in the app's own voice.
- `error.expected` — the format hint: what a caller may pass to recover.

### `get-pr-clearance`

```ts
{
  outcome: 'pass' | 'fail' | 'unknown' | 'skipped';
  badge: string;
  status: PullRequestStatus | null;
  reason: string;              // one sentence — the panel's own headline
  findings: string[];          // at most five in the compact answer
  findingCount: number;        // the total, whatever the answer holds
  gaps: { message: string; files: string[] }[];
  gapCount: number;            // the total, whatever the answer holds
  artifact: { ref: string; commitSha: string | null; decidedAt: string | null } | null;
  degraded: Degradation[];
}
```

`findings` are the things to fix — the panel's own `failures`. `gaps` are the
acceptance criteria the diff does not answer and the written decisions the
diff contradicts, read out of the **cached verdict of the last model run**. A
cached verdict that is no longer there is **not** a failure: the verdict of
the check still stands and the gaps become a `degraded` entry.

A gap about an acceptance criterion names **no file** (the model did not point
at one), so a `filePath` filter drops it. A gap about a contradiction names
the files that contradict the decision, and survives the filter.

### `get-reading-guide`

```ts
{
  summary: string;
  entries: { path: string; lookFor: string; question: string }[];
  entryCount: number;          // the total, whatever the answer holds
  droppedPaths: string[];
  degraded: Degradation[];
}
```

`filePath` keeps only the entry whose path matches (paths are compared with
the core's own `normalizePath`). The guide cache is written by the **Decide**
module's guide run (`runReadingGuide` in `src/modules/decide/readingGuide.ts`).

### `find-probable-cause`

```ts
{
  paths: string[];
  candidates: {
    prKey: string; authorId: string; reviewerId: string | null;
    jiraKeys: string[]; mergedAt: string; summary: string;
  }[];
  candidateCount: number;       // the total, whatever the answer holds
  degraded: Degradation[];
}
```

The lookup is the app's own bug-attribution lookup: the files the pull request
changed, and the modules around them, are looked for in the ownership table.
**No candidate is not a failure** — it is an answer with an empty list.

## The error codes

| Code | When it happens |
| --- | --- |
| `invalid_input` | The request does not name a pull request, or `detailLevel` is not one of the two. |
| `not_checked` | The app has not checked this pull request. |
| `cache_missing` | The answer is not in the cache. |
| `store_unreadable` | The store or the database could not be read. |
| `run_failed` | Something fell over that was not planned for. |

The `expected` hint names the recovery where one exists: for a missing guide
it says *"the reading guide is built by the Decide module; it is not cached
for this diff yet"*.

## The compact budget

A compact answer holds **at most five** findings, **five** gaps, **five**
reading-guide entries and **five** candidates, **one sentence** of reason and
**one artifact reference**. It holds **no raw diff**. `findingCount`,
`gapCount`, `entryCount` and `candidateCount` always carry the total, so a
caller can tell that a list was capped.

## The manifest

Seven modules were added to `manifest.yml`, and nothing else in the file
changed: three `function` modules (the handlers), three `action` modules (one
per tool) and one `rovo:mcp` module.

```yaml
  function:
    - key: pranata-mcp-clearance
      handler: rovo/mcpTools.getPrClearance
    - key: pranata-mcp-guide
      handler: rovo/mcpTools.getReadingGuide
    - key: pranata-mcp-cause
      handler: rovo/mcpTools.findProbableCause

  action:
    - key: get-pr-clearance
      function: pranata-mcp-clearance
      actionVerb: GET
      name: Get PR clearance
      description: …
      inputs: { repoUuid, prId, detailLevel, filePath }
    - key: get-reading-guide
      function: pranata-mcp-guide
      actionVerb: GET
      name: Get reading guide
      description: …
      inputs: { repoUuid, prId, detailLevel, filePath }
    - key: find-probable-cause
      function: pranata-mcp-cause
      actionVerb: GET
      name: Find probable cause
      description: …
      inputs: { repoUuid, prId, detailLevel, filePath }

  rovo:mcp:
    - key: pranata-mcp-server
      name: Pranata Check
      tools:
        - get-pr-clearance
        - get-reading-guide
        - find-probable-cause
```

The `tools` list names the **`action`** module keys, not the function keys:
the platform's processor resolves a tool to the action a caller may invoke,
and it refuses a function key (`references undefined action module with key
'…'`). No function carries a `timeoutSeconds`: the platform's own linter
allows a custom timeout only on a function a `consumer` or a
`scheduledTrigger` references, so a `timeoutSeconds` on a function an action
references is an error at any value.

### The descriptions as they appear in the manifest

Each description carries the six components — purpose, when to call,
limitations, parameters, expected output and an example — in at most 255
characters:

`get-pr-clearance` (254 characters):

> Purpose: Check verdict of a PR. When to call: asked what to fix or if it may merge. Limits: read-only, no diff, no model. Params: repoUuid, prId, detailLevel compact|full, filePath. Output: JSON {outcome, badge, reason, findings, gaps}. Example: prId=45.

`get-reading-guide` (230 characters):

> Purpose: reading guide of a PR. When to call: asked what to read before a review. Limits: read-only, no diff, no model. Params: repoUuid, prId, detailLevel compact|full, filePath. Output: JSON {summary, entries}. Example: prId=45.

`find-probable-cause` (243 characters):

> Purpose: merged PRs that probably caused a bug. When to call: asked what caused a regression. Limits: read-only, no diff, no model. Params: repoUuid, prId, detailLevel compact|full, filePath. Output: JSON {paths, candidates}. Example: prId=45.

## The honest gaps

These are the parts of the MCP contract that are **not** documented in the
SDK and were **not** measured on a live install:

1. **These tools read the app's own state.** They never write, never run a
   model and never spend a credit. A tool that had to ask the model would
   cost a credit, so a tool answers `cache_missing` instead of asking.
2. **`get-reading-guide` answers `cache_missing` until something calls
   `runReadingGuide`.** The guide cache is written by the Decide module's
   guide run, and nothing in the app calls that run yet, so until a Decide
   surface does, this tool has nothing to read. This is the app's state, not
   a bug in the tool.
3. **The Rovo action contract is not documented.** The shape of the payload
   a Rovo action receives and the shape of the answer it expects back are
   not in `@forge/*`. The request is therefore read tolerantly (an object, an
   object under `payload`, or a JSON string of either) and the answer is a
   JSON string, because the tutorial shows a string being returned. The
   structured result is available one call away (`prClearanceResult`,
   `readingGuideResult`, `probableCauseResult`) for a caller that wants the
   object rather than the text.
4. **The `rovo:mcp` module was not deployed.** No `forge` command was run
   for this change, so the manifest was not linted, installed or exercised on
   the platform. It was validated against the schema shipped in
   `@forge/manifest` instead. The two errors that remain in that validation —
   the function keys `pranata-check-on-pull-request` and
   `pranata-trace-on-rejected` are longer than 23 characters — are
   **pre-existing** and are fixed by PR #69; this change introduces none.
