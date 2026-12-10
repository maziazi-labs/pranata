# The Rovo surfaces of the site app

This folder holds the **MCP tool** of the app (`mcpTools.ts`) — the one tool
another agent may call over `rovo:mcp`, and the answer it gives.

It is a **reader**. It answers with the brief the Jira panel already shows,
and it decides nothing of its own: it never compiles a pull request, never
approves one and never writes anything back to Jira.

- `mcpTools.ts` — the tool (the envelope, the request reader and the
  handler).
- `mcpTools.test.ts` — the unit tests of the tool, under `vitest`, with the
  compiler mocked at the module boundary.

The pull request app of Pranata has Rovo surfaces of its own; they are
documented in `apps/bitbucket/src/rovo/README.md`. The two apps share
nothing but the core, and each `rovo:mcp` server belongs to the app that
holds the scope it reads.

## The exported API

`src/rovo/mcpTools.ts` exports:

| Export | What it is |
| --- | --- |
| `McpToolErrorCode` | The codes a failure may carry: `invalid_input`, `forbidden`, `run_failed`. |
| `McpToolError` | What went wrong: `code`, `message`, and — where one exists — `expected`. |
| `McpToolSuccess` | An answer: `ok`, `tool`, `data`. |
| `McpToolFailure` | A failure: `ok`, `tool`, `error`. |
| `McpToolResult` | What a tool returns: an answer or a failure, never an exception. |
| `McpDetailLevel` | How much of the answer the caller wants: `compact` or `full`. |
| `McpRequest` | The request as it was read: `issueKey`, `detailLevel`. |
| `McpRequestRead` | The request, or the failure that stands in for it. |
| `BriefData` | What the tool answers about a ticket. |
| `REASON_MCP_NO_TARGET` | The sentence said when the request named no ticket. |
| `EXPECTED_MCP_TARGET` | The format said when the request named no ticket. |
| `REASON_MCP_BAD_DETAIL_LEVEL` | The sentence said when the detail level is not one of the two. |
| `EXPECTED_MCP_DETAIL_LEVEL` | The format said when the detail level is not one of the two. |
| `REASON_MCP_FORBIDDEN` | The sentence said when the caller may not see the ticket. |
| `REASON_MCP_ACCESS_UNKNOWN` | The sentence said when the access to the ticket could not be checked. |
| `readMcpRequest(input)` | Reads the request tolerantly and returns an `McpRequestRead`. Never throws. |
| `compilePrBriefResult(input)` | Answers what the brief of a ticket is and returns an `McpToolResult`. Never throws. |
| `briefDataOf(answer, detailLevel)` | Shapes what the compiler found into the answer of the tool. |
| `compilePrBrief(input)` | The handler of the Rovo action. Returns the answer as a JSON string. Never throws. |

`compilePrBrief` is the one the manifest points at.

## The rules, in one place

- **The tool reads. It never writes, never runs a model and never spends a
  credit.** It calls the compiler the panel calls
  (`src/modules/brief/briefCompiler.ts`), and there is no second
  implementation of the rules of the brief.
- **The envelope is the same text.** What the panel copies is what the tool
  returns, byte for byte, because the pull request app reads that text and
  nothing else — the envelope is the only channel between the two apps.
- **The default answer is small.** A compact answer carries the outcome, the
  ticket, the digest of the criteria, the envelope and what could not be
  read. A caller that asks for `detailLevel: 'full'` gets the sections the
  compact answer leaves out: the criteria, the rules and the out-of-scope
  items, one by one.
- **A failure is an object, not an exception.** Every handler returns a JSON
  string that holds either an answer or a failure with a code, a sentence
  and the format a caller may pass to recover. A handler never throws.
- **A brief that could not be compiled is never an empty brief.** A ticket
  that could not be read answers `unknown` with the reason and no envelope
  at all.
- **The tool reads only after the caller passed the access check.** The
  ticket is asked for as the caller (`canReadJiraIssue` in
  `apps/site/src/api/jira.ts`), and the compiler is called only when the
  check passed. A caller that may not see the ticket gets a `forbidden`
  failure, and the ticket is never read.

