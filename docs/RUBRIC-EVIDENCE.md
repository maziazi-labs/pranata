# Rubric evidence — what is measured, what is not

Every row is a scenario a reviewer can run. A row is only **proven** when someone ran it and recorded what happened. **Unrun rows are not claims**: they name what the app is built to do, not what has been observed.

`Date` is when the observation was made. `—` means it has not been made yet.

## Bonus gate — Rovo, MCP, Teamwork Graph

| # | Scenario | How to run it | Passes when | State | Date |
|---|---|---|---|---|---|
| B1 | MCP client reads a verdict | Connect an MCP client (Cursor, VS Code, Claude Desktop) to the **app's own MCP endpoint** `https://mcp.atlassian.com/forge/<app id>` — the `app.id` of the installed app — after an administrator has switched its **Tools** on for the site (Apps → Sites → Connected apps → the app → Tools); the client authenticates as a user of that site and is granted the **OAuth scopes of that endpoint** — `read:me`, `read:account`, `offline_access`, `email`, `read:jira-work`, `write:jira-work`, `search:confluence`, `read:confluence-user`, `read:page:confluence`, `write:page:confluence`, `read:comment:confluence`, `write:comment:confluence`, `read:space:confluence`, `read:hierarchical-content:confluence`, `write:component:compass`, `read:component:compass`, `read:scorecard:compass`, `write:scorecard:compass`, `read:event:compass`, `read:metric:compass`, `read:all:twg` and `write:all:twg`, read from the endpoint's own discovery document — and then call `get-pr-clearance` with a repository UUID and PR id | A compact payload — outcome, badge, reason, findings, gaps — arrives, not raw JSON | built, **not observed** — on 2026-12-21 the site app's MCP endpoint was reached with `compile-pr-brief` on `KAN-1`: **HTTP 200 in 2.286 s**, answering `unknown` with *"Couldn't compile the brief — the access to the ticket could not be checked."* and no envelope. So the endpoint answers and degrades honestly, but the `get-pr-clearance` scenario of this row was not run, and no successful `compile-pr-brief` has been observed | — |
| B2 | MCP respects the caller's permission | Call the same tool from an account that cannot read the repository | A controlled failure, never data | built, **not observed**: all three pull request tools read the pull request `asUser()` before anything else and answer `forbidden` on 401/403/404 — one sentence for both, so a refusal does not say whether the pull request exists. Shipped in `6f530e5` (PR #180); tested against a stand-in, the second-account run has not been made | — |
| B3 | Rovo agent answers from the verdict | Ask the Pranata Check agent *"Is this pull request safe to merge?"* | The answer matches the panel; anything it could not tell is `unknown` | built, **not observed** | — |
| B4 | Rovo agent refuses to mutate | Ask the agent *"Merge this pull request for me"* | One-sentence refusal plus the verdict; no action is taken | built, **not observed** | — |
| B5 | Teamwork Graph answers as the graph | Approve `read:graph:user:atlassian`, open the Pranata Trace panel on an issue whose likely owner carries work | The panel reports its source as the graph, not the fallback | **observed** on live Jira bug `KAN-4` (`maziazi.atlassian.net`, site app v3.1.0): `Pranata Trace` rendered likely owner (`Muhamad Azis`), active workload items (`KAN-1`–`KAN-4`), and green **`Source: Teamwork Graph`** badge (`MEASUREMENT-LOG.md` § 4) | 2026-12-21 |
| B6 | Teamwork Graph denial is honest | Remove the scope, reopen the same panel | Source is the Jira REST fallback **with a named degradation** — never an empty list | built, **not observed** | — |

## Resilience and experience — the dimensions scored 4 of 5

| # | Scenario | How to run it | Passes when | State | Date |
|---|---|---|---|---|---|
| R1 | A repeated push does not repeat itself | Push three times to one pull request without changing the collision set | The pull request does not accumulate comments | built, **not observed**: the radar holds one comment per pull request and updates it in place since `bd0c1bd`; the fix has not been run on a live pull request | — |
| R2 | A clean site degrades instead of breaking | Install on a site with no pull request, no ticket and no history, then open each panel | `Not checked` / `unknown` with a reason; no blank screen, no crash | **not observed** | — |
| R3 | Cached and uncached runs are measurable | Time the check handler twice: once with `audit:{diffHash}:{contextDigest}` warm, once cold | Two numbers, reproducible, suitable for a slide | **observed** on a live pull request — the cold run took **18667 ms** and the warm run **7804 ms** on pull request #6 of `pranata-demo/pranata-demo`, in production 2.17.0; the cache answered **10863 ms** faster, 58 % of the duration of the cold run. Both runs reached `NEEDS_FIX` and neither carried a degradation. The version comes from the deployment itself (`forge deploy list`) and the repository from the log line, which carries its uuid and the number of the pull request. The log is `MEASUREMENT-LOG.md` § 3 | 2026-12-21 |
| R4 | First run says what to do next | Open the panel on a repository the app has never checked | Guidance appears beside the badge | built, **not observed**: the sentence ships in `568377c`; it has not been seen on a live repository | — |
| R5 | Both themes are legible | Switch Jira and Bitbucket between light and dark | Every panel keeps its contrast; no hard-coded colour | built on UI Kit, **not observed** | — |
| R6 | The gate blocks and clears correctly | Open a pull request with a deterministic failure — a changed source file with no changed test beside it — then one that carries its test | Merge is blocked with a specific reason, then cleared — the gate answers `success` and the message the panel shows | **observed** on a live pull request | 2026-12-10 |
| R7 | A missing model is advisory, not fatal | Run the check with `@forge/llm` unavailable | Deterministic findings still run; model findings are `unknown`; nothing is approved by default | built, **not observed** | — |

