# The measurement log

Every figure this repository may publish is written here first, and only
copied into `../README.md`, `../MARKETPLACE.md` or the submission once it has been
measured. **A blank cell is not a zero.** An empty table is the honest state
of a measurement that has not been made. The durations of the check handler
have been measured and are written down in § 2 and § 3; every other slot of
this log is still empty, because the measurement behind it has not been made.

- **Who measured it:** the maintainer of this repository, on the demo workspace
- **On which site:** the demo site `maziazi.atlassian.net` and its workspace `pranata-demo`
- **On which date:** 2026-12-21 (03:22Z)
- **Against which deployment:** the production deployment of the pull request app, **version 2.17.0** (in production on 2026-12-21)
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

The duration the platform reports for a handler in the Forge logs, with
`forge tunnel` running. Each measurement is repeated a few times and the
**worst** case is kept, not the best.

| Handler | What it is | Best | Worst | The deadline it has to meet |
|---|---|---|---|---|
| the check trigger | `modules/check/onPullRequest` | 1941 ms | 18667 ms | the platform's default |
| the merge gate | `modules/check/mergeCheck` | — | — | the platform's fixed merge check timeout — **read it from `apps/bitbucket/src/modules/check/mergeCheck.ts`, not from memory** |
| the check resolver (the panel) | `modules/check/resolver` | — | — | the platform's default |
| the Decide resolver (the modal) | `modules/decide/modalResolver` | — | — | the platform's default |
| the merge fan-out | `modules/trace/onMergedFanout` | — | — | the platform's default |
| the hourly sweep | `modules/watch/sweepStale` | — | — | **30 s** — the one function that may carry a timeout of its own |
| the Rovo agent | `rovo/agent` | — | — | the platform's default |
| the MCP tools | `rovo/mcpTools` | — | — | the platform's default |

**Only the check trigger has been timed.** No run of the merge gate, of the
two resolvers, of the merge fan-out, of the hourly sweep, of the Rovo agent or
of the MCP tools was timed, so their cells are empty.

The check trigger measures its own duration and writes it into the line it
leaves — `in 18667 ms` — so its durations are read from the log of the
production app. Every run below is the same handler on the same pull request,
and the version each run belongs to is beside it.

| When (UTC) | Version | What the run was | Duration |
|---|---|---|---|
| 2026-12-20 16:51:19Z | 2.12.0 | a run without a brief | 1941 ms |
| 2026-12-20 16:51:27Z | 2.12.0 | a run without a brief | 2650 ms |
| 2026-12-20 17:20:32Z | 2.13.0 | a run without a brief | 2081 ms |
| 2026-12-20 17:20:36Z | 2.13.0 | a run without a brief | 3746 ms |
| 2026-12-21 01:55:36Z | 2.14.0 | a run without a brief | 3634 ms |
| 2026-12-21 01:55:43Z | 2.14.0 | a run without a brief | 5227 ms |
| 2026-12-21 02:38:46Z | 2.15.0 | a run without a brief | 3236 ms |
| 2026-12-21 03:05:07Z | 2.16.0 | a run without a brief | 3480 ms |
| 2026-12-21 03:06:33Z | 2.16.0 | a run without a brief | 3187 ms |
| 2026-12-21 03:22:13Z | 2.17.0 | **the cold run — from the model** | **18667 ms** |
| 2026-12-21 03:22:31Z | 2.17.0 | **the warm run — from the cache** | **7804 ms** |

The worst of the runs of the check trigger is the cold run, which reaches the
model; the worst of the runs that never reach it is 5227 ms.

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
The two lines of the log are the evidence:

```
INFO  2026-12-21T03:22:13.566Z pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the model; in 18667 ms
INFO  2026-12-21T03:22:31.812Z pranata: check of e2022e8b-35c7-4ef5-a99a-b5fa15bf5ec5#6: NEEDS_FIX; degraded: none; audit: from the cache; in 7804 ms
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
| B5 | the Pranata Trace panel reports the graph as its source | — | — | — |
| B6 | the Pranata Trace panel falls back to the Jira REST and names the degradation | — | — | — |
| R1 | three pushes of one pull request, one comment only | — | — | — |
| R2 | a clean site: every panel answers, nothing crashes | — | — | — |
| R3 | the check handler on pull request #6 of `pranata-demo/pranata-demo` — the cold run, which asked the model, and the warm run, which was answered from the cache | the cold run took **18667 ms** and the warm run **7804 ms**; the cache answered **10863 ms** faster, 58 % of the duration of the cold run; both runs reached `NEEDS_FIX` and neither carried a degradation | 2026-12-21 | the maintainer of this repository |
| R4 | the first run on a repository the app has never checked | — | — | — |
| R5 | both themes, light and dark | — | — | — |
| R7 | the check with the model out of reach | — | — | — |
| 2.16.0 | the pull request app in production, on pull request #6 of `pranata-demo/pranata-demo` | two runs of the check handler without a brief — 3480 ms and 3187 ms — and neither of them reached the model | 2026-12-21 | the maintainer of this repository |
| 2.17.0 | the pull request app in production, on pull request #6 of `pranata-demo/pranata-demo` | the cold run and the warm run of § 3 — 18667 ms from the model, 7804 ms from the cache — both reaching `NEEDS_FIX`, neither carrying a degradation | 2026-12-21 | the maintainer of this repository |

## 5. The public recording

The five-minute run of `DEMO-BEATS.md`, published where a judge can watch it
without an Atlassian account. The link is written here **after** the recording
has been watched end to end.

| What | Value |
|---|---|
| The public link of the recording | `—` |
| Where it is published | `—` |
| The length of the recording | `—` |
| Watched end to end on | `—` |
| The date it was published | `—` |

## 6. The public installation links

The two apps, published as **Sharing** links — an unlicensed evaluation copy
that a judge outside the organisation can install. Both links are verified by
opening them in a signed-in browser that does not belong to the organisation
that built the apps.

| App | The public Sharing link | Verified 200 on | The account that verified it |
|---|---|---|---|
| Pranata (the site app — Jira and Confluence) | `—` | `—` | `—` |
| Pranata Bitbucket (the pull request app) | `—` | `—` | `—` |

**The external account** — the Atlassian account outside the organisation that
verified the two links above:

`—`

The runbook that issues them is `../README.md` § setup, step 8. Until the
links exist, the install from source is the way in.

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
