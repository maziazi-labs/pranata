# The measurement log

Every figure this repository may publish is written here first, and only
copied into `../README.md`, `../MARKETPLACE.md` or the submission once it has been
measured. **A blank cell is not a zero.** An empty table is the honest state
of a measurement that has not been made. The durations of the check handler
have been measured and are written down in § 2 and § 3; every other slot of
this log is still empty, because the measurement behind it has not been made.

- **Who measured it:** the maintainer of this repository, on the demo workspace
- **On which site:** the demo site `maziazi.atlassian.net` and its workspace `pranata-demo`
- **On which pull request:** pull request **#6** of the repository **`e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5`** — the line of the log carries that uuid and that number, and the workspace and the slug of the repository are the ones the run was written for: the demo workspace `pranata-demo`, the repository `pranata-demo`
- **On which date:** 2026-12-21 (03:22Z)
- **Against which deployment:** the production deployment of the pull request app, **version 2.17.0** (in production on 2026-12-21) — the deployment itself is the source: `forge deploy list` shows the production deployment of **2026-12-21T03:15:38.455Z** that the runs of 03:22Z ran on, and `forge eligibility -e production` prints *"The version of your app [2.17.0] that's deployed to [production] is eligible for the Runs on Atlassian program."* On **2026-12-22**, `apps/site` **version 3.1.0** was also verified with `forge eligibility -e production`: *"The version of your app [3.1.0] that's deployed to [production] is eligible for the Runs on Atlassian program."* On **2026-12-22**, local CI verification passed (`npm run typecheck`, `npm run lint`, and `npm test`: **97 passed | 1 skipped** across 98 files, **2,262 passed | 1 skipped** tests).
- **Which app:** **Pranata Bitbucket** (the pull request app) — the site app has its own model calls, and takes no part in this measurement

---

## 1. The credits of one run

The counter of the Rovo usage page in the admin console of the site, read
before and after a run. The platform bills the tokens of the request **and**
the idle wait of the function, so both are inside the difference.

| # | What was run | Counter before | Counter after | Difference | Note |
|---|---|---|---|---|---|
| 1 | one check run on a pull request that names a ticket | — | — | — | not measured: the AI meter of the platform is the only source of truth for a credit, and it has not been read |
| 2 | a second commit that changes only formatting — **the same filtered diff** | — | — | — | the counter must **not** move: the cache is keyed by the hash of the filtered diff. Not measured: the meter has not been read |
| 3 | the same run with **Rovo disabled** | — | — | — | the counter must not move at all, and the check must say it could not tell. Not measured: the meter has not been read |
| 4 | the **overlap radar** of the Watch module, on a merge | — | — | — | this is a call of the pull request app that reaches the model — the reading guide reaches it too, and the check reaches it when a brief is staged. Not measured: the meter has not been read |

**The check of the pull request app is expected to cost nothing when no brief
is staged**: the ticket it would have to read is unreadable in that app, so
the check asks the model only when the description of the pull request carries
a staged brief. The reading guide and the overlap radar ask the model on their
own. A counter that moves on a check without a brief is a finding to explain,
not a number to publish.

The pair of § 3 is a run of the other kind: a brief was staged in the
description, the criteria audit reached the model, and the credits that run
consumed have not been read.

| Reading | Value |
|---|---|
| The credits of one check run | `—` |
| The credits of one overlap radar run | `—` |
| The credits of a run with Rovo disabled | `—` |
| The credits of a repeated push of the same diff | `—` |

**Every row of this section is empty on purpose.** The AI meter of the
platform is the only source of truth for a credit, and it has not been read:
a number here would be a guess. The durations of the runs are measured
(§ 2 and § 3); their credits are not.

## 2. The handler timings

The duration of a handler, read from the Forge logs. **The check of a pull
request measures its own duration** and writes it into the line it leaves —
`in 18667 ms` — so the durations below are the ones the run measured itself,
read from the log of the production app. The line does not name the caller
that reached the handler, and the note under the table says what that means
for these runs. The other handlers are read from the duration the platform
reports for the invocation, with `forge tunnel` running. Each measurement is
repeated a few times and the **worst** case is kept, not the best.

