# The judge's guide to Pranata

This guide takes you from an empty Atlassian site to a pull request that
Pranata has answered, and then to the four situations where it has to admit
what it could not see. It assumes nothing but the product and a Bitbucket
workspace.

**Time:** about twenty minutes to install and seed, five minutes to watch.

**The whole product is two apps, and both are needed.** The platform does not
let one Forge app hold a pull request scope and a site scope at the same
time, so Pranata is published twice: *Pranata Bitbucket* reads pull
requests, and *Pranata* reads Jira and Confluence. The installation links
for both are in `README.md` § "Setup & Local Development", step 7 — the
submission carries one of them in the installation-link field and the other in
the instructions field.

**If a link refuses you.** Both links are scoped to one organisation, the one
that owns the demo site. A judge outside it may be refused the install; the
way out is to install from source, which is step 3 below, or to be given
access to the demo organisation.

---

## 1. What you need before you start

| Requirement | Why | If it is missing |
|---|---|---|
| An Atlassian developer site with **Jira**, **Confluence** and **Bitbucket** | the product reads all three | the app installs, but there is nothing to read |
| **Rovo enabled** on the site | the model calls need it | the deterministic checks and the merge gate **keep working**; the AI part reports `unknown` with the reason |
| A plan that has **custom merge checks** (a paid Bitbucket plan) | Bitbucket decides whether the gate runs at all | on a plan without them the check is **never added** and the merge gate never runs. Everything else — panel, card, comments, agent, MCP tools — still works |
| An **Org Admin** who can approve granular scopes | the Teamwork Graph scopes | the graph read is denied and the workload falls back to the Jira REST API, **and the panel says so** |
| **Node.js 22** and the **Forge CLI ≥ 13.3.0** | to deploy from source | — |

## 2. Install from source

```bash
git clone https://github.com/maziazi-labs/pranata.git
cd pranata
npm install
forge login          # log in as the account that owns the site
forge lint
```

Then run the checks the repository runs, so you know the state you start from:

```bash
npm run typecheck
npm run lint
npm test
```

## 3. Deploy and install both apps

Each app is deployed from its own directory, and each is installed into the
product it lives in.

```bash
# the pull request app — "Pranata Bitbucket"
cd apps/bitbucket
npm install
forge deploy
forge install --product bitbucket --site https://bitbucket.org/<your-workspace>

# the site app — "Pranata"
cd ../site
npm install
forge deploy
forge install --product jira
```

Two things to know while you do this:

- **The site app must be installed into Jira**, not only into Confluence —
  that is what makes the Teamwork Graph available.
- **An Org Admin has to approve** the two granular graph scopes
  `read:graph:issue:jira` and `read:graph:user:atlassian`. If they are
  declined, the product still answers; it answers from the Jira REST API and
  says where the workload came from.

`forge tunnel` runs **one app at a time**, from the directory of that app.

## 4. Enable the merge check — the order matters

The app *registers* a custom merge check; Bitbucket decides whether it runs.

1. **Install the app first.** The table of custom merge checks only appears
   once a Forge app that provides one is installed.
2. **Workspace settings → Workflow → Custom merge checks → Enable.**
3. **Repository settings → add the check for a target branch.** The
   repository-level check is what actually fires — measured on a workspace
   where only the workspace-level configuration existed, the check never ran.

On a plan that has custom merge checks but not the *Required* option, the
check is **recommended**: it runs, it reports, and it never blocks a merge.
That is the platform's rule, not a defect of the app.

## 5. Seed the data the product reads

| What | What it has to hold | Why |
|---|---|---|
| A **Jira ticket** | explicit **acceptance criteria**, and a title or description that names the key | the criteria are what the change is measured against |
| A **Jira Bug** | text that names a **module** of the change (`src/core`, or the files it names) | the bug panel names the likely owner out of the issues that mention that module |
| A **Confluence page** | headings that carry the words of the ticket's title or summary | the decisions of the page are the rules the diff is checked against |
| A **Bitbucket repository** | source files **and a `tests/` directory** | the deterministic check looks for a changed source file with no changed test beside it |
| A **pull request** | its description carries the **brief** — see below | the criteria are read out of the description of the pull request |

### Stage the brief in the description of the pull request

The Check module reads the acceptance criteria out of the **description of
the pull request**, in one of two ways.

