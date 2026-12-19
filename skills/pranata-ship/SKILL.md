---
name: pranata-ship
description: Use this skill when a pull request is being prepared against a Jira ticket and Pranata is installed — compile the ticket into the acceptance-criteria envelope over MCP, audit the local diff against the acceptance criteria, the Confluence architecture rules and the out-of-scope items, carry the envelope into the pull request description, then read the clearance of the check and fix what holds the pull request until it is READY_FOR_LEAD.
---

# Pranata Ship

Prepare a pull request against a Jira ticket, with the contract of the ticket
carried from one app to the other by an agent instead of by a person.

**The shape of the product.** Pranata is two Atlassian Forge apps, and the
platform does not let one app hold a pull request scope and a site scope at
the same time. The **site app** reads Jira and compiles a ticket into the
**brief** — the envelope `pranata:brief:v1`. The **pull request app** reads
Bitbucket and audits the diff against whatever brief it finds in the pull
request description. The two apps share **nothing but that piece of text**:
there is no cross-app storage, and no shared scope.

**The tools are read-only.** Every tool below answers with what the app has
already decided. None of them writes, none of them runs a model, and none of
them spends a credit. The writing in this skill — the envelope into the
description, the fix in the diff — is yours.

## The endpoints and the tools

| Tool | Endpoint | What it answers |
| --- | --- | --- |
| `compile-pr-brief` | the **site** app — `https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` | the brief of a Jira ticket, as the envelope the panel copies |
| `get-pr-clearance` | the **pull request** app — `https://mcp.atlassian.com/forge/11d23f12-7b9b-4676-8b64-932039de18c7` | what the check decided, and what is still uncovered |
| `get-reading-guide` | the same | in which order to read the pull request |
| `find-probable-cause` | the same | which merged pull requests probably caused a bug |

An app installed from source gets **other ids** — they are generated when the
app is created — so read the endpoints from the manifests
(`apps/site/manifest.yml`, `apps/bitbucket/manifest.yml`) when the ids below
are not yours. There is **no shared address**: a client pointed at one app's
endpoint gets that app's tools and only those.

In **Rovo Dev** the tools carry the tag of their app, so they appear as
`pranata:compile-pr-brief` and `pranabkt:get-pr-clearance`. In a plain MCP
client they appear under their own names, as in the table above.

## Before you start

1. **The tools are switched on.** They are off by default: an administrator
   opens *Apps → Sites → Connected apps → the app → Tools* and switches them
   on. A client that cannot reach a tool is usually this.
2. **The client is connected and the person is signed in.** The endpoint
   speaks OAuth 2.1 with PKCE; the client runs the flow against Atlassian and
   the person signs in as a user of the site. The scopes are the ones the
   endpoint itself lists in the discovery document at
   `https://mcp.atlassian.com/.well-known/oauth-protected-resource/forge/<app id>`
   — not the scopes of the app's manifest.
3. **The app is installed on the site.** The site app needs the consent of
   the person: without it, every read of a ticket answers `forbidden`.

## Step 1 — Compile the brief

Call `compile-pr-brief` with the key of the ticket:

```json
{ "issueKey": "PROJ-114", "detailLevel": "full" }
```

- `issueKey` (string, **required**) — the key of the ticket, such as
  `PROJ-114`.
- `detailLevel` (`'compact' | 'full'`, optional) — how much of the answer to
  give. The default is `compact`. A value that is neither is an
  `invalid_input` failure, never a silent default.

The answer, on success:

```json
{ "ok": true, "tool": "compile-pr-brief", "data": {
  "outcome": "compiled", "reason": "…", "issueKey": "PROJ-114",
  "digest": "9f2c1a7b4d10", "envelope": "<!-- pranata:brief:v1 … -->",
  "criteriaCount": 3, "rulesCount": 2, "outOfScopeCount": 1,
  "degraded": [],
  "criteria": ["…"], "rules": [{ "title": "…", "text": "…" }], "outOfScope": ["…"]
} }
```