| Handler | What it is | Best | Worst | The deadline it has to meet |
|---|---|---|---|---|
| the check run — `runCheck`, called by the trigger and by the panel | `modules/check/pipeline` | 1941 ms | 18667 ms | the platform's default |
| the merge gate | `modules/check/mergeCheck` | — | — | the platform's fixed merge check timeout — **read it from `apps/bitbucket/src/modules/check/mergeCheck.ts`, not from memory** |
| the check resolver (the panel) | `modules/check/resolver` | — | — | the platform's default |
| the Decide resolver (the modal) | `modules/decide/modalResolver` | — | — | the platform's default |
| the merge fan-out | `modules/trace/onMergedFanout` | — | — | the platform's default |
| the hourly sweep | `modules/watch/sweepStale` | — | — | **30 s** — the one function that may carry a timeout of its own |
| the Rovo agent | `rovo/agent` | — | — | the platform's default |
| the MCP tools | `rovo/mcpTools` | — | — | the platform's default |

**No run of the merge gate, of the merge fan-out, of the hourly sweep, of the
Rovo agent or of the MCP tools was timed, so their cells are empty.** The two
resolver rows are empty for another reason: the press of *Run check* in the
panel reaches the check run of the first row, and the log cannot tell that
press apart from the trigger's, so the durations of the handler are the ones
of the first row and are not counted twice.

On 2026-12-21 the production logs of both apps were read again with
`forge logs -e production --since 24h` (and, as a wider check, `--since 7d`).
The pull request app logged only check runs and their tree/description
warnings; the site app logged one warning — `the cache of the attribution of
KAN-4 could not be read` at 2026-12-20T15:18:36.462Z, emitted by
`modules/trace/onBugCreated`. No line came from `sweepStale`, `rovo/agent`,
`onMergedFanout`, `bugResolver` or the MCP tools, so no duration for any of
them was observed and none of their cells was filled.

One call of a tool **was** made on 2026-12-21, and it does not fill the row:
`compile-pr-brief` on `KAN-1` against the site app's MCP endpoint answered
**HTTP 200 in 2.286 s** — measured on this machine, from the request to the
answer, so it carries the network and the platform's round trip — and its
answer was `unknown`, with the reason *"Couldn't compile the brief — the
access to the ticket could not be checked."* That is **the time to fail at the
access check**, not the time to compile a brief, and a row that published it
as the duration of the MCP tools would claim more than was measured.

Every run below is the same handler on the same pull request, and the version
each run belongs to is beside it: it is the deployment that preceded the run,
read from `forge deploy list`.

| When (UTC) | Version | What the run was | Duration |
|---|---|---|---|
| 2026-12-20 16:51:19Z | 2.12.0 | a run without a brief | 1941 ms |
| 2026-12-20 16:51:27Z | 2.12.0 | a run without a brief | 2650 ms |
| 2026-12-20 16:52:54Z | 2.12.0 | a run without a brief | 3236 ms |
| 2026-12-20 17:20:32Z | 2.13.0 | a run without a brief | 2081 ms |
| 2026-12-20 17:20:36Z | 2.13.0 | a run without a brief | 3746 ms |
| 2026-12-21 01:55:36Z | 2.14.0 | a run without a brief | 3634 ms |
| 2026-12-21 01:55:43Z | 2.14.0 | a run without a brief | 5227 ms |
| 2026-12-21 02:38:46Z | 2.15.0 | a run without a brief | 3236 ms |
| 2026-12-21 03:05:07Z | 2.16.0 | a run without a brief | 3480 ms |
| 2026-12-21 03:06:33Z | 2.16.0 | a run without a brief | 3187 ms |
| 2026-12-21 03:22:13Z | 2.17.0 | **the cold run — from the model** | **18667 ms** |
| 2026-12-21 03:22:31Z | 2.17.0 | **the warm run — from the cache** | **7804 ms** |

**The line does not name the caller.** The line is written by `runCheck`
(`modules/check/pipeline`), which the Bitbucket trigger
(`modules/check/onPullRequest`) and the press of *Run check* in the panel
(`modules/check/panel`) both reach, and its format carries no caller
(`modules/check/trace.ts`). Every duration above therefore belongs to the
handler — the check run — and none of them is attributed to the trigger or to
the panel; the log cannot tell the two apart.

The lines themselves, as the platform wrote them (`forge logs -e production`):

