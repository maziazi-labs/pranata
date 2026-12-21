# The measurement log

Every figure this repository may publish is written here first, and only
copied into `../README.md`, `../MARKETPLACE.md` or the submission once it has been
measured. **A blank cell is not a zero.** An empty table is the honest state
of a measurement that has not been made, and it is the reason no latency or
time-saved figure appears anywhere in this repository yet.

- **Who measured it:** `—`
- **On which site:** `—`
- **On which date:** `—`
- **Against which deployment:** `—` *(the environment id and the date of the deploy, e.g. the production deploy of 2026-12-11)*
- **Which app:** `—` *(Pranata Bitbucket / Pranata — both have their own model calls)*

---

## 1. The credits of one run

The counter of the Rovo usage page in the admin console of the site, read
before and after a run. The platform bills the tokens of the request **and**
the idle wait of the function, so both are inside the difference.

| # | What was run | Counter before | Counter after | Difference | Note |
|---|---|---|---|---|---|
| 1 | one check run on a pull request that names a ticket | — | — | — | |
| 2 | a second commit that changes only formatting — **the same filtered diff** | — | — | — | the counter must **not** move: the cache is keyed by the hash of the filtered diff |
| 3 | the same run with **Rovo disabled** | — | — | — | the counter must not move at all, and the check must say it could not tell |
| 4 | the **overlap radar** of the Watch module, on a merge | — | — | — | this is a call of the pull request app that reaches the model — the reading guide reaches it too, and the check reaches it when a brief is staged |

**The check of the pull request app is expected to cost nothing when no brief
is staged**: the ticket it would have to read is unreadable in that app, so
the check asks the model only when the description of the pull request carries
a staged brief. The reading guide and the overlap radar ask the model on their
own. A counter that moves on a check without a brief is a finding to explain,
not a number to publish.

| Reading | Value |
|---|---|
| The credits of one check run | `—` |
| The credits of one overlap radar run | `—` |
| The credits of a run with Rovo disabled | `—` |
| The credits of a repeated push of the same diff | `—` |

## 2. The handler timings

The duration the platform reports for a handler in the Forge logs, with
`forge tunnel` running. Each measurement is repeated a few times and the
**worst** case is kept, not the best.

| Handler | What it is | Best | Worst | The deadline it has to meet |
|---|---|---|---|---|
| the check trigger | `modules/check/onPullRequest` | — | — | the platform's default |
| the merge gate | `modules/check/mergeCheck` | — | — | the platform's fixed merge check timeout — **read it from `apps/bitbucket/src/modules/check/mergeCheck.ts`, not from memory** |
| the check resolver (the panel) | `modules/check/resolver` | — | — | the platform's default |
| the Decide resolver (the modal) | `modules/decide/modalResolver` | — | — | the platform's default |
| the merge fan-out | `modules/trace/onMergedFanout` | — | — | the platform's default |
| the hourly sweep | `modules/watch/sweepStale` | — | — | **30 s** — the one function that may carry a timeout of its own |
| the Rovo agent | `rovo/agent` | — | — | the platform's default |
| the MCP tools | `rovo/mcpTools` | — | — | the platform's default |

## 3. The warm and the cold run

The rubric asks for two numbers that are reproducible on a slide: the same
handler, once with the cache warm and once with it cold.

| Run | What was measured | Value |
|---|---|---|
| warm | `audit:{diffHash}:{contextDigest}` already in the key-value store | — |
| cold | the same diff, the key-value store emptied for it | — |
| the difference | what the cache saves | — |

## 4. What was observed, and what was not

The rows below are the ones `RUBRIC-EVIDENCE.md` still marks *not observed*.
A row is filled in only when somebody ran it and recorded what happened.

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
| R4 | the first run on a repository the app has never checked | — | — | — |
| R5 | both themes, light and dark | — | — | — |
| R7 | the check with the model out of reach | — | — | — |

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