- `outcome` — `compiled`, `empty` (the ticket carries no acceptance criteria,
  so there is nothing to audit against and `envelope` is `null`) or `unknown`
  (the ticket could not be read; `envelope` is `null` and the reason says
  so).
- `envelope` — the text to carry into the pull request description, **byte for
  byte** as the panel of the ticket copies it. This is the whole point of the
  tool: the pull request app reads that text and nothing else. It carries the
  criteria, one `## Architecture Rules (<page>)` section per rule, the
  `## Out of Scope` items when the ticket names any, and the
  `## Historical Bug Risk` section — the history of the files the site app
  attributed bugs to — which the pull request app weighs when it ranks the
  diff.
- `outOfScopeCount` — how many out-of-scope items the envelope carries. They
  are part of the contract the check hashes: the audit is cached under a
  digest over the criteria, the rules and the out-of-scope items together, so
  a change to any of the three is a different question.
- `digest` — twelve hexadecimal characters: the digest of the acceptance
  criteria alone. It tells two briefs apart, and it is kept as the brief the
  pull request was opened with. The audit is cached under a different
  digest, one taken over the criteria, the rules and the out-of-scope items
  together. Do not write it by hand.
- `criteria`, `rules`, `outOfScope` — one by one, in the `full` answer only.
  `rules` carry the **Confluence page** each rule is written on, as `title`.
- `degraded` — what the compiler could not read (the comments, the links, the
  page), one entry each. A degradation is reported, never hidden.

The failures are objects, not exceptions:

| Code | What it means | What to do |
| --- | --- | --- |
| `invalid_input` | the request names no ticket, or `detailLevel` is not one of the two | fix the request; the hint names the format |
| `forbidden` | the caller may not see the ticket: no permission on it, **or** no consent for the app | the app must be granted access on behalf of that person; one sentence covers both causes, so the answer never says whether the ticket is there |
| `run_failed` | the app fell over | retry later; report it as `unknown`, never as an empty brief |

## Step 2 — Audit the local diff yourself

The tools do not audit anything: they read what the app already decided. The
audit of the diff is **yours**, and it happens here, before the push.

Read the local diff (the working tree, `git diff` against the base branch)
and hold it against the four things the brief carries:

1. **The acceptance criteria** (`criteria`, in the `full` answer). Every
   criterion is a promise the diff has to keep. For each one, name the file
   and the change that keeps it, or say plainly that the diff does not answer
   it — that is a **gap**, and the pull request app will say the same.
2. **The architecture rules** (`rules`, each with the Confluence page it is
   written on). A diff that contradicts a written rule is a gap too. Quote the
   rule and name the page when you report it — a finding that names a rule
   has to name the page the rule lives on.
3. **The out-of-scope items** (`outOfScope`). They are part of the question
   the check asks — the model reads them so that it does not report an
   out-of-scope criterion as uncovered — but the answer of the audit has no
   field for an out-of-scope violation, so nothing will tell you that the
   diff broke them. Honour them yourself: the diff must not do what the
   ticket says is out of scope.
4. **The historical bug risk** — the risk that this change touches code that
   a past bug came from. The pull request app answers the **code** half of
   that question: `find-probable-cause` names the merged pull requests that
   touched the same files, with the author, the tickets they carried and
   when they landed. The **bug** half is the site app's own attribution: when
   it attributes a bug it counts the bugs the files carried before and writes
   that count down. The count reaches you through the brief: the
   `## Historical Bug Risk` section of the envelope names the files with
   `bugs=N`, and the pull request app weighs it when it ranks the files of
   the diff. The site's own ranking of the **candidates** does not weigh it —
   that ranking is the model's, with recency as its fallback. Where the
   section is missing, read the bugs where the bugs are — the Jira issues
   that name those files — and say plainly when you could not read them.
   Never guess that a file is clean because nothing was found: an empty
   answer is an answer, not a clearance.