```
INFO    2026-12-20T16:51:19.183Z 91181324-7692-4d84-8f6b-b485c17775c5 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 1941 ms
INFO    2026-12-20T16:51:27.046Z 0b887c83-0878-42f6-a53a-7ef55f21db90 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 2650 ms
INFO    2026-12-20T16:52:54.831Z 5c5330a2-e604-481d-a4a1-7695c8a2b044 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3236 ms
INFO    2026-12-20T17:20:32.737Z fe873ad4-150d-453e-9fb3-13ddde531153 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 2081 ms
INFO    2026-12-20T17:20:36.361Z bef949b5-c0f6-456c-90de-0f36d84f1f0e pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3746 ms
INFO    2026-12-21T01:55:36.762Z c7cca2d0-dffc-4757-b26d-ed69d8343d55 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3634 ms
INFO    2026-12-21T01:55:43.402Z fc055d7c-fe97-4329-ba70-5b77efc98300 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 5227 ms
INFO    2026-12-21T02:38:46.104Z 15e67a6b-20de-4be7-9a1d-48586c0067a4 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: no verdict; degraded: test-evidence: Could not tell whether `src/billing/invoice.ts` has a test: this repository's test files could not be listed. | context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3236 ms
INFO    2026-12-21T03:05:07.070Z 381307ab-0f45-4f00-b627-56d45e59e728 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3480 ms
INFO    2026-12-21T03:06:33.416Z aec873e7-6173-432c-9e32-0bb4e350f6eb pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: context-audit: Couldn't check this one — the description carries no Pranata Brief, so paste the brief from Jira (or add an Acceptance Criteria section) to run the criteria audit.; audit: no answer; in 3187 ms
INFO    2026-12-21T03:22:13.566Z f800b822-a3fe-4eb9-b80f-7096f0d6f1ff pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the model; in 18667 ms
INFO    2026-12-21T03:22:31.812Z d9a2518d-244d-4066-914b-32fc60341fb3 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the cache; in 7804 ms
```

The longest run that did not reach the model is **7804 ms** — the warm run,
which was answered from the cache. The worst of the ten runs without a brief
is **5227 ms**, and the worst of all of them is the cold run, which reaches
the model — **18667 ms**.

## 3. The warm and the cold run

The rubric asks for two numbers that are reproducible on a slide: the same
handler, once with the cache warm and once with it cold.

| Run | What was measured | Value |
|---|---|---|
| warm | `audit:{diffHash}:{contextDigest}` already in the key-value store | **7804 ms** |
| cold | the same diff, with no answer under that key — the run that asked the model | **18667 ms** |
| the difference | what the cache saves | **10863 ms** — 58 % of the duration of the cold run |

The pair was measured on 2026-12-21 at 03:22Z, in production — the pull
request app, version 2.17.0 — on pull request #6 of `pranata-demo/pranata-demo`.
The two lines of the log are the evidence. The identifier after the timestamp
is the invocation the platform gave the run; the one in the message is the uuid
of the repository the run checked, and `#6` is the pull request it checked — the
workspace and the slug of the repository are the ones the run was written for:

```
INFO    2026-12-21T03:22:13.566Z f800b822-a3fe-4eb9-b80f-7096f0d6f1ff pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the model; in 18667 ms
INFO    2026-12-21T03:22:31.812Z d9a2518d-244d-4066-914b-32fc60341fb3 pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the cache; in 7804 ms
```

Both runs reached the verdict `NEEDS_FIX`, and neither carried a degradation:
the brief was read out of the description, and the tree of the repository was
read whole. The difference is arithmetic on the two numbers above — 18667 −
7804 = 10863 ms — and it is what the cache answers in.

## 4. What was observed, and what was not

The rows below are the ones `RUBRIC-EVIDENCE.md` still marks *not observed*,
and the observations that have been made since. A row is filled in only when
somebody ran it and recorded what happened.

