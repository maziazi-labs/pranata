# Pranata Day-0 recon probe

A separate, throwaway Forge app that measures the Atlassian platform on a
development site before the product is built on it. It exists for the Day-0
recon issue and answers its questions with evidence rather than assumptions:

- which modules the Forge CLI accepts in a manifest (`llm`, `sql`, `rovo:agent`, `rovo:mcp`, `bitbucket:mergeCheck`)
- whether Rovo is active on the site and `forge install --product jira` succeeds
- what one `@forge/llm` `chat()` call of about 2,000 tokens consumes in credits
- whether `requestTeamworkGraph()` answers when called as the current user from a UI resolver and from a Rovo action
- how `bitbucket:mergeCheck` behaves under `forge tunnel`
- whether one installation reaches Jira, Bitbucket and Confluence

It is **not** product code. Nothing in `src/` imports it, it has its own
`manifest.yml` and `package.json`, and it must never be installed outside a
development site.

## What can be checked without a login

`forge lint` and `forge deploy` refuse to run until the CLI is logged in, but
both start with the same manifest processor that ships inside the CLI.
`recon/scripts/validate-manifest.mjs` calls that processor directly, so the
manifest's syntax can be checked first:

```bash
node recon/scripts/validate-manifest.mjs
```

The script prints a JSON report and exits non-zero unless all three hold:

1. the manifest is valid;
2. every declared scope is one the CLI knows, and the report says which of them are Teamwork Graph scopes;
3. each of three deliberately broken copies of the manifest is rejected, and rejected for its own stated reason.

The script needs only a Node that can load the CLI's packages; it has been run
on v22.22.3 and v26.13.1. Set `FORGE_CLI_ROOT` if the `forge` on `PATH` is not
the install to check against.

This proves manifest syntax only. It does not bundle code, does not run the
source-level rules of `forge lint`, and does not contact Atlassian.

The probe's own logic is checked by the repository's usual commands, because
`recon/src` is included in them:

```bash
npm run typecheck   # includes tsc -p recon/tsconfig.json
npm run lint
npm test            # includes recon/src/**/*.test.ts
```

## Live runbook

Everything below needs a logged-in CLI (`forge login`) and a development site
with Jira, Confluence and Bitbucket. Run the `forge` commands from this
directory, under a Node the installed CLI accepts: CLI 15.1.0 requires
`^22.23.4 || ^24.22.1 || >=26.12.1` and says so when it refuses. Have ready: a
Jira issue key, a Confluence page id, and a Bitbucket repository (in a shared
team workspace, not a personal one) with an open pull request.

Record only what you observe. A step that fails is a result; write down its
exact message.

### 1. Register and lint

```bash
npm ci              # installs exactly what package-lock.json pins, for the Forge bundler
forge register      # writes the real app id into manifest.yml
forge lint
```

The app id is not a secret. Committing it is harmless, and so is leaving the
change unstaged.

Expected when logged in: no errors. The recon source imports `@forge/llm`, and
`@forge/lint` warns when that import exists without the `llm` module. To see
the rule fire, delete the four `llm:` lines from `manifest.yml`, run
`forge lint` again, then restore them.

### 2. Deploy and install into Jira only

```bash
forge deploy -e development
forge install --product jira --site <site>.atlassian.net
```

Record the consent screens: which scopes are listed, and whether the two graph
scopes (`read:graph:issue:jira`, `read:graph:team:atlassian`) need approval
from an organization admin or can be approved by a site admin.

### 3. Run the probes from the Jira admin page

Open Jira → Settings → the **Pranata Recon** page. The lowest panel shows the
context the page received; the panel above it shows the result of the last
probe.

| Button | What to record |
| --- | --- |
| Read Jira, Bitbucket and Confluence as the app | Fill in the issue key, `workspace/repo-slug`, pull request id and page id. Record `status` for each product. This is the cross-product answer **under a Jira-only installation**. A `403` may mean the declared scope does not cover what was asked for (Confluence page bodies are the open question); record the start of `sample` too. |
| Query Teamwork Graph as me | Fill in the issue key. Record `stage`, `siteIdSource`, `status`, `graphErrors`, `error` and the first lines of `sample`. A `200` that carries an `errors` array is a failure, and so is a `200` whose work item is `null`: the graph answers that way both when the item does not exist and when the user may not view it. Each is reported under its own `error.name` (`HttpError`, `GraphQLErrors`, `UnexpectedBody`, `NotFoundOrNoPermission`), never as `ok`. |
| LLM probe: one chat() call | Click once. Record `model`, `usage`, `pricing`, `credits`, `derivedUsd` and `elapsedMs`. Each click is one billable call. |

The LLM probe calls `list()` first, which reads model metadata, and then makes
exactly one `chat()` call. It calls the first active Haiku model unless a model
id is typed into the model field, and it refuses a model id that `list()` does
not report as active. It deliberately skips the cache lookup the product's
rule R4 requires, because measuring one real call is its purpose. `usage` is
the token count the platform reported and `credits` is that count multiplied by
the per-model rate the platform returned from `list()`. `derivedUsd` converts
those credits at the billing rates published on the Forge LLMs pricing page on
the day the probe was written; it is arithmetic, not a measurement.