If the brief could not be compiled (`outcome` is `empty` or `unknown`), stop
and say so. A pull request that carries no contract is audited against
nothing, and the app says `unknown` rather than passing it.

## Step 3 — Carry the envelope into the pull request description

Take the `envelope` string **verbatim** and put it in the description of the
pull request. Do not reword it, do not renumber the items, do not strip the
HTML comments: the header is what a reader (and the parser) needs.

```markdown
<!-- pranata:brief:v1 issue=PROJ-114 digest=9f2c1a7b4d10 compiled=2026-12-14T09:31:00.000Z -->
## Acceptance Criteria (PROJ-114)

- [ ] [AC-1] The timestamps must use the user's timezone

## Architecture Rules (ADR-014 Storage)

- [RULE-1] Every write goes through the statement builder

## Out of Scope

- The currency of the invoice is not part of this ticket

## Historical Bug Risk

- `src/billing/invoice.ts` | bugs=2 | last=2026-11-30

<!-- /pranata:brief -->
```

The two last sections are there when the ticket names what is out of scope,
and when the site app could read the history of the files. Every rule gets
its own `## Architecture Rules (<page>)` heading. Take the envelope
**verbatim** — do not rebuild it out of this example.

The write is yours — the tools never write. In Bitbucket it is the
description field of the pull request; the client you are running in may
reach it through its own write access.

Two facts about the format that are worth keeping:

- **The envelope is the contract, and it is written to be read by a human.**
  The header is an HTML comment, so it does not show up in the rendered
  description; the body is plain Markdown with a checklist a reviewer can
  tick. Leave both.
- **A hand-written section works too.** A description that carries a plain
  `## Acceptance Criteria` section and no envelope is read as a contract as
  well — it carries no digest, but hand-written `## Architecture Rules
  (<page>)` and `## Out of Scope` sections are read as well, so the envelope
  is still the better contract: it is the one that carries the digest, and
  the one the history of the files rides in. Prefer the envelope.

The pull request app runs the check when a pull request is opened **and** when
it is pushed to. A change to the description alone is not a push: when the
verdict you read is older than the envelope you just staged, push again — or
ask a person to press **Run check** in the panel.

## Step 4 — Read the verdict

Call `get-pr-clearance`:

```json
{ "repoUuid": "{5b10ac8d-…}", "prId": 45, "detailLevel": "full" }
```

- `repoUuid` (string, **required**) — the UUID of the Bitbucket repository.
  A wrapped UUID (`{uuid}`) is unwrapped at the boundary, so both forms are
  read.
- `prId` (integer, **required**) — the number of the pull request. A digit
  string is read as a number.
- `detailLevel` (`'compact' | 'full'`, optional) — the default is `compact`.
- `filePath` (string, optional) — the one file to narrow the answer to; every
  file when it is left out.

The answer:

```json
{ "ok": true, "tool": "get-pr-clearance", "data": {
  "outcome": "fail", "badge": "…", "status": "NEEDS_FIX", "reason": "…",
  "findings": ["…"], "findingCount": 2,
  "gaps": [{ "message": "…", "files": ["src/…"] }], "gapCount": 1,
  "artifact": { "ref": "…", "commitSha": "…", "decidedAt": "…" },
  "degraded": []
} }
```

- `outcome` — `pass`, `fail`, `unknown` or `skipped`. **`unknown` and
  `skipped` are not passes**: they say the check did not happen, and they
  never block a merge.
- `status` — where the pull request stands: `READY_FOR_LEAD`, `NEEDS_FIX`,
  `CHECKED_WITH_GAPS`, `RETURNED_FOR_FIX`, `OUTDATED_WITH_MAIN` or `MERGED`.
  **`READY_FOR_LEAD` is the state you are working towards.**