| Row | What was run | What happened | Date | Who |
|---|---|---|---|---|
| B1 | the MCP client reads a verdict (`get-pr-clearance`) | — | — | — |
| B2 | the MCP client is refused a pull request the caller may not read | — | — | — |
| B3 | the Rovo agent answers *"Is this pull request safe to merge?"* | — | — | — |
| B4 | the Rovo agent is asked to merge a pull request | — | — | — |
| B5 | the Pranata Trace panel reports the graph as its source | **observed** on Jira bug `KAN-4` (`maziazi.atlassian.net`, production site app v3.1.0): `Pranata Trace` displayed the likely owner (`Muhamad Azis`), active workload (`KAN-1`–`KAN-4`), and green **`Source: Teamwork Graph`** badge (captured in live UI recording `clip_07_trace.mp4`) | 2026-12-21 | the maintainer of this repository |
| B6 | the Pranata Trace panel falls back to the Jira REST and names the degradation | — | — | — |
| R1 | three pushes of one pull request, one comment only | — | — | — |
| R2 | a clean site: every panel answers, nothing crashes | — | — | — |
| R3 | the check handler on pull request #6 of `pranata-demo/pranata-demo` — the cold run, which asked the model, and the warm run, which was answered from the cache | the cold run took **18667 ms** and the warm run **7804 ms**; the cache answered **10863 ms** faster, 58 % of the duration of the cold run; both runs reached `NEEDS_FIX` and neither carried a degradation | 2026-12-21 | the maintainer of this repository |
| R4 | the first run on a repository the app has never checked | — | — | — |
| R5 | both themes, light and dark | — | — | — |
| R7 | the check with the model out of reach | — | — | — |
| 2.16.0 | the pull request app in production, on pull request #6 of `pranata-demo/pranata-demo` | two runs of the check handler without a brief — 3480 ms and 3187 ms — and neither of them reached the model | 2026-12-21 | the maintainer of this repository |
| 2.17.0 | the pull request app in production, on pull request #6 of `pranata-demo/pranata-demo` | the cold run and the warm run of § 3 — 18667 ms from the model, 7804 ms from the cache — both reaching `NEEDS_FIX`, neither carrying a degradation | 2026-12-21 | the maintainer of this repository |
| B1 (site MCP) | `compile-pr-brief` on `KAN-1` (`detailLevel: "full"`) against the site app's MCP endpoint `https://mcp.atlassian.com/forge/2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f`, with the OAuth grant that `claude mcp login` stored | **the tool answers, and it degrades**: HTTP **200** in **2.286 s** (measured on this machine, request to answer), and the body is `{"ok":true,"tool":"compile-pr-brief","data":{"outcome":"unknown","reason":"Couldn't compile the brief — the access to the ticket could not be checked.","issueKey":"KAN-1","digest":null,"envelope":null,"criteriaCount":0,"rulesCount":0,"outOfScopeCount":0,"degraded":[{"status":"unknown","reason":"Couldn't compile the brief — the access to the ticket could not be checked."}]}}` — no envelope, because the app stops at the access check of the ticket. A non-interactive `claude -p` session did not expose the `pranata-site` server (it lists `pranata-bitbucket` as needing authorization), so the call was made against the endpoint with the same stored grant. The `get-pr-clearance` scenario named B1 in `RUBRIC-EVIDENCE.md` was **not** run | 2026-12-21 | ZCode worker on the maintainer's machine |
| log check | the production logs of both apps, last 24 h, read for the durations of the other handlers | the pull request app logged only check runs and their tree/description warnings; the site app logged one warning — `the cache of the attribution of KAN-4 could not be read` at 2026-12-20T15:18:36.462Z, from `modules/trace/onBugCreated`; no line from `sweepStale`, `rovo/agent`, `onMergedFanout`, `bugResolver` or the MCP tools, so no duration for any of them was observed | 2026-12-21 | ZCode worker on the maintainer's machine |

No screenshots for B3, B4, B6 or R5 were supplied with this run, so those
rows stay unobserved. B6 is the other half of the Teamwork Graph pair: it needs
the same panel with the scope removed, and it has not been opened.

## 5. The public recording

The five-minute run of `DEMO-BEATS.md`, published where a judge can watch it
without an Atlassian account. The link is written here **after** the recording
has been watched end to end.

| What | Value |
|---|---|
| The public link of the recording | `https://youtu.be/5Mtq5b7FUCo` |
| Where it is published | YouTube (`Public`) |
| The length of the recording | `4:23` (`7,908` frames @ 30 fps, 1080p) |
| Watched end to end on | `2026-12-22` |
| The date it was published | `2026-12-22` |

## 6. The public installation links

The two apps, published as **Sharing** links — an unlicensed evaluation copy
that a judge outside the organisation can install. Both links are verified by
opening them in a signed-in browser that does not belong to the organisation
that built the apps.

