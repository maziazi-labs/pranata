# Pranata — the Marketplace and Devpost copy

This file is the **ready-to-paste text** for the Atlassian Marketplace listing
form and for the Codegeist 2026 submission. It is a working document for the
vendor: it is pasted into forms, not published as a page.

**Pranata is one product in two apps.** The Atlassian platform does not let one
Forge app hold a pull request scope and a site scope at the same time, so the
app that reads Bitbucket may not read Jira, and the app that reads Jira may not
read Bitbucket. Each app is therefore published as its own listing, and both
are needed to see the whole product. The platform's rule and what it costs are
written down in `README.md` § "Two apps, one product".

**Every character count below was measured against the text as written here.**
Where a field has a limit, the count is printed next to it. Re-count after any
edit.

**No number appears below that was not measured.** The latency of the check
handler is measured — the cold run took **18667 ms** and the warm run
**7804 ms**, and the cache answered **10863 ms** faster, 58 % of the duration
of the cold run — and it is written down in `docs/MEASUREMENT-LOG.md` § 3. No
figure of a time saved appears in this file, and no figure of the credits of a
run either, because neither has been measured: the credits are the AI meter of
the platform, the only source of truth for a credit, and it has not been read.
The procedure that produces them is in `README.md` § "Measuring Credits and
Handler Timings".

---

## The two listings

| | Listing 1 | Listing 2 |
|---|---|---|
| App name | **Pranata** | **Pranata Bitbucket** |
| Forge app | "Pranata" — the site app (Jira, Confluence) | "Pranata Bitbucket" — the pull request app |
| App ID | `2ba3d06c-1620-457d-b5ba-c3ccebfa2b9f` | `11d23f12-7b9b-4676-8b64-932039de18c7` |
| Products | Jira, Confluence | Bitbucket |
| Listing kind | a normal installable listing | an **informational** listing |

