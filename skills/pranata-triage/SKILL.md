---
name: pranata-triage
description: Use this skill when a bug has to be traced to the pull request that caused it — use the probable-cause lookup of the Pranata pull request app over MCP to name the merged pull requests that touched the same files, carry the trail envelope pranata:trail:v1 of the likely cause into the description of the Jira bug so the attribution of the site app can run, and report the likely cause and its author to the person.
---

# Pranata Triage

Find the pull request that probably caused a bug, and make the attribution of
the bug **actually run** — without a person copying things by hand between
two apps that cannot see each other.

**The shape of the product.** Pranata is two Atlassian Forge apps, and the
platform refuses an app that holds both a pull request scope and a site scope.
The **pull request app** records the ownership of the merged pull requests it
sees; the **site app** reads Jira and keeps its own attribution table. They
share **nothing but a piece of text a person carries**: the **trail**, the
envelope `pranata:trail:v1`.

**The tools are read-only.** The one tool of this skill reads the ownership
table of the pull request app. It never writes, never runs a model, never
spends a credit. The writing in this skill — the trail into the description
of the bug — is yours.

## The endpoints and the tools

| Tool | Endpoint | What it answers |
| --- | --- | --- |
| `find-probable-cause` | the **pull request** app — `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` | which merged pull requests touched the same files |
| `compile-pr-brief` | the **site** app — `https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` | the brief of a ticket, when the triage is about a ticket that is being worked on |

An app installed from source gets **other ids** — they are generated when the
app is created — so read the endpoints from the manifests
(`apps/site/manifest.yml`, `apps/bitbucket/manifest.yml`) when the ids above
are not yours. There is **no shared address**.

In **Rovo Dev** the tools carry the tag of their app
(`pranabkt:find-probable-cause`); in a plain MCP client they appear under
their own names.

## Before you start

1. **The tools are switched on.** An administrator opens *Apps → Sites →
   Connected apps → the app → Tools* and switches them on.
2. **The client is connected and the person is signed in.** The endpoint
   speaks OAuth 2.1 with PKCE; the scopes are the ones the endpoint lists in
   its own discovery document at
   `https://mcp.atlassian.com/.well-known/oauth-protected-resource/forge/<app id>`.
3. **The tool reads the pull request as the caller.** A caller who may not
   read the pull request gets `forbidden`, and the answer never says whether
   the pull request is there.

## Step 1 — Name the files the bug is about

Read the bug ticket and write down, plainly:

- the **files** the report names (a path, or a fragment of one), and
- the **modules** the report names — for a path, the first two directories of
  the path, or the only one it has.

These are the scope of the attribution: the site app looks the pull requests
up by the files the report names, by the files of the trail, and by the
modules around them. A report that names neither a file nor a module is
attributed to nothing — the app says so in its log rather than guessing.

## Step 2 — Ask which merged pull requests touched those files

`find-probable-cause` answers with the merged pull requests that touched the
**same files** as the pull request you name. It takes the pull request as the
starting point — the lookup is driven by the files that pull request changed
and by the modules around them — so name the pull request that touched the
area of the bug:

```json
{ "repoUuid": "{5b10ac8d-…}", "prId": 45, "detailLevel": "full" }
```

- `repoUuid` (string, **required**) — the UUID of the Bitbucket repository.
  A wrapped UUID (`{uuid}`) is unwrapped at the boundary.
- `prId` (integer, **required**) — the number of the pull request.
- `detailLevel` (`'compact' | 'full'`, optional) — the default is `compact`.
- `filePath` (string, optional) — the one file to narrow the answer to; every
  changed file when it is left out.

The answer:

```json
{ "ok": true, "tool": "find-probable-cause", "data": {
  "paths": ["src/data/ownershipRepo.ts"],
  "candidates": [
    { "prKey": "{repoUuid}:45", "authorId": "5b10ac8d82e05b22cc7d4ef5",
      "reviewerId": null, "jiraKeys": ["PROJ-114"], "mergedAt": "2026-11-30T…",
      "summary": "fix(trace): the trail reaches the attribution" }
  ],
  "candidateCount": 1,
  "degraded": []
} }
```

- `paths` — the files the lookup was about.
- `candidates` — the pull requests that touched them, at most five in the
  compact answer; `candidateCount` always carries the total.
- `degraded` — what the tool could not tell.

**An empty list is not a failure.** It is an answer with no candidate: the
ownership table of the pull request app holds nothing for those files. Say
that, and do not present it as a clearance of the bug.