| App | The public Sharing link | Verified 200 on | The account that verified it |
|---|---|---|---|
| Pranata (the site app — Jira and Confluence) | `https://developer.atlassian.com/console/install/ee18bfa7-00a1-4748-b4e2-48d2477ecf54?signature=AYABeFuWYXrg3daUCqG79%2F2YalwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBCiWV%2BxYaMJq%2BfDsKSBAGbAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJwMzeG8ssUc7uxwaQIBEIA7HS7p3Dfc%2FFYi%2F5AxerHnEmTJD15h0YxhyeheF4iLZL0FUMVeTqSQdLFeIjRot%2BKvqw0RrQM4wtuw75kAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHOklCKaj%2FfnqhnnYDHUihDAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM1ReVfS3BGymHtzpSAgEQgDuuCebp2gSsZkJQjoETuqcaiAsR9CUwDgg1dJy1Uht8wECfuu%2BXlf%2BTQnglClnRVrgMPJfrVYgLGLU4QQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAc9gEOj7vLBQmdZR9YXnSQcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzv4rbFxROkNjLNjV0CARCAO0NRHaWBB%2FsCRL70dWe0FOXkRCBVykmzB7w6li%2FRAlG8JG6NpqpM%2BqnsH9KVNAYSN%2B4XsnoA%2BatyUX1xAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJ5ms6LWSsB9BQtdcZoN%2FoL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIlVc5mwO3J%2BH01%2BcN7rx21wfqRVRGKBQTEjyi7yCIR9pSGiYzhA7W52hYt5oNaOlPZ7pXVEuGoNphq4Np4Ib91YWg%3D&product=jira&product=confluence` | 2026-12-19 | `maziazidev.atlassian.net` |
| Pranata Bitbucket (the pull request app) | `https://developer.atlassian.com/console/install/4aa12408-e355-438e-9b8a-8f67ddb321cd?signature=AYABeNh2k849m32K%2FaK0EBF8w%2F4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjMnuV%2Bo3ffkDImXMsC5q5wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJEn5RmKpX1R4yPpOQIBEIA7PMNoV%2FjdZYtupfnZUPSPYNEOevRDOHsccZtrMtnPBbUyDtvv%2Fjm1BaXspHRRZyI28lZlr2ZFiyW3gYIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE3F4Pw%2BEx1HomAC%2BlRKg37AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjtPbPRg4TqTMy1tuAgEQgDvlci1xd1Wb3xyTf7iaSrV%2FGm%2FSmFNuo0tby6kN5WsR6hnIGCpJJIURhK6AixWkXc%2Bv09dWUNK4NQgLVgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVHeaQJc5g3nKXxYmyY4RxUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxW1RaO0bdxMg3htYwCARCAOxSfI67TK2uvpFWvLZpt2lPZ75OiMxYX%2BEJsrQwSQ3cRQ5wIZIHy1c4znM8jGKH6oLwKWTnSzATi6PAOAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEFxCI52BLfXv0ibS%2FG7X0n%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKuyovsLdyW%2FllGtqNz5FCI216%2F0sj3rxT6PuVExlhrk%2BJLKmuha3R1SXQqflc%2FF1hUtyVEruUyYs1YnkFK2PG85H4%3D&product=bitbucket` | 2026-12-19 | `maziazidev.atlassian.net` — workspace `pranata-judge-ws` |

**The external account** — the Atlassian account outside the organisation that
verified the two links above:

`maziazidev.atlassian.net` (site) and `pranata-judge-ws` (Bitbucket workspace)

The runbook that issues them is `../README.md` § setup, step 8. The install
from source stays the way in if a public link is ever refused.

## 7. The clean, cross-account install

A site that has never run this app before, administered by a **different**
Atlassian account than the one that built it. The runbook is
`../README.md` § "Verifying a Clean, Cross-Account Install (Checklist)".

| Step | Done | What happened | Note |
|---|---|---|---|
| a fresh site under the other account, with Jira, Confluence and Bitbucket | ☐ | — | Rovo enabled on it: |
| `npm install`, `forge login` as the other account, then `forge lint -e production` in `apps/site` and in `apps/bitbucket` | ☐ | — | |
| `npm run typecheck`, `npm run lint`, `npm test` | ☐ | — | |
| both apps registered (`forge register`), deployed and installed — the site app into **Jira and Confluence** | ☐ | — | the graph scopes were: approved / denied |
| the merge check enabled (workspace level, then repository level) | ☐ | — | the plan of the site: / *Required* offered: |
| a pull request opened in the seeded repository | ☐ | — | |
| the four degradations, one at a time | ☐ | — | |
| a pull request too big to read | ☐ | — | |

**Findings of the run** — anything that could not be ticked, and why:

`—`

---

## The rule

> A number that was not measured may not be written down. The procedure
> produces the number; this log holds it; only then does it reach the
> README, the listing and the submission.

If a figure is still `—` here, it does not appear in `../README.md`,
`../MARKETPLACE.md` or `DEVBEST.md` either.