**About the informational listing:** Atlassian's own documentation states that
a **Bitbucket Forge app uses an informational Marketplace listing** — there is
no "Get app" button. The **developer-console installation link is the install
path** for the pull request app, so the link must be shared with whoever is
meant to install it, and it is the only way to install it. The link for each
app is in `README.md` § Setup, step 8 ("The installation links of the two
apps"); both links are share tokens and both can be revoked and reissued from
the developer console at any time.

**Both installation links are scoped to one organization** — the signature of
each names the same scope id, the organization that owns the demo site and the
demo workspace. A judge who is not a member of it may be refused the install.
The way out is in the owner's hands: give the judge access to the demo
organization, or let the judge install from source, which `README.md` § Setup,
step 5 already describes.

### The limits this file respects

| Field | Limit | Where it comes from |
|---|---|---|
| App name | ≤ 60 characters | Atlassian's listing principles |
| App name | may not contain "app", "Atlassian", "plugin", "beta" or "add-on" | Atlassian's listing principles |
| App name | an Atlassian product name may appear inside it, but may not start it | Atlassian's listing principles |
| Tagline | ≤ 130 characters | the listing form |
| Summary | ≤ 250 characters | the listing form |
| Highlights | **exactly three** | the listing form |
| Highlight title | ≤ 50 characters | the listing form |
| Highlight summary | ≤ 220 characters | the listing form |
| Highlight screenshot | cropped, **580×330** | the listing form |
| Primary screenshot | **1840×900**, caption ≤ 220 characters | the listing form |
| Listing video | **under 30 seconds** | the listing form |

The names **"Pranata"** and **"Pranata Bitbucket"** both satisfy the name
rules: neither contains a forbidden word, and in "Pranata Bitbucket" the
product name *Bitbucket* does not start the name — which is why the name is
not "Bitbucket Pranata".

---

## Listing 1 — "Pranata"

The app that reads Jira and Confluence.

### Name

```
Pranata
```

7 characters. No forbidden word. No Atlassian product name at all.

### Tagline

```
Compile a Jira ticket into the acceptance-criteria envelope your pull request is checked against.
```

97 characters (limit 130).

### Summary

```
Pranata reads a Jira ticket and compiles its acceptance criteria into a brief. You paste the brief into the pull request, and the pull request app checks the change against it.
```

176 characters (limit 250).

### The three highlights

**1. Title**

```
Compile the brief from the ticket
```

33 characters (limit 50).

**Summary**

```
Open a Jira issue and the Pranata Brief panel compiles the acceptance criteria, the rules and the out-of-scope notes into one envelope you paste into the pull request description.
```

179 characters (limit 220).

**Screenshot** — cropped 580×330: the **Pranata Brief** panel on a Jira issue,
with the compiled envelope in a code block.

**2. Title**

```
Bug Trace names the likely owner
```

32 characters (limit 50).

**Summary**

```
A Jira bug that names a module of the change gets the people who carry the tickets about that module, the workload of each, and one click that assigns the bug to them.
```

167 characters (limit 220).

**Screenshot** — cropped 580×330: the **Pranata Trace** panel, with the named
owner and the *Assign to the owner* button.

**3. Title**

```
Confluence context, or the reason there is none
```

47 characters (limit 50).

**Summary**

```
Architecture pages are sliced section by section, so the app reads the part that matters. If a page, a scope or a permission is unavailable, it says so instead of guessing.
```

172 characters (limit 220).

**Screenshot** — cropped 580×330: the Pranata Brief panel reporting that a page is
unreadable, with the reason next to it.

### Long description

```
Pranata reads the context that lives in Atlassian — the acceptance criteria of a Jira ticket, the architecture decisions in Confluence — and puts it where a pull request can be checked against it.

Pranata is one product in two apps, because the Atlassian platform does not let one Forge app hold a pull request scope and a site scope at the same time. This is the site half: the app that reads Jira and Confluence. The pull request half is the separate "Pranata Bitbucket" listing, and both are needed to see the whole product. The two apps share no data — each has its own database and its own installation.

What this app does

The Pranata Brief panel compiles a Jira ticket into the acceptance-criteria envelope that the pull request app checks a change against: the criteria, the rules the ticket states, and what the ticket puts out of scope. Copy the envelope out of the code block of the panel and paste it into the description of the pull request. The envelope carries markers, so the pull request app reads it as a contract and not as prose.

The Pranata Trace panel answers a different question: when a bug arrives, who should look at it? It reads the module the report names, finds the people who carry the Jira issues about that module, shows their workload, and offers one click that assigns the bug to them. The assignment is made as the person who pressed it. The panel names a pull request only when this app traced the bug to one — it reads no pull request of the pull request app, which this app may not read.

Behind the panel, the app attributes a bug to the pull request that probably caused it. The pull request app leaves the trail of a merged pull request in one comment on the pull request; copy that trail into the description of the ticket and this app writes its own copy of the ownership, ranks the candidates and records the pull request that probably caused the bug. The copy lives only where you put it: a bug whose lookup finds no candidate is not attributed to a guess, and the answer is ‘unknown’.

Where the context comes from

Jira gives the ticket, its comments and the acceptance criteria. Confluence gives the architecture, read page by page and section by section rather than whole, so the app reads the part that matters. The Atlassian Teamwork Graph, when it is available, gives the curated workload view; when it is not, the app reads the same workload from Jira REST and says which source it used.

What it does when something is missing

An unavailable dependency is reported, not papered over. If the Teamwork Graph scope was declined, the app says that it fell back to Jira REST. If a Confluence page cannot be read, the panel says that the architecture context is unreadable instead of claiming the code matches the design. If Rovo is disabled, the parts of the check that need a model report "unknown" with the reason — never a pass.

Where the data lives

Everything stays in Atlassian Cloud: the Forge SQL database of the app. There is no external service and no external network call. The app declares no permission to reach anything outside the Atlassian platform.

The granular Teamwork Graph scopes — `read:graph:issue:jira` and `read:graph:user:atlassian` — need approval from an Org Admin at install time. Everything else works without them.
```

### Screenshot plan

Every primary screenshot is **1840×900**, and every caption is ≤ 220
characters. The same frames work as the three 580×330 highlight crops.

| # | Frame | Caption |
|---|---|---|
| 1 | The Pranata Brief panel on a Jira issue, the compiled envelope visible in a code block | "The ticket, compiled into the acceptance-criteria envelope. Copy it and paste it into the description of the pull request." (122 characters) |
| 2 | A Jira Bug issue with the Pranata Trace panel open, the likely owner named with their workload | "The Pranata Trace panel names the likely owner of a bug: the people who carry the Jira issues about the module the report names." (128 characters) |
| 3 | The Pranata Trace panel with *Assign to the owner* visible | "One click assigns the bug to that person, as the person who pressed it." (71 characters) |
| 4 | The panel reporting that a Confluence page is unreadable, with the reason | "When a dependency is unavailable the app says so, with the reason. It never reports a pass it could not prove." (110 characters) |
| 5 | The same panel reporting that the workload came from the Jira REST fallback | "If the Teamwork Graph scope was declined, the workload is read from Jira REST instead, and the panel says where it came from." (125 characters) |

### The listing video (under 30 seconds)

The listing's own video is a **different thing** from the five-minute Codegeist
demo. It is a single short pass over the two panels, no narration, no claim
that is not on the screen.

| Second | Frame | On-screen |
|---|---|---|
| 0–6 | A Jira issue, the Pranata Brief panel opening | the ticket's acceptance criteria compile into the envelope |
| 6–12 | the envelope copied out of the code block, then a pull request description carrying it | the brief is pasted into the pull request |
| 12–19 | a Jira Bug with the Pranata Trace panel open | the likely owner is named, with their workload |
| 19–25 | *Assign to the owner* pressed | the bug is assigned |
| 25–30 | the Pranata Check panel of the other app, showing a check that reports what it could not read | the degradation, said out loud |

**25–30 s is the last frame.** The video must stay under 30 seconds.

### End User License Agreement

The listing field takes a URL. The EULA is the Terms of Service of the
publisher, and the same document serves both listings:

```
https://github.com/maziazi-labs/pranata-policies/blob/main/TERMS.md
```

### Marketplace app documentation

```
https://github.com/maziazi-labs/pranata-policies/blob/main/README.md
```

The policies repository holds the Privacy Policy, the Terms of Service and the
support page — one document set, with a clearly marked section per app.

### Partner support information

| Field | Value |
|---|---|
| Support channel | `maziazidev@gmail.com` |
| Support hours | Monday to Friday, 08:00–17:00 WIB (UTC+7) |
| Support page | `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md` |
| Response time | 2 business days (normal), 1 business day (severity 1) |
| Vendor | Maziazi Labs |

### Privacy & Security tab

| Question | Answer |
|---|---|
| Where does the data live? | In Atlassian Cloud, in the app's own Forge SQL database (`@forge/sql`). This app does not use the key-value store at all: the brief it compiles is read fresh each time, and the record of what it has already attributed is the decision log in the database. |
| Does the app reach anything outside Atlassian? | No. The app declares no `permissions.external` block and makes no request to any host outside the Atlassian platform. It runs on Atlassian's own serverless runtime (*Runs on Atlassian*). |
| What does the app read? | Jira issues, their comments and their acceptance criteria (`read:jira-work`); Confluence pages, read section by section (`read:page:confluence`); and, where an Org Admin has approved the granular scopes, Teamwork Graph queries about the Jira work items assigned to a person (`read:graph:issue:jira` and `read:graph:user:atlassian`). |
| What does the app write? | Three kinds of row in its own database: the decision log (`delivery_event` — the type of each decision, when it happened, and a short detail); the bug history of each file (`file_bug_history` — how many times a file has been blamed and when); and, when a person carries the trail of a merged pull request into the ticket, the ownership trail of that pull request (`pr_ownership` — the pull request, its author, its approver, the ticket it carried and the files it changed — and `pr_ownership_file`, the file of each pull request). And one write to Jira: the assignment, made as the person who pressed it (`write:jira-work`). |
| Does it collect personal data? | Yes, and the personal data declaration in the developer console is **Yes** for this reason. The app reads the identity of people who are already involved in the work it reads — a Jira account id and a display name of an assignee or a commenter — to name the likely owner of a bug and to show that owner's workload. When a person carries the trail of a merged pull request into the ticket, the app also holds the **Bitbucket account id of the author of that pull request and of one approver of it**; the account id of the author travels to the model with the candidates of the attribution, so that the answer can say which account wrote the change. That is the account id and not a display name: the app never looks the person up. It keeps no profile of a person of its own: it creates no account, records no preferences, and does not follow anyone. The Jira-side review of a bug is the one place where a display name reaches the model. |
| How long is it kept? | The three kinds of row above have **no automatic expiry**. They stay in the database of your site until you ask for them to be deleted, or until the app is uninstalled from the site — uninstalling removes the app's Forge storage. This is stated plainly rather than overstated. |
| Is the data shared with a third party? | No. There is no third party. |
| Encryption in transit and at rest? | Atlassian Cloud, under Atlassian's own encryption and access controls. |
| Privacy policy | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |

### The three honest notes

A reviewer reads these as defects if they are missing. They are in the long
description above, and they belong in the answer to any question about what
the app does when a dependency is unavailable.

1. **Without Rovo, or without AI credits, the AI part of a check reports
   `unknown` — never a pass.** The deterministic part keeps working, and the
   merge gate keeps answering. The app never reports a pass it could not
   prove.
2. **The merge check needs a plan that has custom merge checks.** On a plan
   without them, Bitbucket answers *"upgrade to Premium to add check"*, the
   check is never added, and the gate never runs. On a plan that has them but
   not the *Required* option, the check reports and never blocks the merge.
3. **The granular Teamwork Graph scope needs Org Admin approval.** Declined,
   the app falls back to the Jira REST and says where the data came from.

---

## Listing 2 — "Pranata Bitbucket"

The app that reads pull requests.

### Name

```
Pranata Bitbucket
```

17 characters. No forbidden word. The product name *Bitbucket* appears inside
the name, and it does not start it.

### Tagline

```
Check a pull request against its acceptance criteria, hold the merge, and record who owns what.
```

95 characters (limit 130).

### Summary

```
Pranata checks a pull request against the acceptance criteria of its ticket, orders the reading by risk, holds the merge when a deterministic check fails, and records merge ownership.
```

183 characters (limit 250).

### The three highlights

**1. Title**

```
A check that holds the merge
```

28 characters (limit 50).

**Summary**

```
Acceptance criteria, test evidence and mixed intent are checked before review. The merge check holds the merge when a deterministic check fails, and reads only the key-value store.
```

180 characters (limit 220).

**Screenshot** — cropped 580×330: the Pranata Check panel with a failing
deterministic finding, and the merge check holding the merge.

**2. Title**

```
A reading guide ordered by risk
```

31 characters (limit 50).

**Summary**

```
The lead sees the files ordered by risk and the drift of the ticket, then decides with two clicks: approve and split the rest, or send back with a fix plan.
```

156 characters (limit 220).

**Screenshot** — cropped 580×330: the *Decide* modal with the two actions visible.

**3. Title**

```
Overlapping work, and merge ownership
```

37 characters (limit 50).

**Summary**

```
The overlap radar names the files two pull requests share when main moves. The hourly sweep reminds a pull request that has gone quiet. A merge is recorded as ownership.
```

169 characters (limit 220).

**Screenshot** — cropped 580×330: the overlap radar comment on a pull request,
naming the files it shares with the merged one.

### Long description

```
Pranata gives a pull request the context it is missing, checks it against the acceptance criteria of its ticket, and holds the merge when a deterministic check fails.

Pranata is one product in two apps, because the Atlassian platform does not let one Forge app hold a pull request scope and a site scope at the same time. This is the pull request half: the app that reads Bitbucket. The site half — the app that reads Jira and Confluence — is the separate "Pranata" listing, and both are needed to see the whole product. The two apps share no data — each has its own database and its own installation.

What this app does

Check. When a pull request is opened or updated, the app checks the acceptance criteria the pull request carries against the change: which criteria are covered, which changed files have a test beside them, and whether the diff mixes two intents. The findings are written on the pull request, and a status card carries the same verdict in one line.

The merge gate. The app registers a Bitbucket merge check. When it holds, the merge is held. The gate reads the key-value store and nothing else — no model call, no external request, no database query — so it answers inside the deadline the platform gives it.

Decide. The lead does not have to read the whole diff. The app orders the files by risk, names the drift of the ticket against the pull request, and offers two actions: approve and split the rest, or send back with a fix plan. Both take two clicks: the first proposes, the second decides and posts the follow-up.

Watch. When main moves, the overlap radar tells an author which files their open pull request shares with the one that was just merged, so the rebase happens early. The hourly sweep reminds a pull request that has been quiet for six hours, once, and reports the one that has been quiet for a day.

Trace. A merge is recorded as compact ownership in Forge SQL: who merged what, and which files it touched. The same trail is left in one comment on the pull request, as a block of text you copy into the ticket of a bug — the app that reads Jira may not read Bitbucket, and you are the carrier. The bug history of a file is written by the other app, in its own database, so the risk ranking of this app weighs the files by the history this app holds — and this app holds no bug history of its own.

The Rovo assistant and the MCP tools

A conversational assistant reads the cached verdict of the check, so a question in Rovo Chat costs nothing beyond the run that produced the answer. Three MCP tools let an agent ask for the same answers directly: the clearance of a pull request, a reading guide, and a probable-cause search. Each answers in a compact form, and each states its limits.

What it does when something is missing

An unavailable dependency is reported, not papered over. If Rovo is disabled, or the AI credits are exhausted, the AI part of the check reports "unknown" with the reason — never a pass — while the deterministic part keeps running. If the ticket cannot be read, the check says the ticket is unreadable instead of guessing what it said. The app never reports a pass it could not prove.

Where the data lives

Everything stays in Atlassian Cloud: the key-value store and the Forge SQL database of the app. There is no external service and no external network call. The app declares no permission to reach anything outside the Atlassian platform.

This app may not read Jira, Confluence or the Teamwork Graph — the platform does not allow a pull request scope and a site scope in one app. It asks for no site scope at all. This is the platform's rule, not a limitation of the product, and it is why the criteria of the ticket travel to the pull request as a brief that the site app compiles and the reviewer pastes in.
```

### Screenshot plan

Every primary screenshot is **1840×900**, and every caption is ≤ 220
characters. The same frames work as the three 580×330 highlight crops.

| # | Frame | Caption |
|---|---|---|
| 1 | The Pranata Check panel, a deterministic finding, the status card with the same verdict in one line | "What the check could prove from the diff and the repository: a changed source file with no changed test beside it." (114 characters) |
| 2 | The merge check on the pull request, holding the merge | "The merge check holds the merge when a deterministic check fails. It reads the key-value store and nothing else." (112 characters) |
| 3 | The Lead modal, the two actions visible | "Two clicks: the first proposes, the second decides and posts the follow-up as a pull request comment." (101 characters) |
| 4 | The overlap radar comment on a pull request, naming the shared files | "When main moves, the radar names the files the two pull requests share, so the rebase happens early." (100 characters) |
| 5 | The Pranata Check panel reporting that the ticket is unreadable, with the reason | "What the app cannot see, said out loud: the ticket is unreadable in this app, and the check says why." (101 characters) |

### The listing video (under 30 seconds)

| Second | Frame | On-screen |
|---|---|---|
| 0–7 | a pull request, the Pranata Check panel opening | the deterministic finding and the status card |
| 7–13 | the merge check on the pull request | the merge is held |
| 13–19 | the Lead modal | the two actions, nothing decided yet |
| 19–25 | a pull request with the overlap radar comment | the shared files are named |
| 25–30 | the Pranata Check panel reporting an unreadable ticket | the degradation, said out loud |

**25–30 s is the last frame.** The video must stay under 30 seconds.

### End User License Agreement

```
https://github.com/maziazi-labs/pranata-policies/blob/main/TERMS.md
```

### Marketplace app documentation

```
https://github.com/maziazi-labs/pranata-policies/blob/main/README.md
```

### Partner support information

| Field | Value |
|---|---|
| Support channel | `maziazidev@gmail.com` |
| Support hours | Monday to Friday, 08:00–17:00 WIB (UTC+7) |
| Support page | `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md` |
| Response time | 2 business days (normal), 1 business day (severity 1) |
| Vendor | Maziazi Labs |

### Privacy & Security tab

| Question | Answer |
|---|---|
| Where does the data live? | In Atlassian Cloud — the key-value store (`@forge/kvs`) and the Forge SQL database (`@forge/sql`) of the app. |
| Does the app reach anything outside Atlassian? | No. The app declares no `permissions.external` block and makes no request to any host outside the Atlassian platform. It runs on Atlassian's own serverless runtime (*Runs on Atlassian*). |
| What does the app read? | Pull requests — their metadata and their diffs (`read:pullrequest:bitbucket`) — and repositories (`read:repository:bitbucket`). It reads no site: the platform forbids a pull request scope and a site scope in one app. |
| What does the app write? | Comments on the pull request (`write:pullrequest:bitbucket`), rows in its own Forge SQL database, and these kinds of key-value record: the state of the check for each pull request, the cached answers of the model, the line of the audit of a forgetting (`forget:audit:` — the kind of scope that was forgotten, the repository when it was one repository, the account that asked and the moment; **kept 365 days**), and the record of a proposal of a forgetting (`forget:proposal:` — the scope that was proposed, the account that asked, the moment and the id of the proposal; **kept 1 day**). |
| Does it collect personal data? | Yes, and the personal data declaration in the developer console is **Yes** for this reason. The app stores the Bitbucket account id of the author of a merged pull request and of one approver, and may store a hint of who a pull request would be assigned to. The identity it keeps is that of people who already appear in the work it reads. It creates no account, records no preferences, and does not follow anyone. |
| How long is it kept? | The cached model answers and the cached reading guides are written with a **7-day** expiry, the "the answer was cut off" marker with **1 hour**, and the index of the open pull requests with **30 days**; the state, the changed paths and the reminders of one pull request are deleted when that pull request is merged or declined. The line of the audit of a forgetting (`forget:audit:`) is kept for **365 days**, and the record of a proposal of a forgetting (`forget:proposal:`) for **1 day** — the platform expires both on its own schedule, not at that exact moment. The database rows — `pr_ownership`, `pr_ownership_file`, `delivery_event`, `file_bug_history` — have **no automatic expiry**: they stay until you ask for them to be deleted, or until the app is uninstalled from the site. This is stated plainly rather than overstated. |
| Who can ask for the data to be deleted? | Two clicks in the panel of the pull request. The trail of that pull request is forgotten for anybody who may read it; the trail of a whole repository, and every row the app holds on the site, only for an administrator of the workspace — a right the app reads from the platform **as the person who asked**, never from its own permissions. The second click is refused unless the app holds the record of the first one, and that record is spent by the confirmation. A request that removes more than one pull request writes a line of the audit into the key-value store, which is not part of what it removes, before it removes anything. |
| Is the data shared with a third party? | No. There is no third party. |
| Encryption in transit and at rest? | Atlassian Cloud, under Atlassian's own encryption and access controls. |
| Privacy policy | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |

### The three honest notes

The same three notes as in listing 1, because the same code answers them:

1. **Without Rovo, or without AI credits, the AI part of a check reports
   `unknown` — never a pass.**
2. **The merge check needs a plan that has custom merge checks.** On a plan
   without them Bitbucket answers *"upgrade to Premium to add check"* and the
   gate never runs.
3. **The granular Teamwork Graph scopes need Org Admin approval** — they
   are the site app's, so this app asks for none, and the site app falls back
   to the Jira REST and says where the data came from.

---

## The Privacy & Security tab, and the steps to resubmit

**The state of the two listings, as observed on 2026-12-12.**

| Listing | Ticket | State |
|---|---|---|
| *Pranata* — the site app (Jira, Confluence) | `ECOHELP-196000` | *Waiting for Atlassian* |
| *Pranata Bitbucket* — the pull request app | `ECOHELP-195876` | *Waiting for Atlassian* |

Both tickets were opened after the Marketplace **rejected** *Pranata* on
2026-12-11 — the rejection and its required actions are written down below.
The two older AMS tickets, `ECOHELP-195842` (the Forge security questionnaire)
and `ECOHELP-195843` (partner verification), belong to **that rejected
submission** and are the tickets the steps below name. They are not the
tickets of the current listings: those are `ECOHELP-196000` and
`ECOHELP-195876`.

The Marketplace rejected **Pranata** on 2026-12-11. The ticket names three
required actions that were still open — partner verification, the Privacy &
Security tab of the listing, and the Forge security questionnaire — and one
blocker from the AMS security scan. The answers to the Privacy & Security tab
are written down below, in the order the form asks them, so that they can be
transcribed in one sitting.

The answers are the same for both listings except where a row says otherwise.

### The answers, for both listings

| The form asks | The answer |
|---|---|
| What data does this app collect, and what does it use it for? | **Pranata** reads a Jira ticket, its comments and its acceptance criteria, and reads Confluence pages. It compiles them into a *brief* — the acceptance criteria of the ticket, the rules that apply to them and what is out of scope — so that a reviewer can see, in one place, what a change is measured against. To name the likely owner of a bug it also reads the work items assigned to a person: it asks the Teamwork Graph for them and falls back to the Jira REST API, and the panel says where the workload came from. **Pranata** then records three kinds of row of its own — the decision log (`delivery_event`), the bug history of a file (`file_bug_history`), and, when a person carries the trail of a merged pull request into the ticket, the ownership trail of that pull request (`pr_ownership`, `pr_ownership_file`). **Pranata Bitbucket** reads a pull request, its diff and its repository, and compares the change against the acceptance criteria of the ticket it names. It then records the decision log (`delivery_event`) and the ownership trail of a pull request (`pr_ownership`, `pr_ownership_file`), and leaves the same trail in one comment on the pull request, as text a person copies into the ticket of a bug. Each app has its own database, so a row one app writes is not in the other's: the acceptance criteria and the trail of a pull request cross between the two apps as text that a person carries. |
| Where is that data stored? | In Atlassian Cloud, in the app's own Forge storage. **Pranata** stores its rows in its own Forge SQL database (`@forge/sql`); it does not use the key-value store at all — the brief is read fresh each time, and the record of what it has already attributed is the decision log in the database. **Pranata Bitbucket** uses both: the key-value store (`@forge/kvs`) holds the state of a check, the cached answers of the model, the line of the audit of a forgetting (`forget:audit:`) and the record of a proposal of a forgetting (`forget:proposal:`), and its Forge SQL database holds the ownership trail and the decision log. |
| Is any of it sent to a third party? | No. There is no third party. The app declares no `permissions.external` block, makes no request to any host outside the Atlassian platform, and runs on Atlassian's own serverless runtime (*Runs on Atlassian*). The model calls go through Atlassian's own `@forge/llm` interface, so the text they send stays inside Atlassian Cloud. |
| How is the data encrypted at rest and in transit? | By Atlassian Cloud, under Atlassian's own encryption and access controls. The apps add no encryption of their own and hold no key. |
| What accounts does this app use for authentication, and what permissions does it request? | Atlassian's own identity — the apps create no account of their own. **Pranata** reads every site it reads **as the person looking at the panel**: the issue, its comments, its remote links, the Confluence page the ticket links to, the search of the issues that mention a module, the Teamwork Graph read of the assigned work items with its Jira REST fallback, and the one write — the assignment the panel offers, written as the person who pressed it. The app's own grant is used by nothing in it, because the checks run in the other app and no trigger of this one reads a site; a read made with the app's own grant would answer for a person who may not read the ticket. **Pranata** asks for `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:graph:issue:jira` and `read:graph:user:atlassian` — the last two granular Teamwork Graph scopes that need an Org Admin to approve, and when the graph read does not come back, the app falls back to the Jira REST API and says where the data came from. **Pranata Bitbucket** runs its checks on the pull request event, where there is no person to answer as, so **most** of its reads run **as the app** under the app's own grant; the read that asks whether the caller may see the pull request is made **as the person** who is asking, because that is the question it answers, and the approval and the comment a Lead makes are written **as that Lead**, because they are the Lead's own acts. It asks for `read:pullrequest:bitbucket`, `read:repository:bitbucket` and `write:pullrequest:bitbucket`, and it reads no site, because the platform forbids a pull request scope and a site scope in one app. Neither app holds a pull request scope and a site scope at the same time. |
| Does the app collect personal data? | Yes — and the personal data declaration in the developer console is **Yes** for that reason. **Pranata** reads the identity of people already involved in the work it reads (a Jira account id and the display name of an assignee or a commenter) to name the likely owner of a bug and to show that owner's workload. **Pranata Bitbucket** stores the Bitbucket account id of the author of a merged pull request and of one approver. **Pranata** stores those same two Bitbucket account ids as well, when the trail of a merged pull request is carried into the ticket; the account id of the author travels to the model with the candidates of the attribution. Neither app creates an account of its own, records a person's preferences, or follows anyone. |
| How long is it kept, and how do I get it deleted? | **Pranata**: the rows above have **no automatic expiry** — they stay in the database of your site until you ask for them to be deleted, or until the app is uninstalled from the site, because uninstalling removes the app's Forge storage. **Pranata Bitbucket**: the cached model answers and the cached reading guides are written with a **7-day** expiry, the "the answer was cut off" marker with **1 hour**, and the index of the open pull requests with **30 days**; the state, the changed paths and the reminders of one pull request are deleted when that pull request is merged or declined. The line of the audit of a forgetting (`forget:audit:`) is kept for **365 days**, and the record of a proposal of a forgetting (`forget:proposal:`) for **1 day** — the platform expires both on its own schedule, not at that exact moment. Its database rows have **no automatic expiry** — they stay until you ask for them to be deleted, or until the app is uninstalled from the site. A request to the support address below is answered by deleting the rows. The panel of a pull request forgets the trail itself, in two clicks: the trail of that pull request for anybody who may read it, and the trail of a whole repository — and every row of the app — for an administrator of the workspace, a right the app reads from the platform as the person who asked. The second click is refused unless the app holds the record of the first one, and that record is spent by the confirmation. Those two clicks reach the copy of the trail that the pull request app holds; the copy the site app holds is a row of the site app's own database, and it goes only when that database goes — a request to the support address below, or the uninstall of the site app. This is stated plainly rather than overstated. |
| What is the support contact, and the security contact? | The same address for both: `maziazidev@gmail.com`, Monday to Friday, 08:00–17:00 WIB (UTC+7), with a reply within 2 business days (1 business day for a severity-1 report). The support page is `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md`. The security contact is the same address. |
| Where is the privacy policy? | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |

Two of those answers name the scopes the site app holds, and they have to
agree with its manifest. **Pull request #160 (issue #153) has merged** — on
2026-12-11 — and it removed `read:graph:team:atlassian` — the scope the app
never used — and `storage:app`, together with the code that needed it. The site
app now holds two Teamwork Graph scopes, `read:graph:issue:jira` and
`read:graph:user:atlassian`, as the answer above says.

### The six steps, in the order that leaves the submission consistent

Each step says where to go and what to do. Steps 1, 2 and 4 happen inside
Atlassian's own portals; the worker cannot perform them.

1. **Read the AMS vulnerability findings and answer each one.** The findings
   live in a private Atlassian project — *Atlassian Marketplace Security
   (AMS)* — which the worker cannot read. Open the project (if you do not
   have access, ask your organization's security contacts, or follow
   Atlassian's instructions for AMS access linked from the ticket). For each
   finding: if it names a package that the repository now fixes, answer it
   with what changed; if it is a false positive, move the ticket to
   **"Atlassian Input Requested"** and explain the reasoning in the comments.
   The dependency class the repository can answer for itself is fixed by
   issue #152 (npm `overrides` for `prosemirror-view`, `css-what`,
   `minimatch`, `glob` and `cross-spawn`). **Pull request #157 must merge
   before the resubmission**: once it does, `npm audit --package-lock-only` reports 0
   vulnerabilities in the repository and in a standalone install of each
   app-level manifest; until then `npm audit --package-lock-only` reports 17
   vulnerabilities in the repository (7 moderate, 9 high, 1 critical), of which
   16 are in production dependencies
   (`npm audit --package-lock-only --omit=dev`) — the seventeenth,
   `cross-spawn`, is a development dependency.
2. **Complete the Forge security questionnaire.** In the ticket
   `ECOHELP-195842`, use *Marketplace Security* in the top-right bar and
   select the **Forge** tab, answer the questionnaire and click *Submit for
   review*. The worker cannot open that tab.
3. **Fill the Privacy & Security tab of the listing.** In the developer
   console, open the app's listing and its **Privacy & Security** tab, and
   transcribe the answers above — the ones for that listing. The listing's
   privacy-policy field takes the URL of the Privacy Policy. Do this for
   **both** listings.
4. **Complete partner verification.** The ticket `ECOHELP-195843` asks for
   it. The worker cannot run that flow; it needs the publisher's legal
   details and a signed agreement.
5. **Check the *Compatible Atlassian apps* field of each listing** — **Jira**
   for *Pranata*, **Bitbucket** for *Pranata Bitbucket*. A listing that names
   the wrong product is rejected on its own.
6. **Resubmit the app** from the developer console. The worker does not
   click *Submit for review*; the human does.

### The policy URLs have to be live and reachable

The listing's privacy-policy, terms-of-service and support fields are checked
by opening them. The published documents are:

| Document | URL |
|---|---|
| Privacy policy | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |
| Terms of service | `https://github.com/maziazi-labs/pranata-policies/blob/main/TERMS.md` |
| Support page | `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md` |
| Marketplace app documentation | `https://github.com/maziazi-labs/pranata-policies/blob/main/README.md` |
| Trust centre | `https://github.com/maziazi-labs/pranata-policies/blob/main/TRUST.md` |

Open each one before the resubmission. If a link 404s, the listing is rejected
on that alone.

### Who does what

The **human** performs every step above, because every one of them is a click
inside a portal the worker has no account for: the private AMS project, the
ticket's Forge tab, the listing's Privacy & Security tab, the
partner-verification flow, and the resubmission itself.

The **worker** has done the part that lives in the repository, in four pull
requests, all merged on 2026-12-11: the dependency vulnerabilities the scan
names (#157, issue #152), this document (#159, issue #154), the scopes the
site app declared and never used (#160, issue #153), and the Teamwork Graph
scope the assigned-work read needed (#161, issue #158). What is left inside
the AMS project — a finding that names a package the repository does not know
about — becomes a new issue of its own (issue #155).

### No numbers were measured

Nothing in this section quotes a latency, a time saved or a throughput. The one
latency figure the repository has is the duration of the check handler — the
cold run took **18667 ms** and the warm run **7804 ms**, and the cache answered
**10863 ms** faster, 58 % of the duration of the cold run — and it is written
down in `docs/MEASUREMENT-LOG.md` § 3. No figure of a time saved and no figure
of the credits of a run appears anywhere in this file, because neither has been
measured: the credits are the AI meter of the platform, the only source of
truth for a credit, and it has not been read.

---

## The deploy rule — the site app is a major version in development

```
$ cd apps/site && forge lint
The linter checks the app code for known errors. Warnings are issues you should fix, but they won't stop the app code from building.
Press Ctrl+C to cancel.

apps/site/manifest.yml
0:0     approval This deployment triggers a major version upgrade in the default environment because: Change due to scope modification
For more information, see: https://go.atlassian.com/forge-major-app-version-upgrades  MAJOR_VERSION_RULE

⚠ 1 issue (0 errors, 0 warnings, 1 approval)
  Issue found is not automatically fixable with forge lint.
```

The linter prints the absolute path of the manifest it reads; here that path is
written relative to the root of the repository.

```
$ cd apps/site && forge settings list
┌─────────────────────┬──────────────────────────────────────────────────────────────────┬─────────────┐
│ Setting             │ Description                                                      │ Value       │
├─────────────────────┼──────────────────────────────────────────────────────────────────┼─────────────┤
│ usage-analytics     │ Allow Forge to collect CLI usage and error reporting information │ false       │
├─────────────────────┼──────────────────────────────────────────────────────────────────┼─────────────┤
│ default-environment │ Change your default development environment                      │ development │
├─────────────────────┼──────────────────────────────────────────────────────────────────┼─────────────┤
│ seasonal-effects    │ Enable custom spinner effects                                    │ true        │
├─────────────────────┼──────────────────────────────────────────────────────────────────┼─────────────┤
│ proxy               │ Configure proxy for all Forge CLI network requests               │ Not set     │
└─────────────────────┴──────────────────────────────────────────────────────────────────┴─────────────┘
```

```
$ cd apps/site && forge lint -e production
The linter checks the app code for known errors. Warnings are issues you should fix, but they won't stop the app code from building.
Press Ctrl+C to cancel.

No issues found.

```

**The lint compares the manifest against the last deployed version of the
environment, and the two environments differ.** The default environment is
the development one, so the output above is the development one. The last
development version is the major version 2 (deployed 2026-12-04T03:21:29.024Z)
and it still carries the six scopes the manifest had before the two changes
below, so the next **development** deploy of the site app is a major version
upgrade and needs `forge deploy --approve MAJOR_VERSION_RULE`. The last
production version is the major version 3 (deployed 2026-12-11T03:52:34.220Z)
and it already carries exactly the five scopes the manifest declares, so **a
production deploy of the site app today is a minor version** and needs no
approval.

**The bump is not a choice made at deploy time — it follows from two scope
changes: PR #160 (issue #153) removed `read:graph:team:atlassian` and
`storage:app`, and PR #161 (issue #158) added `read:graph:user:atlassian`.
The platform counts the removal of a scope and the addition of one as the
same trigger.** The pull request app lints clean in both environments — the
`forge lint` in `apps/bitbucket` reports `No issues found.` — so its deploy
is a minor version in either of them.

**The listing is not live yet**: `docs/RUBRIC-EVIDENCE.md` records the two
listings as *submitted* — the site app on `ECOHELP-196000`, the pull request
app on `ECOHELP-195876`, both *Waiting for Atlassian* — and the earlier
submission as *rejected on 2026-12-11*. The section *"The six steps, in the
order that leaves the submission consistent"* is the work that rejection
asked for — the AMS answers, the Forge security questionnaire, the Privacy &
Security tab and partner verification — and the resubmission that followed
it. The decision to deploy, or to wait, belongs to the owner; the rule is
written down here so that nobody deploys the site app by accident.

### The order to follow if the site app must be deployed before 22 December 2026

Every step below is the human's: a deploy and a click in the developer
console are not the worker's.

1. **Deploy the pull request app first.** It lints clean in both
   environments, so it is a minor version.
2. **Then deploy the site app to production** (`forge deploy -e production`).
   It is a minor version, because the production major version already
   carries the scopes of the manifest. If a scope changes before that
   deploy, the deploy becomes a major version and needs
   `--approve MAJOR_VERSION_RULE`.
3. **Comment on the ticket of the site app's listing** — `ECOHELP-196000`, the
   one `docs/RUBRIC-EVIDENCE.md` names for it — with the new version and the
   reason: that the deployed version
   now carries the scopes of the manifest, because the two scope changes of
   #160 and #161 are already in the production major version 3. Whoever reads
   the resubmission then reads the deploy in the ticket instead of discovering
   it in the console.
4. **Check the listing for a version it names** — in the developer console,
   open the app's listing — so the listing and the console agree on what is
   deployed.
5. **Check the two installation links again** (`README.md` § setup, step 8):
   they are scoped to one organization, and they are share tokens that the
   developer console can revoke and reissue at any time — so this is a check
   of the links, not of the deploy.
6. **Do not resubmit or touch the pull request app's listing** in the same
   breath — one change per review, so a reset is traceable to one cause.

If the site app does **not** have to be deployed before the deadline, the
safer order is the opposite one: leave it alone until Atlassian has answered
the resubmission, because that answer is worth more than the deploy.

---

## The Codegeist 2026 submission

Codegeist 2026 (*Apps for Software Teams*), with the bonus categories *Best
Agents*, *Atlassian MCP*, *Teamwork Graph* and *Marketplace*.

### The installation-link field

The submission form has **one** field for an installation link. It takes the
**public Sharing evaluation link** of the app the judges install first, which
is the pull request app — the core of the product (verified outside the
authoring organisation on `2026-12-19`, see `docs/MEASUREMENT-LOG.md` § 6):

```
https://developer.atlassian.com/console/install/4aa12408-e355-438e-9b8a-8f67ddb321cd?signature=…&product=bitbucket
```

The full, copy-ready signed link is in `README.md` § Judge Evaluation and
`docs/MEASUREMENT-LOG.md` § 6 — it is a long signed token and must be copied
whole. (Apps under Marketplace review cannot use public Sharing links, so the
submission carries the verified unlicensed evaluation copies.)

### The testing-instructions field

The second link — the site app — plus the setup steps of **both** apps. The
full text to paste:

```
Pranata is one product in two apps, because the Atlassian platform does not let one Forge app hold a pull request scope and a site scope at the same time. Both apps are needed.

Install the second app (Jira and Confluence — verified public Sharing evaluation copy; copy the full signed URL from README.md § Judge Evaluation or docs/MEASUREMENT-LOG.md § 6) from this link:
https://developer.atlassian.com/console/install/ee18bfa7-00a1-4748-b4e2-48d2477ecf54?signature=…&product=jira&product=confluence

Then:
1. Install the pull request app into your Bitbucket workspace from the installation link above, and the site app into your Jira site from the link in this field.
2. The site app must be installed into JIRA. Installing it into Confluence is not enough: the Teamwork Graph API is available on a Jira site.
3. An Org Admin must approve the granular Teamwork Graph scopes read:graph:issue:jira and read:graph:user:atlassian. If they are declined, the app falls back to the Jira REST and says where the workload came from — everything else works.
4. Seed the data: a Jira ticket with explicit acceptance criteria, a Confluence page that matches the module keywords, and a Bitbucket repository with a tests/ directory.
5. Enable the merge check: Workspace settings -> Workflow -> Custom merge checks -> Enable (this is the workspace-level control), and then Repository settings -> add the check for a target branch (this repository-level step is what actually runs it). Custom merge checks need a plan that has them; on a plan without them Bitbucket answers "upgrade to Premium to add check" and the gate never runs.
6. Stage the brief in the pull request: open the Jira issue, open the Pranata Brief panel, copy the envelope out of the code block of the panel, and paste it into the description of the pull request, markers included. A plain section works as well:
   ## Acceptance Criteria (PROJ-114)
   - [ ] [AC-1] Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.
   - [ ] [AC-2] Currency conversion logic must remain in src/billing/.
7. Open a pull request in the seeded repository that names the seeded Jira ticket. The Pranata panel answers on the pull request.

Rovo must be active on your site for the AI features to run. If Rovo is disabled, the deterministic checks and the merge gate continue to operate and the AI checks report "unknown" with the reason.
```

### The submission title

```
Pranata — PR Context Engineering for Atlassian
```

46 characters.

### The submission tagline

```
Check a pull request against the acceptance criteria of its ticket, hold the merge, and record who owns what.
```

109 characters.

---

## The Devpost submission

Devpost: https://codegeist2026.devpost.com/

### Title

```
Pranata — PR Context Engineering for Atlassian
```

46 characters.

### Tagline

```
Check a pull request against the acceptance criteria of its ticket, hold the merge, and record who owns what.
```

109 characters.

### Description

```
Pranata gives a pull request the context it is missing.

The context of a pull request lives in Jira (the ticket, the acceptance criteria) and in Confluence (the architecture decisions), while the review happens in Bitbucket. Pranata bridges that gap across a four-stage loop: Check, Decide, Watch, Trace.

Check. When a pull request is opened or updated, Pranata checks it against the acceptance criteria of its ticket: which criteria are covered, which changed files have a test beside them, and whether the diff mixes two intents. Only deterministic failures hold a merge; the AI findings are advisory. The gate reads a key-value store and nothing else, so it answers inside the deadline the platform gives it.

Decide. The lead does not have to read the whole diff. The files arrive ordered by risk, the drift of the ticket against the pull request is named, and two actions are offered: approve and split the rest, or send back with a fix plan. Both take two clicks — the first proposes, the second decides.

Watch. When main moves, the overlap radar tells an author which files their open pull request shares with the one that was just merged. The hourly sweep reminds a pull request that has gone quiet.

Trace. A merge is recorded as compact ownership in Forge SQL, and its trail is left in a comment on the pull request that you copy into the ticket of a bug, so the app that reads Jira can attribute the bug to the pull request that probably caused it. The history of the files that carried a bug is kept in the app that attributes the bug, in its own database, and the risk ranking of the pull request app weighs the history that app holds. A Jira bug that names a module gets the likely owner — the people who carry the tickets about that module — and one click that assigns it to them.

What is honest about it

Pranata is two apps, because the Atlassian platform forbids one Forge app from holding a pull request scope and a site scope at the same time. Both are needed, and both are published.

It runs entirely on Atlassian's own serverless runtime. There is no external service and no external network call: everything lives in Atlassian Cloud, in the key-value store and the Forge SQL database of the app.

When a dependency is unavailable, the app says so. If Rovo is disabled or the AI credits are exhausted, the AI part of the check reports "unknown" — never a pass — while the deterministic part keeps working. If the ticket cannot be read, the check says the ticket is unreadable instead of guessing what it said.

The links

The pull request app installs into a Bitbucket workspace. The site app installs into a Jira site. Both links are in the submission's installation and testing-instruction fields.

The repository is public (https://github.com/maziazi-labs/pranata); the privacy policy, the terms of service and the support page are public as well.
```

### Links

| Field | Value |
|---|---|
| Repository | public — `https://github.com/maziazi-labs/pranata` |
| Privacy policy | `https://github.com/maziazi-labs/pranata-policies/blob/main/PRIVACY.md` |
| Terms of service | `https://github.com/maziazi-labs/pranata-policies/blob/main/TERMS.md` |
| Support page | `https://github.com/maziazi-labs/pranata-policies/blob/main/SUPPORT.md` |

---

## The order of the work

The listing is **locked while it is under review** — Atlassian's own page says
*"I can't edit my listing during the review process"*. So the clean-install
check (issue #26) must happen **before** *Submit for review*, not after: a
broken fresh install cannot be corrected in the listing while the reviewer is
reading it.

| # | Step | Who | Why it is here |
|---|---|---|---|
| 1 | Fill the vendor **Details** tab: support channel and support hours | the human | the listing inherits the vendor record |
| 2 | Link the two Forge apps on the vendor **Apps** tab | the human | a listing can only be created for an app that is linked |
| 3 | Release a version of each app in the developer console | the human | the listing form asks for a released version; the Forge CLI 15.1.0 has no `forge release` command |
| 4 | Create the two listings with the copy above | the human | the form is locked after the submit |
| 5 | Run the clean-install checklist (issue #26) | the human | a listing cannot be edited during the review |
| 6 | **Submit for review** | the human | the review takes 5–10 business days. Against the deadline of 22 Dec 2026, 12:00 pm PT, a submission on **4 Dec** is safe against the whole range (a decision on 11 Dec at five days, on 18 Dec at ten); a submission on **11 Dec** is only safe if the review takes the faster half — at ten days the decision falls on 25 Dec, after the deadline |
| 7 | Record the demo and submit Devpost | the human | in parallel with the review — it is a Codegeist deliverable, not a listing prerequisite |

Steps 1–4 and 6 are the human's: they live in the developer console and in
the Marketplace, and they need the vendor account. Step 5 is on a second
Atlassian account. Step 7 is a recording and a form.

**What the review needs, and what it does not.** The listing needs the
released versions, the linked apps, the copy above, and the support
information. It does **not** need the five-minute demo, the Devpost
submission, or the surfaces that were never clicked — the Decide modal, an
overlap-radar collision, the stale reminder. Those belong to the Codegeist
deliverables and can run while the review runs.