The failures are objects, not exceptions: `invalid_input` (the request names
no pull request, or `detailLevel` is not one of the two), `forbidden` (the
caller may not read the pull request), `permission_unverified` (the
permission check itself could not be carried out — this is not a refusal),
`store_unreadable` (the database could not be read — retry), and
`run_failed` (the app fell over).

### Choose the likely cause

Rank the candidates by what they carry, and say why you chose:

- the **files** they touched, against the files the report names;
- the **tickets** they carried (`jiraKeys`) — a candidate that carried the
  ticket of the bug is the first one;
- when they **landed** (`mergedAt`) — the later one is the likelier cause of a
  regression;
- their **summary** — what the change was for.

If two candidates fit equally well, say that they do and list both. A guess
that is presented as a guess is honest; a guess that is presented as an
answer is not.

## Step 3 — Carry the trail into the bug ticket

The attribution of the site app runs off the **trail** of the merged pull
request: the envelope `pranata:trail:v1`. The pull request app writes it as
a comment on the merged pull request — the comment that opens with
**"The trail of this pull request."**, and that carries the envelope inside
a fenced block:

```markdown
<!-- pranata:trail:v1 pr={repoUuid}:45 author=5b10ac8d82e05b22cc7d4ef5 jira=PROJ-114 merged=2026-11-30T10:12:00.000Z -->
## The trail of the pull request

**Title:** fix(trace): the trail reaches the attribution

**Files:**

- `src/data/ownershipRepo.ts`
- `src/core/traceEnvelope.ts`

<!-- /pranata:trail -->
```

**Copy that block verbatim** into the description of the Jira bug. The
identity of the envelope is two HTML comments, and a rendered comment hides
them: without the fence — and without the HTML comments themselves — the
block carries no identity, and the app that reads Jira does not know which
pull request to look at. So take the block **from the fenced code block**,
not from the rendered text.

What the trail carries, and what the reader needs:

- `pr` — the pull request, as `{repoUuid}:{prId}`; without it, the envelope
  is not read at all;
- `merged` — when the pull request landed, as an ISO 8601 timestamp;
- `author`, `approver`, `jira` — the account that wrote it, the account that
  approved it, the tickets it carried;
- the body — the title and the files it changed.

**The trail has to be in the description of the ticket when the ticket is
created.** The trigger of the site app runs on the creation of a Jira issue,
and it reads the description of that issue. A ticket created without the
trail is attributed to nothing — the app says `unknown`, never a guess — and
no later edit of the description triggers it again. So: create the bug with
the trail in the description, or create it in a draft and paste the trail
before it is filed.

**Do not retype the trail.** Write it yourself and you will write a
half-envelope, and a half-written envelope is read as nothing at all — not as
something else. The bug is then attributed to nobody, and nothing says why.

## Step 4 — What the attribution does, and what the panel shows

The attribution of the site app is **not** an MCP tool: it runs in the
trigger and writes into the app's own database. The **Bug Trace panel** of
the Jira issue is where the app answers a person — it shows the modules the
report names, the likely owner of the bug, their live workload (read from
Teamwork Graph as the person who is looking, with an honest fallback to Jira
REST), and the **Assign** button. The page names a pull request **only when this
app traced the bug to one**, out of its own database: it reads no pull
request of the pull request app.

**You never press the Assign button.** The assignment is made by a person,
with the permissions of the person who pressed it. The same holds for every
other write in Atlassian: the agent may stage the trail, the person decides.

If you cannot see the panel, say what you know instead: the likely cause, its
author, the files it touched and the tickets it carried. Say plainly that
the attribution itself was not read.

## Step 5 — Report

- the **bug**: its key, the files and the modules the report names;
- the **likely cause**: the pull request (`prKey`), its title, its author,
  when it landed, and the files it changed;
- the **others**: the candidates that did not win, and the reason they lost
  (the tickets they carried, the date, the files);
- the **state**: whether the trail was carried into the ticket, and what the
  attribution said — or that it was not read;
- the **unread**: whatever you could not read, named as `unknown`.

## The rules you never break

- **Never invent a cause.** A candidate you did not read is not a cause. An
  empty answer is an answer, never a clearance.
- **Never attribute a bug to a pull request nobody traced.** The trail is the
  only way the site app learns which pull request to look at; without it the
  answer is `unknown`.
- **Never press a button that writes.** Assigning a bug, merging a pull
  request, changing a ticket — those are the decisions of people.
- **Never widen the app.** The trail travels by hand because the platform
  refuses an app that holds both families of scope; that is a fact of the
  platform, not a gap to fix with a new scope.
