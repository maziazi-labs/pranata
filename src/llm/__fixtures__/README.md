# Fixtures

The answers the reasoning layer is tested against. They are read by the test
files only: nothing in `src/llm/` imports them, so the Forge bundler never
reaches them.

## What these are, and what they are not

**These fixtures are hand-written in the shape the platform's own types
describe — they are not a recording of a live call.** The `@forge/llm`
package's `ChatResponse` type says the answer arrives as
`choices[0].message.tool_calls[0].function.arguments`, and the
`ToolCall` type says the arguments are an object; every model API on the
wire sends them as a JSON string, so both are represented here.

A live **tool-calling** call has not been made from this app yet: the
Day-0 recon measured a plain `chat()` call on the dev site (2,423 input and
124 output tokens, 0.02547 credits — `docs/09-RECON-BASELINE.md` §3b row 4),
but not a call that asks the model to fill a tool. Until one is made, the
shape of the tool call is the documented one, not a measured one, and the
client is written to accept both forms.

## `audit-answer.json`

The arguments of a `submit_pr_audit` tool call for the demo ticket
`PROJ-114` and the demo diff: one acceptance criterion is covered, two are
not, the diff does not mix intents, and it contradicts nothing.

## `audit-answer-hallucinated.json`

The same answer with two files it should not have: one in the covered
criterion, one in a contradiction. Neither file is in the diff. This is what
the grounding gate is for.

## `audit-answer-malformed.json`

An answer whose shape the parser cannot read: the `mixedIntent` object has no
`reason`, and one of the file lists holds a number instead of a path. The
parser refuses the whole answer rather than repairing it.

## `chat-response.json`

The platform's answer around `audit-answer.json`: one choice, one tool call,
the arguments as an object.

## `chat-response-string-arguments.json`

The same answer with the arguments as the JSON string every model API sends.

## `chat-response-without-tool-call.json`

An answer in prose: no tool call at all. A model that did not fill the tool
has not answered, and the client says so.

## `chat-response-wrong-tool.json`

An answer that calls `submit_bug_ranking` instead of `submit_pr_audit`. The
tool was forced, so this is what the client does when the model fills the
wrong one: the answer is not the answer that was asked for.

## `chat-response-truncated.json`

An answer that ran out of room: `finish_reason` is `length` and the arguments
are half a JSON object. The cut-off answer is not read as a shape that cannot
be read — it is reported as an answer that was cut off, so the reason a person
reads says what actually happened.

## `chat-response-max-tokens.json`

The same cut-off answer under the other name the model APIs use for it:
`finish_reason` is `max_tokens`. Both are read as a cut-off, because the app
does not know which of the two the platform sends.

**The `finish_reason` vocabulary is not a measured one.** The one live value on
record (`docs/09-RECON-BASELINE.md` §3b row 4) is `end_turn`; the values used
here — `tool_calls`, `stop`, `length`, `max_tokens` — are the ones the
platform's types allow and the ones the model APIs use. A live tool-calling
call is still owed, and it is the call that settles the vocabulary.
