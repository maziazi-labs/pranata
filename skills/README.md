# The Pranata skills

Two open-source **agent skills** that drive Pranata from an MCP client —
Claude Code, Cursor, Rovo Dev, or anything else that can speak MCP and read
a Markdown file.

| Skill | What it is for |
| --- | --- |
| [`pranata-ship`](pranata-ship/SKILL.md) | prepare a pull request against a Jira ticket: compile the brief, audit the diff, carry the envelope into the description, fix what holds the pull request until it is `READY_FOR_LEAD` |
| [`pranata-triage`](pranata-triage/SKILL.md) | trace a bug to the pull request that caused it: name the merged pull requests that touched the same files, carry the trail into the bug ticket, report the cause and its author |

The format is the **Agent Skills** format: a `SKILL.md` with a YAML
frontmatter that names the skill and says when to use it, and a Markdown body
that says what to do. Nothing else — no scripts, no dependencies, no build
step. Copy the folders into your agent's skills directory and they work.

## What the skills talk to

The skills are written against the **four read-only MCP tools** of Pranata,
served by the **two apps** of the product — one endpoint each:

| Tool | App | Endpoint |
| --- | --- | --- |
| `compile-pr-brief` | the site app (reads Jira) | `https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` |
| `get-pr-clearance` | the pull request app (reads Bitbucket) | `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` |
| `get-reading-guide` | the pull request app | `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` |
| `find-probable-cause` | the pull request app | `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` |

An app installed from source gets **other ids** — they are generated when
the app is created — so read the endpoints from the manifests of the apps
that were installed (`apps/site/manifest.yml`, `apps/bitbucket/manifest.yml`)
when the ids above are not yours. There is **no shared address**: a client
pointed at one endpoint gets that app's tools, and only those.

In **Rovo Dev** the tools carry the tag of their app — `pranata:` for the
site app, `pranabkt:` for the pull request app — so they appear as
`pranata:compile-pr-brief` and `pranabkt:get-pr-clearance`.

## Install the skills

| Agent | Where the file goes |
| --- | --- |
| **Claude Code** | `.claude/skills/pranata-ship/SKILL.md` in the project, or `~/.claude/skills/pranata-ship/SKILL.md` for every project |
| **Cursor** | Cursor reads project rules from `.cursor/rules/` — keep the folder where your agent looks for instructions, or point the agent at the `SKILL.md`; the body is plain Markdown and reads as an instruction file anywhere |
| **VS Code** | `.github/prompts/` holds the prompt files VS Code offers as commands; the MCP configuration is `.vscode/mcp.json` (below) |
| **Rovo Dev** | the skills of the app, in the folder your workspace keeps them |

Copy the whole `skills/` folder — the two `SKILL.md` files and this README.

## Connect the client

**One step only for the person, and an administrator:** the tools are off by
default. In the Atlassian admin console, *Apps → Sites → Connected apps →
the app → Tools*, and switch the tools of the app on.

Then point the client at the two endpoints. The endpoint speaks OAuth 2.1 with
PKCE, so the client runs the flow against Atlassian and the person signs in
as a user of the site. The scopes are the ones the **endpoint** lists in its
own discovery document
(`https://mcp.atlassian.com/.well-known/oauth-protected-resource/forge/<app id>`),
not the scopes of the app's manifest.

### Claude Code

```bash
claude mcp add --transport http pranata-brief https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f
claude mcp add --transport http pranata-check https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7
```

or, in the project file `.mcp.json`:

```jsonc
{
  "mcpServers": {
    "pranata-brief": { "url": "https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f" },
    "pranata-check": { "url": "https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7" }
  }
}
```

### Cursor

The MCP settings panel of Cursor takes the same shape:

```jsonc
{
  "mcpServers": {
    "pranata-brief": { "url": "https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f" },
    "pranata-check": { "url": "https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7" }
  }
}
```

### VS Code

The file is `.vscode/mcp.json`, and the key is `servers` (not `mcpServers`),
with the transport named:

```jsonc
{
  "servers": {
    "pranata-brief": {
      "url": "https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f",
      "type": "http"
    },
    "pranata-check": {
      "url": "https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7",
      "type": "http"
    }
  }
}
```

### Any other client

A client that speaks HTTP to an MCP server can be pointed at the endpoint
directly; a client that does not can go through the bridge:

```bash
npx -y mcp-remote https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f
npx -y mcp-remote https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7
```

## What the skills do not promise

- **The tools read.** They never write, never run a model and never spend a
  credit. The envelope into the pull request description, the trail into the
  bug ticket, the fix in the diff: those are the writes, and they are yours
  or a person's.
- **`get-reading-guide` answers `cache_missing` for now.** The guide cache
  is written by the Decide module's guide run, and nothing in the app calls
  that run yet — the tool has nothing to read until a Decide surface does.
  The skill says so rather than presenting a missing guide as a reading
  order.
- **The two apps share nothing but a piece of text.** The platform refuses an
  app that holds both a pull request scope and a site scope, and there is no
  cross-app storage. That is why the brief and the trail travel by hand —
  and why the skills stage them instead of pretending a call could do it.
- **A missing check is never a pass.** `unknown` and `skipped` say that the
  check did not happen, and they never block a merge.

## The contracts the skills carry

The skills are written against the two published envelopes of the product:

- **`pranata:brief:v1`** — the brief of a ticket, compiled by the site app
  and carried into the pull request description
  (`src/core/pranataBrief.ts`);
- **`pranata:trail:v1`** — the trail of a merged pull request, carried into
  the description of the bug ticket (`src/core/traceEnvelope.ts`).

Both carry a version in their tag, because a reader that does not know the
version does not read the envelope — and a writer writes the version it knows.