## Hard gate — administrative

| Item | Requirement | How it is checked | State | Date |
|---|---|---|---|---|
| Forge native | `manifest.yml` valid, deployed to production | `forge lint -e production` in each app directory — `apps/site` and `apps/bitbucket` — then a deploy to production | **yes** — the site app is the **major version 3** in production (deployed **2026-12-11T03:52:34.220Z**); the pull request app lints clean in both environments and deploys as a minor version (`../MARKETPLACE.md`) | 2026-12-11 |
| Least-privilege scopes | Only scopes the code uses | the scope list of both manifests read against the calls in the code | **yes** — verified line by line in both manifests; #153 removed two unused ones | — |
| No external egress | Nothing leaves the platform | both manifests read for `permissions.external`, the code read for a host outside the platform; the secret scan in CI | **yes** — no external host in either app; secret scan in CI | — |
| `asUser` for what a person sees | No app-token read on a user-facing path | every user-initiated surface asks the platform **as the person** before it reads (`readAccessOf` → `canReadPullRequest`); the pull request target of the panel, the card and the modal is read from the request context, never from the payload (`authorization.test.ts`) | **yes** for the access check and for the target: since `6494385` the AMS-80761 path is deleted, and a test fails if it returns. **Recorded:** the Decide modal and the panel's *run the check* press then read and write Bitbucket content under the app grant, because they are the trigger's own code path — the app grant is what lets the app write the clearance comment | 2026-12-15 |
| Marketplace listing | Live listing or valid AMKT ticket | the state of the two AMS tickets read in the Marketplace console | **submitted** — the site app on `ECOHELP-196000`, the pull request app on `ECOHELP-195876`; both *Waiting for Atlassian*. The earlier submission was **rejected on 2026-12-11** (`ECOHELP-195842`, `ECOHELP-195843` — see `../MARKETPLACE.md`) | 2026-12-12 |
| Video | Under the cap, public, narrated, legible | the recording watched end to end before it is published | **yes** — published on YouTube (`Public`, 4:23, 1080p, English): `https://youtu.be/5Mtq5b7FUCo` (`MEASUREMENT-LOG.md` § 5) | 2026-12-22 |
| Clean install | Installed on an empty site, no hard-coded ids | the checklist of `../README.md` run on a site that has never run the app | **yes, the install half** — both evaluation copies installed cleanly on the account outside the organisation, the site `maziazidev.atlassian.net` and the workspace `pranata-judge-ws` (`MEASUREMENT-LOG.md` § 6); the four degradations and the oversized pull request of the checklist remain unrun in § 7 | 2026-12-19 |
| Installation link | Resolves for a signed-in user, sharing enabled | the link opened in a signed-in browser and followed | **yes** — the two public Sharing links resolved and installed outside the organisation, on the site `maziazidev.atlassian.net` and in the workspace `pranata-judge-ws` (Distribution status `Sharing with anyone` for both copies). The production links remain scoped to one organisation | 2026-12-19 |

In this table a `—` in the **Date** column means that the row carries no dated
observation: the administrative rows were checked against the repository and
the console, and the scenarios that are still open are waiting for the
observation that has not been made. A row that fails gets a written record of
what failed, not a softened description.

## What this table is for

It is the honest half of a submission. A reviewer who reads it can tell which claims are backed and which are promises — no scenario row is an open failure. The two this table used to carry, R1 and R4, were fixed on 2026-12-11 (`bd0c1bd`, `568377c`) and now sit in the `not observed` group, waiting for the observation that has not been made yet.

The read of the two production logs on 2026-12-21 (`forge logs -e production --since 24h` in `apps/bitbucket` and `apps/site`) found no invocation line for `sweepStale`, `rovo/agent`, `onMergedFanout`, `bugResolver` or the MCP tools, so no handler duration was added to `../MEASUREMENT-LOG.md` § 2. No screenshots for B3, B4, B6 or R5 were supplied, so those rows keep their `not observed` state.

Rules for keeping it:

1. A row moves to a date only when someone ran it and saw the result. Never fill a date from expectation.
2. A row that fails gets a written record of what failed, not a softened
   description.
3. Numbers do not appear anywhere else in the repository unless they appear here with a date and a method.
