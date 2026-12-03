# The Trace module of the site app

The Trace module of the site app holds the **attribution of a bug**: the
handler the platform calls when a Jira issue is created, which finds the
pull requests that touched the files the report names, has them ranked,
and writes the bug down in the history of those files.

It also holds the **panel of a bug**: the surface a Jira issue carries,
which reads what the attribution wrote.

**This half of Pranata is degraded today, and everything here says so.**
The pull requests themselves live in the **other** app of Pranata — the one
that reads Bitbucket — and this app may not read Bitbucket at all. The
consequences are three, and none of them is hidden:

- **The candidates are not here.** The attribution looks for the merged
  pull requests that touched the files the report names in the ownership
  tables, and those tables are written by the fan-out of the other app.
  The lookup finds nothing, so the attribution ends `unknown` and **no
  pull request is named**. The panel says that, and it says it in a
  sentence a person reads.
- **The author cannot be read.** The read of the author ends in the same
  refusal every time, so the panel reports `unknown` for the author.
- **The assignment is not offered.** There is nobody this app may name,
  so the one-click assign is not offered. A button that cannot work is
  worse than no button.

The panel therefore says `unknown` where a cause cannot be read here, and
never names a pull request it has not seen. The shape the panel takes when
the attribution is replaced by the **likely owner** — the people who own
the module a report names, read from the Teamwork Graph — is the open
work of the split. The design rules and the reasons behind them are in the
header of each file; this file is the contract a reviewer checks a caller
against, in the repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `onBugCreated.ts` | The handler of the bug report: the filter, the cache, the candidates, the decision and the closed loop. |
| `attribution.ts` | The attribution itself: the scope of the report, the ranking of the candidates, the grounding of the answer and the prompt. |
| `bugPanel.ts` | The panel of a bug: the cause, the author, the workload and the assignment. It holds the failures of those reads, and it holds no catch of its own callers' making. The reads of the author and the workload are degraded in this app — see the head of this file. |
| `bugResolver.ts` | The resolver of the panel: one definition that reads and one that assigns. It holds no catch of its own — the module holds the failures. |
| `reasons.ts` | The sentences the panel says, written once. |
| `../../../../../src/core/bugTrace.ts` | The rules of the panel: what a bug is `attributed`, `unattributed` or `unknown`, and when the assignment may be offered. |
| `../../api/adf.ts` | The text of a field of a ticket, whether it is written as a text or as a document. |

## The attribution of a bug

The platform calls `onBugCreated` when a Jira issue is created. The handler
is the entry of the attribution: it finds the pull requests that touched the
files the report names, has them ranked, and writes down what the bug says
about the files it is about.

| Step | What it does | Where it writes it |
|---|---|---|
| 1. The guard | The event the app itself caused is stopped, as it is of every handler. | — |
| 2. The filter | Only a **bug** or an **incident** is attributed. A story and a task are not bugs, and an issue whose kind cannot be read is not a bug either — it is said out loud. | — |
| 3. The cache | A bug that has already been attributed is not asked about again. | The delivery log, read |
| 4. The candidates | The merged pull requests that touched the files or the modules the report names — **at most ten**, the newest first. **In this app the lookup finds nothing**: the ownership tables are written by the fan-out of the other app, and the databases are not shared. | `pr_ownership_file` joined with `pr_ownership`, read |
| 5. The ranking | The model says which of them probably caused the bug, on the cheaper class, and the answer is **grounded**: a pull request that is not a candidate is dropped. | — |
| 6. The decision | The attribution itself, as a `BUG_ATTRIBUTED` decision. | `delivery_event` in `@forge/sql` |
| 7. The closed loop | The files the report names carry the bug from now on. | `file_bug_history` in `@forge/sql` |

### The two states of the attribution

The answer is either **attributed** or **unknown**, and it says which one it
is:

- **unknown** — the model could not be reached, the report names no file,
  or no merged pull request ever touched those files. **No pull request is
  named as the cause and nothing is written down**: a bug that is
  attributed to nobody is better than a bug that is attributed to a guess.
- **attributed** — a pull request is named. It is either the verdict of the
  model (`source: 'model'`) or the **deterministic fallback**
  (`source: 'fallback'`): the candidates ranked by the moment they landed,
  which is what the answer is when the model answered but named none of the
  candidates. The source travels with the answer, so a fallback is never
  read as the verdict of the model.

### The cache of the attribution

The cache is the **delivery log**: it is the one thing this handler writes
that says a bug has been attributed, and its rows are read newest first.
The store of the app does not hand out a write scope for a Jira event — the
scope is only issued for a pull request event — so the cache of the app
cannot be used here.

The log is read in three pages of a hundred decisions, and a bug that was
attributed longer ago than that is asked about again.

### The closed loop — and why it no longer closes

The risk ranking of the **Check** module reads `file_bug_history`, so a
file that has been blamed before is ranked above a file that has not. The
count is a **delta**: a file that has carried three bugs and is blamed again
is written with `1`.

**That loop does not close across the two apps.** The Check module lives in
the app that reads Bitbucket, and it reads `file_bug_history` out of that
app's own database; this app writes the history into its own. The two
databases are not shared, so the weight this app writes is never read by
the ranking. The history is still written — it is the honest record of what
was blamed — and it is still written before nothing else, but it does not
reach the Check module today. The bridge that would close it is out of
scope: a non-analytics egress would forfeit *Runs on Atlassian*.