**The envelope the site app compiles** — open the Jira issue, open the
**Pranata Brief** panel, press **Copy**, and paste the whole envelope into
the description of the pull request, unchanged, including the two markers
that open and close it:

```
<!-- pranata:brief:v1 issue=PROJ-114 digest=… compiled=… -->
…
<!-- /pranata:brief -->
```

**Or a plain section, written by hand** — this shape is read as a brief too:

```markdown
## Acceptance Criteria (PROJ-114)
- [ ] [AC-1] Exported invoice timestamps must use the requesting user timezone, not hardcoded UTC.
- [ ] [AC-2] Currency conversion logic must remain in `src/billing/`.
```

A pull request whose description carries no criteria holds no contract, and
the app says so instead of pretending.

## 6. The five-minute walkthrough

Open these, in this order. No number is claimed anywhere in it — what the app
says on the screen is the evidence.

| # | Open | What must be visible |
|---|---|---|
| 1 | the pull request, and the **Pranata Check** panel | the deterministic check names what it could prove from the diff and the repository, the status card carries the same verdict in one line, and the merge check **holds** the merge |
| 2 | the same pull request after the fixing commit | the hold is lifted; the check reports what it could not tell rather than a `pass` — the ticket is unreadable in that app — and the merge is no longer held |
| 3 | the **Lead modal** on the pull request | the status, the findings, and the drift **marked unreadable** — the pull request app cannot read the ticket, so it says *"Couldn't tell the drift — the ticket could not be read."* **Approve & split the rest** *proposes*, and a second click *decides* and posts the follow-up as a pull request comment |
| 4 | a Jira **Bug** that names a module | the **Pranata Trace** panel names the **likely owner**, shows their workload, and offers **Assign to the owner** |
| 5 | a pull request that touches the files the merged one changed | the overlap radar comments on it **which files the two share**, and moves it to "behind `main`" |
| 6 | the pull request panel again | what the app **cannot** see, said out loud, with the reason, while the deterministic part still runs |

## 7. The four degradations, one at a time

Turn each dependency off deliberately, open a pull request, and read the
state of the check from the panel. A check that cannot read a dependency must
say so — `unknown` or `skipped`, **never a pass, and never a merge block**.

| # | Turn this off | What must be visible |
|---|---|---|
| 1 | **Rovo** (disable it for the site) | the AI part reports `unknown` with the reason that the AI is not enabled; the deterministic part still runs; the merge gate still answers |
| 2 | the **Teamwork Graph scope** (decline it at install, or use a site without it) | the workload is read from the Jira REST instead, and the answer says where it came from; it never says the person has no work |
| 3 | **Confluence** (or link a pull request to no page) | the architecture context is reported as unreadable; the check does not claim the code matches the design |
| 4 | the **SQL history** (a brand-new site has none) | the check runs; the absence of bug history is not treated as a failure |

And one that is not a switch: open a pull request that changes more files
than a review can hold. The check must still finish, and the text it sent to
the model must say **what it left out** — a compacted diff is never presented
as the whole change.

## 8. What you will *not* find, and why

| It is not there | Why |
|---|---|
| A pull request named on a Jira issue panel | the site app may not read Bitbucket — the platform forbids a site scope and a pull request scope in one app. The panel names the **likely owner** instead, measured, with their workload, and one click that assigns the bug. |
| A delivery dashboard | the counts live in the pull request app's database and a Jira page would live in the site app, which may not read it — so there is none rather than an empty chart. |
| A number about latency or time saved | none has been measured. The procedure is in `README.md` § "Measuring Credits and Handler Timings"; the log it fills in is `MEASUREMENT-LOG.md`. |

## 9. Where to read more

| Document | What it holds |
|---|---|
| `CLEARED.md` | the specification: the loop, the surfaces, the verdict and the gate, the degradation contract, the data |
| `README.md` | the product, the setup, the runbooks of the demo and the measurement |
| `MARKETPLACE.md` | the listing copy and the console steps of a resubmission |
| `RUBRIC-EVIDENCE.md` | every scenario a reviewer can run, and which of them has been observed |
| `AGENTS.md` | the rules an agent works under in this repository |

**On the MCP tools.** This guide does not carry a section on them: the
section that owns that is § 6 of this guide — "The MCP tools — how a client
connects" — added by pull request #208 for issue #201. Read it there: it is
the section that tells a judge how to point a client at the app's own
endpoint, what an administrator has to switch on first, and what the client
is authorised to ask for.
