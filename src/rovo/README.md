# The Rovo Chat agent of Pranata

This folder holds the Rovo agent: the surface a developer asks *"what did the
check find in this pull request?"* from inside Atlassian's chat, and the
answer they get.

The agent is a **reader**. It answers with the verdict the Bitbucket pull
request panel already shows, and it never decides anything of its own: it
does not approve, does not merge, does not assign and does not send a pull
request back.

- `agent.ts` — the agent itself (the logic and the handler).
- `agent.test.ts` — the unit tests, under `vitest`, with `@forge/kvs`,
  `@forge/sql`, `@forge/llm` and the check pipeline mocked at the module
  boundary.

## The exported API

`src/rovo/agent.ts` exports:

| Export | What it is |
| --- | --- |
| `MUTATING_ACTIONS` | The closed set of the actions the agent refuses to carry out: `approve`, `merge`, `assign`, `send-back`, `split`. |
| `MutatingAction` | One of the actions of that set. |
| `AnswerSource` | Where an answer came from: `cache`, `check` or `none`. |
| `AgentRequest` | The request as it was read: `pr`, `question`, `confirmed`, `mutation`. |
| `AgentAnswer` | The answer: `answer`, `outcome`, `status`, `failures`, `pr`, `source`, `files`, `jiraKeys`, `confluenceTitles`, `degradations`, `panel`. |
| `REASON_AGENT_NO_TARGET` | The sentence said when the request named no pull request. |
| `REASON_AGENT_NO_SCOPE` | The sentence said when the request carried no action marker, so the check could not be run. |
| `REASON_AGENT_RUN_FAILED` | The sentence said when the check fell over. |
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

Nobody has checked the pull request, so the check runs — the same pipeline
the panel's button runs (`runCheck`), with the same reader, the same store and
the cooldown of the burst of pushes ignored (`bypassCooldown: true`). The
state is read again afterwards, because the run may have written it, and the
answer is what the store holds now.

The run needs a **write scope**, and the app hands out three: the scope of an
event, the scope of an action and the scope of a press. The agent takes one
only from a marker the request actually carries (a press marker, an action
marker, or a pull request event). A request that carries none gets no scope:
the agent says that it could not run the check (`REASON_AGENT_NO_SCOPE`) and
writes nothing. It never invents a marker.

Whatever the run could not tell is reported as a degradation (`unknown` or
`skipped`), and an `unknown` degradation makes the outcome `unknown` — a run
that fell over is never a pass.

### On a failure

Nothing here throws; every failure is an answer that says so:

| Failure | What the agent answers |
| --- | --- |
| The request names no pull request | `REASON_AGENT_NO_TARGET` — the outcome is `unknown`. |
| The store could not be read | The panel's own `unknown` view for that read, with the outcome `unknown`. |
| The request carries no scope | `REASON_AGENT_NO_SCOPE` — the outcome is `unknown`. |
| The check fell over | The state the pull request still has, plus `REASON_AGENT_RUN_FAILED` — the outcome is `unknown`. |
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

  rovo:agent:
    - key: pranata-rovo-agent-definition
      name: Pranata Check
      description: ...
      prompt: ...
      actions:
        - pranata-rovo-agent
```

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
   documented. The agent accepts `actionId`, `actionToken` and `actionVerb`,
   at the top of the payload or under `extension`, and takes **no** scope
   when the request carries none of them. The consequence is deliberate: on a
   cache miss, a request that is not marked cannot run the check, and says so.
4. **`action:` modules versus `function` modules.** The `rovo:agent` schema in
   `@forge/manifest` declares `actions` as "the key for an action extension in
   your descriptor / manifest", and there is no `action:` module type in that
   schema — only `function:`. This implementation therefore points the
   `actions` list at the `function` module key. Whether the platform expects
   an `action:` extension here was not verified against a live install.
5. **The `rovo:agent` module was not deployed.** No `forge` command was run
   for this change (the task forbids it), so the manifest was not linted,
   installed or exercised on the platform. The manifest was validated against
   the schema shipped in `@forge/manifest` instead.
