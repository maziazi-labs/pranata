# Rubric evidence — what is measured, what is not

Every row is a scenario a reviewer can run. A row is only **proven** when someone ran it and recorded what happened. **Unrun rows are not claims**: they name what the app is built to do, not what has been observed.

`Date` is when the observation was made. `—` means it has not been made yet.

## Bonus gate — Rovo, MCP, Teamwork Graph

| # | Scenario | How to run it | Passes when | State | Date |
|---|---|---|---|---|---|
| B1 | MCP client reads a verdict | Connect an MCP client (Cursor, VS Code, Claude Desktop) to the **app's own MCP endpoint** `https://mcp.atlassian.com/forge/<app id>` — the `app.id` of the installed app — after an administrator has switched its **Tools** on for the site (Apps → Sites → Connected apps → the app → Tools); the client authenticates as a user of that site — and call `get-pr-clearance` with a repository UUID and PR id | A compact payload — outcome, badge, reason, findings, gaps — arrives, not raw JSON | built, **not observed** (#26) | — |
| B2 | MCP respects the caller's permission | Call the same tool from an account that cannot read the repository | A controlled failure, never data | built, **not observed**: all three pull request tools read the pull request `asUser()` before anything else and answer `forbidden` on 401/403/404 — one sentence for both, so a refusal does not say whether the pull request exists. Shipped in `6f530e5` (PR #180); tested against a stand-in, the second-account run has not been made (#26) | 2026-12-11 |
| B3 | Rovo agent answers from the verdict | Ask the Pranata Check agent *"Is this pull request safe to merge?"* | The answer matches the panel; anything it could not tell is `unknown` | built, **not observed** (#26) | — |
| B4 | Rovo agent refuses to mutate | Ask the agent *"Merge this pull request for me"* | One-sentence refusal plus the verdict; no action is taken | built, **not observed** (#26) | — |
| B5 | Teamwork Graph answers as the graph | Approve `read:graph:user:atlassian`, open the Bug Trace panel on an issue whose likely owner carries work | The panel reports its source as the graph, not the fallback | built, **not observed** (#26) | — |
| B6 | Teamwork Graph denial is honest | Remove the scope, reopen the same panel | Source is the Jira REST fallback **with a named degradation** — never an empty list | built, **not observed** (#26) | — |

## Resilience and experience — the dimensions scored 4 of 5

| # | Scenario | How to run it | Passes when | State | Date |
|---|---|---|---|---|---|
| R1 | A repeated push does not repeat itself | Push three times to one pull request without changing the collision set | The pull request does not accumulate comments | built, **not observed**: the radar holds one comment per pull request and updates it in place since `bd0c1bd`; the fix has not been run on a live pull request (#26) | — |
| R2 | A clean site degrades instead of breaking | Install on a site with no pull request, no ticket and no history, then open each panel | `Not checked` / `unknown` with a reason; no blank screen, no crash | **not observed** (#26) | — |
| R3 | Cached and uncached runs are measurable | Time the check handler twice: once with `audit:{diffHash}:{contextDigest}` warm, once cold | Two numbers, reproducible, suitable for a slide — #27 | **not measured** | — |
| R4 | First run says what to do next | Open the panel on a repository the app has never checked | Guidance appears beside the badge | built, **not observed**: the sentence ships in `568377c`; it has not been seen on a live repository (#26) | — |
| R5 | Both themes are legible | Switch Jira and Bitbucket between light and dark | Every panel keeps its contrast; no hard-coded colour | built on UI Kit, **not observed** (#26) | — |
| R6 | The gate blocks and clears correctly | Open a pull request that misses an acceptance criterion, then one that meets it | Merge is blocked with a specific reason, then cleared — the gate answers `success` and the message the panel shows | **observed** on a live pull request | 2026-12-10 |
| R7 | A missing model is advisory, not fatal | Run the check with `@forge/llm` unavailable | Deterministic findings still run; model findings are `unknown`; nothing is approved by default | built, **not observed** (#26) | — |

## Hard gate — administrative

| Item | Requirement | State |
|---|---|---|
| Forge native | `manifest.yml` valid, deployed to production | **yes**, major v2; last production deploy **2026-12-10**, before the AMS fix |
| Least-privilege scopes | Only scopes the code uses | **yes** — verified line by line in both manifests; #153 removed two unused ones |
| No external egress | Nothing leaves the platform | **yes** — no external host in either app; secret scan in CI |
| `asUser` for what a person sees | No app-token read on a user-facing path | **yes** since `6494385`; AMS-80761's path deleted, with a test that fails if it returns |
| Marketplace listing | Live listing or valid AMKT ticket | **submitted** — the site app on `ECOHELP-196000`, the pull request app on `ECOHELP-195876`; both *Waiting for Atlassian* |
| Video | Under the cap, public, narrated, legible | **no** |
| Clean install | Installed on an empty site, no hard-coded ids | **not observed** (#26) |
| Installation link | Resolves for a signed-in user, sharing enabled | **yes**, verified 200 — and both links are scoped to one organisation, so a judge outside it may be refused the install |

## What this table is for

It is the honest half of a submission. A reviewer who reads it can tell which claims are backed and which are promises — no scenario row is an open failure. The two this table used to carry, R1 and R4, were fixed on 2026-12-11 (`bd0c1bd`, `568377c`) and now sit in the `not observed` group, waiting for the observation #26 owns.

Rules for keeping it:

1. A row moves to a date only when someone ran it and saw the result. Never fill a date from expectation.
2. A row that fails gets an issue number, not a softened description.
3. Numbers do not appear anywhere else in the repository unless they appear here with a date and a method.