The decision is written **before** the closed loop, on purpose: the decision
is what says that the bug has been attributed, and a bug that is attributed
twice carries a count of two for one bug. A failure of the closed loop
therefore costs a missing risk weight, and it is said out loud; the other
order would cost a count that is wrong.

## The panel of a bug

The `jira:issuePanel` module `pranata-bug-trace` is the surface a developer
looks at when they open a bug. It answers two questions: **which pull request
probably caused this bug**, and **who should hand it back to**. In this app
the first question has no answer to give and the second has nobody to name —
the head of this file says what is degraded and what is to replace it.

The panel reads what the attribution wrote and it reads nothing else of the
world:

| Step | What it reads | Where it reads it from |
|---|---|---|
| 1. The cause | The attribution of the bug — the newest `BUG_ATTRIBUTED` decision that names this bug — and the merge record of the pull request it names. **In this app the attribution writes no decision**, because it finds no candidate; and the merge record is in the other app's database. | `delivery_event` and `pr_ownership` in `@forge/sql` |
| 2. The author | The author of that pull request, as Jira names them. **In this app the read is refused**, so the author is never known. | The pull request, read from the platform |
| 3. The workload | The work items the author is carrying. The workload is read for the author, so it is not read while the author is unknown. | The Teamwork Graph, with the Jira REST fallback of the client |
| 4. The assignment | The bug, assigned to that author — **as the person who is looking**. **Not offered in this app**, because there is nobody this app may name. | Jira, through the one write of the app |

### The three states of the panel

- **attributed** — a pull request was traced to the bug, and the panel shows
  its number, its summary and when it landed.
- **unattributed** — nothing was traced to the bug. It says so in a sentence,
  and it offers nothing to press.
- **unknown** — the app could not read what it remembers. It never says
  "nothing was traced" for a bug it could not read (R9).

**Today the panel of a bug of this app is `unattributed`.** The attribution
cannot find a candidate, so it writes no decision, and the panel reads the
log and finds nothing. It says so in a sentence — and it never names a pull
request it has not seen.

A workload that could not be read is **not** an empty workload: an empty list
says the author carries nothing, and a list that could not be read says the
app does not know. The two are not the same, and the panel says which one it
is.

### The graph runs in the resolver, and nowhere else

The Teamwork Graph runs as the **person who is looking**, and a trigger has
no person. So the client is reached **only from the resolver of the panel**,
and the guard in `../../data/twgClient.test.ts` holds that: it reads the
manifest, walks the imports of every trigger handler, and fails when the
graph is reachable from one of them.

The **team** half of the context is not reachable: the app holds no team id,
so `readTeamMembers` is not called by the panel. What the panel shows is the
**workload** of the author.

### The assignment

The panel offers the button **"Assign to the author"** only when the panel
knows both the bug and the person: a pull request whose author the platform
does not carry an Atlassian account for has nobody to assign the bug to, and
the panel says that rather than offering a button that cannot work.

**In this app the button is never offered.** The author of the pull request
lives in the other app, and the read of it is refused here, so there is
nobody the panel may name. The rule of the button is unchanged — the one
click that assigns the bug to the person the panel names — and it is the
**likely owner**, read from the Teamwork Graph, that is to take its place.
That is the open work of the split.

The assignment is made with the permissions of the person who pressed it, and
the panel says what happened: it was assigned, Jira refused it, or Jira could
not be reached. Nothing is written anywhere else.

### The bug the panel is about

The bug is named by the **server's own context** first — the platform names
the issue the panel was opened for — and the words of the page are the
fallback. The context wins over the page, so a page may not name another bug
while the platform names one.

## The trigger

| Event | Handler | What it does |
|---|---|---|
| `avi:jira:created:issue` | `onBugCreated` | The attribution: the filter, the cache, the candidates, the ranking, the decision and the closed loop. |

## What the tests hold

| An issue that is not a bug, or whose kind cannot be read, is not attributed | A story that is blamed on a pull request. |
| The model is not asked about a bug that has already been attributed | A bug that is counted twice. |
| The model is not asked when the cache could not be read | A bug that is asked about without knowing what the app remembers. |
| A pull request the model invented is dropped, and the fallback takes over | A verdict about a pull request that never touched the file. |
| The model that cannot be reached names no pull request at all | A guess that is dressed as the verdict of the model. |
| The decision is written before the closed loop, and the loop is left alone when the decision fails | A count of two for one bug. |
| The prompt of the ranking fits the budget of one call | A call that the platform refuses to make. |
| The panel shows the cause and the workload when the graph answers | A panel that shows nothing when the app knows something. |
| The panel shows the workload of Jira when the graph did not answer | A workload that is lost when the graph is refused. |
| The panel says that no pull request was traced to the bug | A bug that is blamed on nothing, or on a guess. |
| The panel says that it could not tell when the store could not be read | A bug that is reported as untraced when the app only failed to look. |
| The panel does not offer the assignment when Jira cannot name the author | A button that cannot work. |
| The assignment writes the bug the server names, and nothing else | An assignment made for a bug nobody asked about. |
| The graph is never reachable from a trigger | A call to the graph with no person behind it. |
