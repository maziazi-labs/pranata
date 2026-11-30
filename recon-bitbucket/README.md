# Pranata Day-0 recon probe, Bitbucket half

A separate, throwaway Forge app that measures the Bitbucket side of the
Atlassian platform on a development workspace before the product is built on
it. It exists for the Day-0 recon issue and answers its questions with
evidence rather than assumptions:

- what context a Bitbucket pull request panel receives
- whether the app can read a pull request through the Bitbucket API under the
  `read:pullrequest:bitbucket` scope
- whether `requestTeamworkGraph()` answers, as the current user, from a panel
  that is installed into a Bitbucket workspace only
- how `bitbucket:mergeCheck` behaves under `forge tunnel`, and how long a check
  may run
- what the real payload of one pull request event looks like
- whether a Rovo agent works from an app that is installed into Bitbucket only

The recon is split in two apps because the platform rejects a manifest that
declares Bitbucket scopes together with site scopes ("Workspace scopes can not
be used with site scopes", `forge lint`, 2026-11-30). This is the **Bitbucket
half**. The site half (Jira, Confluence, Teamwork Graph and the LLM probe) is
the separate app in [`../recon`](../recon/README.md). Each Forge app bundles
only its own directory, so neither imports from the other.

It is **not** product code. Nothing in `src/` imports it, it has its own
`manifest.yml` and `package.json`, and it must never be installed outside a
development workspace.

## What can be checked without a login

`forge lint` and `forge deploy` refuse to run until the CLI is logged in, but
both start with the same manifest processor that ships inside the CLI.
`scripts/validate-manifest.mjs` calls that processor directly, so the
manifest's syntax can be checked first:

```bash
node recon-bitbucket/scripts/validate-manifest.mjs
```

The script prints a JSON report and exits non-zero unless all three hold:

1. the manifest is valid, which includes every `handler:` resolving to a file;
2. every declared scope is one the CLI knows, and the report says which of them are Teamwork Graph scopes;
3. each of three deliberately broken copies of the manifest is rejected, and rejected for its own stated reason.

The script needs only a Node that can load the CLI's packages; it has been run
on v26.13.1. Set `FORGE_CLI_ROOT` if the `forge` on `PATH` is not the install
to check against.

This proves manifest syntax only. It does not bundle code, does not run the
source-level rules of `forge lint` (the scope-family rule among them), and
does not contact Atlassian.

The probe's own logic is checked by the repository's usual commands, because
`recon-bitbucket/src` is included in them:

```bash
npm run typecheck   # includes tsc -p recon-bitbucket/tsconfig.json
npm run lint
npm test            # includes recon-bitbucket/src/**/*.test.ts
```

## Live runbook

Everything below needs a logged-in CLI (`forge login`) and a development
Bitbucket workspace. Run the `forge` commands from this directory, under a
Node the installed CLI accepts: CLI 15.1.0 requires
`^22.23.4 || ^24.22.1 || >=26.12.1` and says so when it refuses. Have ready: a
repository in that workspace (a shared team workspace, not a personal one)
with an open pull request.

Record only what you observe. A step that fails is a result; write down its
exact message. No figure for this half is recorded in this README yet: each
one below is to be recorded.

### 1. Install dependencies and lint

```bash
npm ci              # installs exactly what package-lock.json pins, for the Forge bundler
forge lint
```

Record whether `forge lint` accepts this manifest. The question it answers is
whether the two graph scopes (`read:graph:issue:jira`,
`read:graph:team:atlassian`) may be declared next to
`read:pullrequest:bitbucket`: the offline validator does not run that rule.

### 2. Deploy and install into Bitbucket

```bash
forge deploy -e development
forge install --product bitbucket --site https://bitbucket.org/<workspace> -e development
```

Record the consent screen: which scopes are listed, and who may approve them.

### 3. Enable the merge check

The check does nothing until it is enabled twice:

1. As **workspace admin**: Workspace settings → **Custom merge checks** →
   enable the feature.
2. As **repository admin**: Repository settings → **Custom merge checks** →
   enable **Pranata Recon Probe**.

Record whether **Required** is offered on this workspace's plan or only
**Recommended**. A Recommended check is informational: it is shown on the pull
request but does not block the merge.

### 4. The pull request panel

Open the pull request and its **Pranata Recon** panel. Each button prints the
raw answer of what it called, or the error as text.

| Button | What to record |
| --- | --- |
| Show panel context | The whole context. The documented context of this module carries `pullRequest.id`, `repository.uuid` (wrapped in `{}`) and `location`, and the documented `FullContext` carries a `workspaceId`. Record which of these are really there, whether the workspace, repository slug and pull request id fields were prefilled, and whether the context carries a site id (it is expected to carry a workspace id instead) or an account id. |
| Read this pull request as the app | Record `status`, `elapsedMs`, `chars`, `contentType`, `kind`, `keys` and the start of `sample`. A `403` may mean the declared scope does not cover the read. This is the first REST answer of this half **under a Bitbucket-only installation**. |
| Read the pull request diff as the app · Read the pull request diffstat as the app | The published OpenAPI spec documents both endpoints as a **302 redirect** to a repository-level endpoint, whose answers are a paginated object for the diffstat and a raw `text/plain` diff for the diff. The probe therefore records the shape that actually arrives rather than a shape it expected: `status`, `elapsedMs`, `chars`, `contentType`, `kind` (`array`, `object`, `text`, `scalar` or `empty`), `keys` (for a list, the union of the keys of the first five entries inspected), `entries` and `entriesFrom` (which list the count came from), `envelopeKeys` (the top-level keys of the object that carried the list), `envelopeNumbers` (the numbers that envelope carries — the total, the page size and the page number, when it has them), `envelopeHasNext` (whether it links to a next page), `entryKeys` (the key set of each entry inspected, one list per entry) and a `sample` of the structure. Record `kind` and `contentType` first: they say what the endpoint really answered. Then record the field names in `keys` exactly — the plan needs to know which fields a client reads — and compare the `entryKeys` lists to see which fields one entry lacks, which is how a binary file shows up. `entries` counts the entries the body carries: for a paginated body that is one page, so read the total from `envelopeNumbers` as well. The patch itself is not kept: a long value is counted, and a raw diff keeps its header lines only, with the count of the content lines it dropped. |
| Query Teamwork Graph as me | Type the numeric id of a Jira issue to run the direct query, and a site id if the context carries none. The probe runs two queries and reports each one: `direct` is the documented object fetch, and `assignedWorkItems` is the relationship query over the signed-in user's work items. For each, record `stage`, `siteIdSource`, `status`, `graphErrors`, `error` and the first lines of `sample`. A `200` that carries an `errors` array is a failure, and so is a `200` whose object is `null`; each is reported under its own `error.name`, never as `ok`. |

A `403` on the two diff buttons may mean the scope does not cover the read
after the redirect: the spec lists the pull request level endpoints under
`read:pullrequest:bitbucket` and the repository level endpoints they redirect
to under `read:repository:bitbucket`, and this app declares only the first.
A `302` that is reported as the status means the redirect was not followed.

This app declares no Jira scope, so it cannot turn an issue key into the
numeric issue id the direct query needs. That is why the panel asks for the
number itself, and reports `InvalidInput` for the direct query when there is
none. The site half resolves a key; see its README.

### 5. Exercise the merge check

Start a tunnel in this directory:

```bash
forge tunnel
```

Then, on the pull request, in the panel's **Merge check configuration** section:

- Turn **Block the merge** on and press **Store custom delay** (the field
  starts at `0`). The check now answers `success: false` at once. Attempt the
  merge. Record what Bitbucket shows and whether the merge is prevented.
- Turn the switch off and press **Store 5000**. Push a commit to the source
  branch. The tunnel log shows the invocation and the message it returned,
  including `trigger=on-code-pushed` and whether `repositoryUuidWrapped` is
  `true`.
- Repeat with **Store 10000**, **Store 15000**, **Store 20000** and **Store
  24000**. Record the largest delay for which the check's own message still
  appears, and what is shown instead beyond it. The probe never sleeps past 24
  seconds. The panel refuses a custom delay that is blank, not a whole number,
  or above 24000, and says so instead of storing it.
- To return the check to answering at once, type `0` as the custom delay and
  store it with the switch off. Leave it that way when finished.

The manifest declares no `timeoutSeconds` on the merge check function: `forge
lint` rejected one when it was tried (2026-11-30), so the check runs for the
platform's own default. How long that is, is to be recorded by the sweep.

**Show merge check configuration** prints what is stored at any time.

### 6. Capture a pull request event

Create a new pull request in the repository, then press **Show captured pull
request event** on the panel. Record `receivedAt` and the `payload`: whether
`selfGenerated` is present, whether `repository.uuid` arrives wrapped in curly
braces, and the top-level keys. One key is overwritten; nothing accumulates.
The trigger stores an event only when the app is deployed or the tunnel is
running, so nothing is captured before then.

### 7. Rovo

Open Rovo where it is available to this workspace's users, and the agent
selector. Which surface lists the agents of an app that is installed into
Bitbucket only is itself to be recorded.

- If **Pranata Recon Bitbucket** is listed as an agent, ask it to call the
  recon ping action. Record the answer word for word.
- If it is not listed, record that. The `rovo:agent` reference page describes
  the module as EAP and asks for enrolment.

### 8. Tear down

```bash
forge uninstall
```

The probe stores two KVS keys (`recon:mergeCheckConfig`,
`recon:lastPrEvent`), which disappear with the app.

## Who can call what

Nothing in this app can spend credits: it does not depend on `@forge/llm` or
on `@forge/sql`, and no function calls anything but Bitbucket, the Teamwork
Graph and the key-value store.

Each Forge function has its own entry file under `src/handlers/`.
`src/handlers/imports.test.ts` reads the manifest, follows the probe's own
imports from each module's entry file, and fails if the code behind the merge
check or the event capture imports anything but `@forge/kvs`, if the code
behind the pull request panel imports anything but `@forge/api`, `@forge/kvs`
and `@forge/resolver`, or if the code behind the ping action reaches any
`@forge/*` package. That is a statement about the probe's own code:
`@forge/kvs` itself depends on `@forge/api`, so the merge check's bundle does
contain the API client.

The merge check reads one key-value store key, sleeps, and calls no API. It
reports every problem in its message instead of throwing, because Bitbucket
treats an exception inside a check as a failed check.

The panel can change the merge check configuration and read the newest pull
request event. That is acceptable for a throwaway on a development workspace
and must not be carried into product code.

CI type-checks `recon-bitbucket/src` against the repository's own
`node_modules`, which is why `recon-bitbucket/package.json` repeats the root
dependencies: keep the two in step. `npm ci` in this directory is needed only
for the Forge bundler.

## Layout

```
recon-bitbucket/
├── manifest.yml                   separate Forge app: the Bitbucket half
├── package.json                   @forge/* packages and react only, same versions as ../recon
├── package-lock.json
├── tsconfig.json                  extends the root config
├── scripts/validate-manifest.mjs  offline manifest validation
└── src/
    ├── handlers/                  an entry file per function, plus imports.test.ts
    ├── core/                      pure TypeScript, no @forge/* imports, unit-tested
    ├── backend/
    │   ├── resolver.ts            the panel's definitions
    │   ├── bitbucket.ts           the pull request, diff and diffstat reads as the app
    │   ├── twg.ts                 Teamwork Graph calls as the current user
    │   ├── mergeCheck.ts          the bitbucket:mergeCheck handler
    │   ├── prEvent.ts             trigger handler
    │   ├── actions.ts             the Rovo ping action
    │   ├── keys.ts                the two KVS keys
    │   └── probeInput.ts          what the page may send
    └── frontend/index.tsx         UI Kit page: the pull request panel
```