- `findings` — the things to fix, at most five in the compact answer;
  `findingCount` always carries the total.
- `gaps` — the acceptance criteria the diff does not answer, and the written
  decisions the diff contradicts, read out of the cached verdict of the last
  model run. A gap about an acceptance criterion names **no file** (the model
  did not point at one) and a `filePath` filter drops it; a gap about a
  contradiction names the files that contradict the decision and survives the
  filter. `gapCount` always carries the total.
- `artifact` — where the verdict was read from: the key of the state, the
  commit it was reached at and when.
- `degraded` — what the tool could not tell.

The failures:

| Code | What it means | What to do |
| --- | --- | --- |
| `not_checked` | the app has not checked this pull request | the check runs when the pull request is opened or pushed to; a person may also press **Run check** in the Bitbucket panel. Wait, then ask again |
| `store_unreadable` | the store or the database could not be read | retry — the hint says so |
| `forbidden` | the caller may not read this pull request | the tool reads the pull request **as the caller**; the caller has to be able to read it |
| `permission_unverified` | the permission check itself could not be carried out | this is not a refusal: nothing was learned about what the caller may read. Retry |
| `invalid_input` | the request names no pull request, or `detailLevel` is not one of the two | fix the request |
| `run_failed` | the app fell over | retry; report it as unknown |

When the cached answer of the last model run is gone, the tool does not
fail: the verdict stands, the gaps are empty, and `degraded` carries the
reason.

## Step 5 — Fix what holds the pull request

Work through the findings and the gaps, in that order:

1. **A finding** names the files it is about. Fix the diff, not the report.
2. **A gap about an acceptance criterion** names no file: the criterion is
   the contract, so find the change that keeps it yourself, or say that the
   diff does not answer it.
3. **A gap about a contradiction** names the files that contradict the
   written decision. The decision stands — fix the diff.
4. **Push**, and read `get-pr-clearance` again. The check answers again on
   the next push, and the verdict you read is the one of the commit it names
   in `artifact.commitSha`.

Stop when `status` is `READY_FOR_LEAD`.

### The reading guide

`get-reading-guide` takes the same arguments as `get-pr-clearance` and
answers `summary`, `entries` (`path`, `lookFor`, `question`), `entryCount`,
`droppedPaths`, `source` and `degraded`.

**Know this before you call it:** the guide cache is written by the Decide
module, by the *Generate reading guide* button of the Lead modal. Until that
button has been pressed for this diff, the tool does **not** fail: it builds
the order itself out of the risk order of the changed files and answers with
`source: 'deterministic-fallback'` and a `degraded` entry that says the
model was not asked. The `cache_missing` failure comes only when the app
knows no changed file at all. Use the guide when it is there, and never
present the deterministic order as the reading order the model wrote.

## Step 6 — Report

Say, in this order:

- the ticket, the digest of the criteria, and the counts (criteria, rules,
  out of scope) — the digest is what tells two briefs apart;
- the audit you made yourself: which criterion each change keeps, and which
  gap is still open;
- the verdict: `outcome`, `status`, the findings that are still open, and
  what could not be read (`degraded`);
- the residual risk: the parts of the diff you could not check, and the
  history you could not read.

## The rules you never break

- **Never invent.** A criterion, a rule, a file, a finding, a number you did
  not read. An unread thing is `unknown`, and `unknown` is said out loud.
- **Never report a metric you did not measure.** No latency, no saving, no
  count you did not read from an answer.
- **Never merge, never approve, never assign.** The merge gate is the app's
  own, and it blocks a merge only while a deterministic check is holding it.
  Merging is a person's decision, made in the pull request.
- **Never widen the app.** These tools need no new scope, and no manifest
  change. If your task seems to need one, it needs another design.
- **Never paste a broken envelope.** A half-written envelope is read as
  nothing at all — not as something else — so the audit falls back to
  nothing. Copy the whole block.