To land near 2,000 input tokens, read `usage.inputTokens` from the first run,
set the prompt size to `round(promptChars × 2000 / inputTokens)`, and run once
more. Record both runs.

The authoritative credit figure is in the developer console: select the app →
**Usage and charges** → the LLM resource → **View Details**. Record it next to
the computed figure, and record the figure shown for function duration as well,
because the function is billed for the time it waits on the model.

### 4. Install into Bitbucket and exercise the merge check

```bash
forge install --product bitbucket --site https://bitbucket.org/<workspace>/
```

Then, as described in the Forge merge check tutorial:

1. As workspace admin: Workspace settings → **Custom merge checks** → enable the feature.
2. As repository admin: Repository settings → **Custom merge checks** → enable **Pranata Recon Probe**.

Record whether **Required** is offered on this workspace's plan or only
**Recommended**. A Recommended check is informational: it is shown on the pull
request but does not block the merge.

Start a tunnel in this directory:

```bash
forge tunnel
```

Then, on the pull request:

- Open the **Pranata Recon** panel. Record the context it received, and run the
  graph probe from there. This is the surface the product's own panel will use.
- With the check set to **block**, push a commit to the source branch. The
  tunnel log shows the invocation and the message it returned, including
  `trigger=on-code-pushed` and whether `repositoryUuidWrapped` is `true`.
- Attempt the merge. Record what Bitbucket shows and whether the merge is
  prevented.
- Set the check to **pass after the delay** and repeat with delays of 5000,
  10000, 15000, 20000 and 24000 ms. Record the largest delay for which the
  check's own message still appears, and what is shown instead beyond it. The
  probe never sleeps past 24 seconds, because the `forge lint` bundled with CLI
  15.1.0 lets a merge check function declare at most 25; anything cut off
  earlier than that is cut off on the Bitbucket side. The page refuses to send
  a delay that is blank or not a whole number in that range.
- Leave the check set to **pass at once** when finished.

### 5. Capture a pull request event

Create a new pull request in the repository, then press **Show newest pull
request event** on the recon page. Record `receivedAt` and the `payload`:
whether `selfGenerated` is present, whether `repository.uuid` arrives wrapped in
curly braces, and the top-level keys.

### 6. Rovo

In Jira, open **Ask Rovo** and the agent selector.

- If **Pranata Recon** is listed as an agent, ask it to call the recon ping
  action, then to look up an issue. Record both answers word for word; the
  second is where a Teamwork Graph permission error has been reported.
- If it is not listed, record that. The `rovo:agent` reference page describes
  the module as EAP and asks for enrolment.

To check the MCP surface: create a custom agent → skip to the manual step →
**Tools** → **Add tools** → **Connected apps** → **Pranata Recon** → **Recon
ping**. Publish the agent and ask it to call the tool.

### 7. Tear down

```bash
forge uninstall   # once per product the app was installed into
```

The probe stores two KVS keys (`recon:mergeCheckConfig`, `recon:lastPrEvent`),
which disappear with the app.

## Who can call what

The LLM probe is defined on the Jira admin page's own resolver function and on
nothing else. Jira shows that page to administrators only, and the pull request
panel's resolver has no `llmProbe` to call, so nobody opening a pull request
can spend credits from it. The page also hides the button there, for clarity.
Each Forge function has its own entry file under `src/handlers/`, except the
two Rovo actions, which share one. `src/handlers/imports.test.ts` reads the
manifest, follows the probe's own imports from each module's entry file, and
fails if the code behind the merge check or the event capture imports anything
but `@forge/kvs`, or if the code behind the pull request panel imports anything
but `@forge/api`, `@forge/kvs` and `@forge/resolver`. That is a statement about
the probe's own code: `@forge/kvs` itself depends on `@forge/api`, so the merge
check's bundle does contain the API client.

The pull request panel can do everything else, including changing the merge
check configuration and reading the newest pull request event. That is
acceptable for a throwaway on a development site and must not be carried into
product code.

CI type-checks `recon/src` against the repository's own `node_modules`, which
is why `recon/package.json` repeats the root dependencies: keep the two in
step. `npm ci` in this directory is needed only for the Forge bundler.

## Layout

```
recon/
├── manifest.yml                   separate Forge app
├── package.json                   @forge/* packages and react only, same versions as the root
├── package-lock.json
├── tsconfig.json                  extends the root config
├── scripts/validate-manifest.mjs  offline manifest validation
└── src/
    ├── handlers/                  an entry file per function (the two actions share one), plus imports.test.ts
    ├── core/                      pure TypeScript, no @forge/* imports, unit-tested
    ├── backend/
    │   ├── resolver.ts            probes shared by both pages
    │   ├── adminResolver.ts       shared probes plus llmProbe
    │   ├── llmProbe.ts            the one definition that spends credits
    │   ├── twg.ts                 Teamwork Graph call as the current user
    │   ├── mergeCheck.ts          the bitbucket:mergeCheck handler
    │   ├── prEvent.ts             trigger handler
    │   ├── actions.ts             Rovo action handlers
    │   ├── keys.ts                the two KVS keys
    │   └── probeInput.ts          what the page may send
    └── frontend/index.tsx         UI Kit page shared by the Jira admin page and the pull request panel
```