## The tool

| Tool | Question it answers | Read from |
| --- | --- | --- |
| `compile-pr-brief` | What are the acceptance criteria, the architecture rules and the out-of-scope items of this ticket? | the ticket, its comments, its remote links and the Confluence page those links name |

## The request the tool takes

The request is read **tolerantly** — the platform does not document the shape
of the payload a Rovo action receives, so the input may be an object, an
object under `payload`, or a JSON string of either, and every field may be
missing.

| Field | Type | Required | What it is |
| --- | --- | --- | --- |
| `issueKey` | string | yes | The key of the Jira ticket, such as `PROJ-114`. A key that is empty or longer than 64 characters names no ticket. |
| `detailLevel` | `'compact' \| 'full'` | no | How much of the answer to give. The default is `compact`. A value that is neither of the two is an `invalid_input` failure, never a silent default. An empty field (`null`) is read as *"not asked for"*, so the other place may still name the level — and a level that is empty in the last place that could name one is a failure. |

A request that names no ticket is an `invalid_input` failure.

## The answer the tool gives

Every answer is the same envelope:

```ts
{ "ok": true, "tool": "compile-pr-brief", "data": { … } }
{ "ok": false, "tool": "compile-pr-brief", "error": { "code": "…", "message": "…", "expected": "…" } }
```

- `ok` — whether the tool answered.
- `tool` — the name of the tool that answered.
- `data` — the answer (on a success).
- `error.code` — one of the two codes below.
- `error.message` — one sentence, in the app's own voice.
- `error.expected` — the format hint: what a caller may pass to recover.

### The data of a success

```ts
{
  outcome: 'compiled' | 'empty' | 'unknown';
  reason: string;              // one sentence — the panel's own headline
  issueKey: string;
  digest: string | null;       // the digest of the criteria, when there are any
  envelope: string | null;     // the Bridge envelope, byte for byte as the panel copies it
  criteriaCount: number;
  rulesCount: number;
  outOfScopeCount: number;
  degraded: Degradation[];
}
```

`outcome` is what the compilation found:

- `compiled` — the ticket carries acceptance criteria, and `envelope` holds
  the brief to paste into the description of a pull request.
- `empty` — the ticket carries no acceptance criteria. There is nothing to
  audit a diff against, so the panel says so instead of handing over an
  envelope that promises nothing. `envelope` is `null`.
- `unknown` — the ticket could not be read. `envelope` is `null` and the
  reason says so.

`digest` is the digest of the criteria, written into the header of the
envelope by the core's formatter (`src/core/pranataBrief.ts`), so a reader
can tell one brief from another without reading the criteria — and so the
cache key of the audit can be built from the two.

`degraded` carries what the compiler could not read — the comments, the
links, the page — one entry each. A degradation is reported, never hidden:
a ticket that could not be read at all is `unknown`, and a ticket that could
be read but whose comments could not be is `compiled` with the missing
comments named in `degraded`.

### The data of the full answer

`detailLevel: 'full'` adds the three sections the compact answer leaves
out, one by one:

```ts
{
  criteria: string[];              // the acceptance criteria, in the order they were written
  rules: { title: string; text: string }[];   // the rules, with the page each is on
  outOfScope: string[];            // what the ticket says is out of scope
}
```

The counts always carry the total of the list, so a caller can tell that a
list was left out.

## The error codes

| Code | When it happens |
| --- | --- |
| `invalid_input` | The request does not name a ticket, or `detailLevel` is not one of the two. |
| `forbidden` | The caller may not see the ticket: no permission on it, or no consent for the app. |
| `run_failed` | Something fell over that was not planned for. |

The `expected` hint names the recovery: for a request that names no ticket
it says *"issueKey is the key of a ticket, such as PROJ-114."*

## The access check

The tool asks for the ticket **as the caller** before it reads it.
`canReadJiraIssue` in `apps/site/src/api/jira.ts` asks the site for the
ticket with the caller's own permissions, and the compiler is called only
when that read passed. The app may see a ticket the caller may not, and a
tool that read it anyway would hand over what the caller is not allowed to
see.

The check has two answers:

- **The caller may not see the ticket.** The site answers 401, 403 or 404.
  The tool answers a `forbidden` failure with one sentence
  (`REASON_MCP_FORBIDDEN`) that names both causes — no permission on the
  ticket, or no consent for the app — and points at this file. One sentence
  for every cause, so the answer never says whether the ticket is there. The
  compiler is not called.
- **The check could not be carried out.** The site refuses the request, has
  a bad day, cannot be reached, or answers a body that cannot be read. The
  tool answers `unknown` with the reason (`REASON_MCP_ACCESS_UNKNOWN`), no
  envelope, no digest and no counts — the same shape a ticket that could
  not be read has. The compiler is not called.

**The consent caveat.** A read as the caller needs the app to be granted
access to the site on behalf of that caller. Without the consent the read is
refused, and the tool answers `forbidden` for every ticket — the failure
names the consent as one of its two causes, and no ticket is ever read.

## The compact budget

The compact answer stays **under 400 tokens** for a ticket with a handful of
criteria. The unit test measures it on the whole answer as it travels, with
the usual rough estimate of four characters per token. The compact answer
carries the envelope, the digest, the counts and what could not be read — it
carries **no** per-item list and **no** model output.

## The manifest

The manifest of the app carries three modules for this tool — one `function`
module (the handler), one `action` module (the tool) and one `rovo:mcp`
module:

```yaml
  function:
    - key: pranata-brief-mcp
      handler: rovo/mcpTools.compilePrBrief

  action:
    - key: compile-pr-brief
      function: pranata-brief-mcp
      actionVerb: GET
      name: Compile PR Criteria Brief
      description: …
      inputs: { issueKey, detailLevel }

  rovo:mcp:
    - key: pranata-brief-mcp-server
      name: Pranata Brief
      tools:
        - compile-pr-brief
```

The `tools` list names the **`action`** module key, not the function key:
the platform's processor resolves a tool to the action a caller may invoke,
and it refuses a function key.

### The description as it appears in the manifest

The description carries five components — purpose, when to call,
limitations, parameters and expected output — in 226 characters, and the
platform's own limit is 255:

`compile-pr-brief` (226 characters):

> Purpose: compile a ticket into the brief a pull request carries. When to call: asked to prepare a pull request. Limits: read-only, no model. Params: issueKey, detailLevel compact|full. Output: JSON {outcome, digest, envelope}.

## The honest gaps

These are the parts of the MCP contract that are **not** documented in the
SDK and were **not** measured on a live install:

1. **The Rovo action contract is not documented.** The shape of the payload
   a Rovo action receives and the shape of the answer it expects back are
   not in `@forge/*`. The request is therefore read tolerantly (an object,
   an object under `payload`, or a JSON string of either) and the answer is
   a JSON string, because the tutorial shows a string being returned. The
   structured result is available one call away (`compilePrBriefResult`) for
   a caller that wants the object rather than the text.
2. **The tool spends nothing, because it runs no model.** The compiler reads
   the ticket, its comments and the page its links name, and it writes
   nothing back. The free allowance of `@forge/llm` is **0 credits**, so a
   tool that had to ask the model would have nothing to ask with.
3. **`action:` modules versus `function` modules.** A tool may only name an
   action, so the manifest declares an `action:` module
   (`compile-pr-brief`) that points at the `function` module
   (`pranata-brief-mcp`), and the `tools` list of the MCP server names the
   **action** key. The platform's processor resolves a tool to the action a
   caller may invoke and refuses a function key — that was observed on the
   pull request app, and the same shape is used here. Whether the platform
   expects anything else was not verified against a live install of this app.
4. **The tool was not exercised on a live install.** The manifest of this app
   was linted and installed on the development site when the tool landed, but
   the tool itself was never called through an MCP client there, so what a
   client does with the answer is untested.
5. **The compact budget was measured on a fixture, not on a live ticket.**
   The 400-token bound is asserted by the unit test on a ticket with a
   handful of criteria; a ticket with a long description carries a longer
   envelope, because the envelope is the contract and is not trimmed.
