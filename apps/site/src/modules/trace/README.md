# The Trace module of the site app

The Trace module of the site app holds the **attribution of a bug**: the
handler the platform calls when a Jira issue is created, which finds the
pull requests that touched the files the report names, has them ranked,
and writes the bug down in the history of those files.

It also holds the **panel of a bug**: the surface a Jira issue carries,
which names the **likely owner** of the bug.

**The panel of this app names no pull request of the other app, and it says
so.** The pull requests themselves live in the **other** app of Pranata — the
one that reads Bitbucket — and this app may not read Bitbucket at all. A
panel that named a pull request it cannot see would be claiming something it
does not know. The one pull request the panel names is the one **this app
traced the bug to**: the attribution is a decision this app wrote into its
own database, and the panel reads it back from there. The panel answers two
questions: **who likely owns this bug**, and **which pull request it was
attributed to**.

The **attribution** does reach a pull request, and it reaches it as text a
person carried: the other app leaves the trail of a merged pull request in
a comment on the pull request, a person copies it into the ticket of the
bug, and this app reads it out of the description and writes **its own**
candidate rows into **its own** database. That is the second bridge of the
product — the brief carries Jira → the pull request, and the trail carries
the pull request → Jira — and the person is the carrier of both.

The likely owner is **measured, not guessed**:

- The **modules** the bug names come from its own text — the files it names
  and the two directories around them (`src/core`), read by the helper the
  attribution already has, so there is one path parser and not two.
- The **candidates** are the assignees of the **Jira issues that mention
  those modules**: the people who carry the issues about the module the bug
  names. The search is a JQL phrase search over the text of Jira, it is
  bounded to three modules, and it runs **as the person who is looking**.
- The **owner** is the candidate who carries the most of those issues. The
  ranking is deterministic — the most mentions, then the most recent
  mention, then the account id — so the same issues always name the same
  person.
- The **workload** of the owner is read from the **Teamwork Graph**, with
  the Jira REST fallback the client already carries.
- The **assignment** is the one click that gives the bug to that owner,
  made as the person who pressed it.

**The panel reads no pull request of the other app, and names only the one
this app traced the bug to.** The design rules and the reasons behind them
are in the header of each file; this file is the contract a reviewer checks a
caller against, in the repository rather than in a plan document.

## The files

| File | What it holds |
|---|---|
| `onBugCreated.ts` | The handler of the bug report: the filter, the cache, the trail, the candidates, the decision and the history of the files. |
| `attribution.ts` | The attribution itself: the scope of the report, the ranking of the candidates, the grounding of the answer and the prompt. |
| `bugPanel.ts` | The panel of a bug: the modules, the candidates, the owner, the workload and the assignment. It holds the failures of those reads, and it holds no catch of its own callers' making. |
| `bugResolver.ts` | The resolver of the panel: one definition that reads and one that assigns. It holds no catch of its own — the module holds the failures. |
| `reasons.ts` | The sentences the panel says, written once. |
| `../../../../../src/core/bugTrace.ts` | The rules of the panel: the ranking of the candidates, what a bug is `named`, `none` or `unknown`, and when the assignment may be offered. |
| `../../../../../src/core/traceEnvelope.ts` | The trail of a merged pull request: how it is written and how it is read back. |
| `../../api/jira.ts` | The read of the bug, the search of the issues that mention a module, and the one write of the app — the assignment. |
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
| 4. The trail | The ownership of a merged pull request, carried into the ticket by a person, is written into **this** app's own database as a candidate — the other app's rows are not read, because the databases are not shared. | `pr_ownership` and `pr_ownership_file` in `@forge/sql` |
| 5. The candidates | The merged pull requests that touched the files or the modules the report names — **at most ten**, the newest first. **In this app the lookup finds the rows this app wrote**, and this app never deletes them: the rows are keyed by the pull request of the trail, not by the bug, so a bug whose own report carries no trail can still be attributed to an earlier one — among the ten newest that touched those files. When the lookup finds nothing, the bug is not attributed to nobody but to nobody at all. | `pr_ownership_file` joined with `pr_ownership`, read |
| 6. The ranking | The model says which of them probably caused the bug, on the cheaper class, and the answer is **grounded**: a pull request that is not a candidate is dropped. | — |
| 7. The history | What this app's own database knows about the files the bug is about — the number of bugs they had already carried. | `file_bug_history`, read |
| 8. The decision | The attribution itself, as a `BUG_ATTRIBUTED` decision, with the state of the history at that moment. | `delivery_event` in `@forge/sql` |
| 9. The history of the files | The files the report names carry the bug from now on. | `file_bug_history` in `@forge/sql` |

### The two states of the attribution

The answer is either **attributed** or **unknown**, and it says which one it
is:

- **unknown** — the model could not be reached, the report names no file and
  no module and no trail was carried into the ticket, or this app has no
  candidate for the bug among the ten newest that touched those files.
  **No pull request is named as the cause, and no decision and no
  history of the files are written down**: a bug that is attributed to nobody
  is better than a bug that is attributed to a guess. The candidate row of a
  trail that *was* carried is already there — it is written before the
  lookup, so the lookup of this run can find it, among the ten newest that
  touched those files, unless the store refused the write, which the app says
  out loud.
- **attributed** — a pull request is named. It is either the verdict of the
  model (`source: 'model'`) or the **deterministic fallback**
  (`source: 'fallback'`): the candidates ranked by the moment they landed,
  which is what the answer is when the model answered but named none of
  the candidates. The source travels with the answer, so a fallback is never
  read as the verdict of the model.

### The cache of the attribution

The cache is the **delivery log**: it is the one thing this handler writes
that says a bug has been attributed, and its rows are read newest first.
The store of the app does not hand out a write scope for a Jira event — the
scope is only issued for a pull request event — so the cache of the app
cannot be used here.

The log is read in three pages of a hundred decisions, and a bug that was
attributed longer ago than that is asked about again.

### The history of the files, and what reads it

The risk ranking of the **Check** module is the ranking that would weigh
`file_bug_history`: a file that has been blamed before is ranked above a
file that has not. The count is a **delta**: a file that has carried three
bugs and is blamed again is written with `1`.

**The history of the files is written by this app and read back by this
app, in this app's own database.** The reader of the history is in the app
that writes it, and the write and the read are of the same database. The
attribution reads the history of the files the bug is about before it
writes its decision, and the decision carries the number of bugs those
files had already carried.

**No ranking consumes that count yet.** The ranking that would weigh it —
the risk ranking of the **Check** module — still lives in the pull request
app, which says so in its own words: it reads `file_bug_history` out of
*its* own database, where this app's blame does not reach it, because the
two databases are not shared. The risk weight of a file is therefore never
raised by a bug this app attributed, and the module README of that app says
so in its own words. The bridge that would carry the history the other way
is out of scope: a non-analytics egress would forfeit *Runs on Atlassian*,
and a third bridge would contradict the two bridges of the product.

The decision is written **before** the history is written, on purpose: the
decision is what says that the bug has been attributed, and a bug that is
attributed twice carries a count of two for one bug. A failure of the
history therefore costs a missing count in the history of the files, and it
is said out loud; the other order would cost a count that is wrong.

### The two bridges

The product has two bridges, and a person is the carrier of both.

| Bridge | What it carries | Who writes it | Who reads it |
|---|---|---|---|
| The **brief** | The acceptance criteria of a ticket, from Jira to the pull request. | This app, from the ticket. | The other app, out of the description of the pull request. |
| The **trail** | The ownership of a merged pull request, from the pull request to the ticket of the bug. | The other app, in a comment on the pull request. | This app, out of the description of the ticket. |

**The trail is read from the description of the ticket.** A trigger runs as
the app, and `api.asUser()` — the only grant that may read a ticket — does
not exist in a trigger, so the comments of the ticket are not readable
here. A trail pasted into a comment of the ticket is a trail this handler
does not see: it has to be in the description.

**A bug without a trail of its own adds no candidate row.** The copy exists
only where a person put it, and a bug whose pull request nobody traced is not
attributed to a guess: when the lookup finds no candidate for it, the answer
is `unknown`, and the app says so in its log. Nothing is written down for
such a bug — there is no candidate row of its own to write, because no trail
was carried. The rows of the earlier trails stay, though: a bug that names a
file an earlier trail touched still finds that trail, and can be attributed
to it.

## The panel of a bug

The `jira:issuePanel` module `pranata-bug-trace` is the surface a developer
looks at when they open a bug. It answers one question: **who likely owns
this bug**, and it offers the one click that gives the bug to that person.

The panel reads the bug and it reads nothing else of the world:

| Step | What it reads | Where it reads it from |
|---|---|---|
| 1. The bug | The bug itself, with the text that names the files it is about. | Jira, as the person who is looking |
| 2. The modules | The two directories around each named path — `src/core` — read by the helper the attribution already has. **At most three** are looked for. | The text of the bug |
| 3. The candidates | The **Jira issues that mention those modules**, and the people they are assigned to. The search is a JQL phrase search over the text of Jira — `text ~ "\"src/core\"" ORDER BY updated DESC` — and it is asked for the modules **at once**, because the searches do not depend on one another. | Jira, as the person who is looking |
| 4. The owner | The candidate who carries the most of those issues: the most mentions win, then the most recent mention, then the account id. | The rules of the core |
| 5. The workload | The work items the owner is carrying. The workload is read for the owner, so it is not read while the owner is unknown. | The Teamwork Graph, with the Jira REST fallback of the client |
| 6. The assignment | The bug, assigned to that owner — **as the person who is looking**. | Jira, through the one write of the app |

### Every read runs as the person looking

Every read of this app runs **as the person who is looking at the panel**,
and the app's own grant is used by nothing. The checks run in the pull
request app, so no trigger of this one reads a site — there is no read here
that needs a person who is not there, and a read made with the app's own
grant would answer for a person who may not read the ticket.

**AMS-80761** was raised against exactly that pattern, in the read of the
workload. The reads it named are gone, and so are the ones it did not name.
`../../grants.test.ts` holds the rule: it reads the source of the app — its
own folder and the shared source it runs — and fails when a read asks for the
app's own grant, so the next read that does is caught here rather than by the
scanner.

A **refusal** is told in one sentence — *this account may not read it* — for
the bug and for the search of the issues that mention its modules alike, so a
person is not told that something could not be read when it was their account
that was refused. The rule is in one module
(`../../api/permissions.ts`), so the bug panel, the brief panel and the Rovo
tool cannot drift apart.

### The three states of the panel

- **named** — an owner was found, and the panel shows the person, the
  modules the bug named, and the workload of the owner. The assignment may
  be offered.
- **none** — the reads worked and no issue that names the module is
  assigned to anybody. It says so in a sentence, and it offers nothing to
  press. **This is not a failure**: the app looked, and there is nobody.
- **unknown** — the app could not read what it needs: the bug, or the
  issues that mention the module. It never says "nobody owns this" for a
  bug it could not read (R9).

A workload that could not be read is **not** an empty workload: an empty list
says the owner carries nothing, and a list that could not be read says the
app does not know. The two are not the same, and the panel says which one it
is.

### The graph runs in the resolver, and nowhere else

The Teamwork Graph runs as the **person who is looking**, and a trigger has
no person. So the client is reached **only from the resolver of the panel**,
and the guard in `../../data/twgClient.test.ts` holds that: it reads the
manifest, walks the imports of every trigger handler, and fails when the
graph is reachable from one of them.

The panel asks for the **workload** of the owner: the Jira work items the
owner is carrying. It asks the graph for no other context of the owner, and
it asks for nothing else of the graph. The app holds no team id, so there is
no second read to make.

### The assignment

The panel offers the button **"Assign to the owner"** only when the panel
knows both the bug and the person: a bug whose module no issue carries has
nobody to assign it to, and the panel says that rather than offering a
button that cannot work.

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
| `avi:jira:created:issue` | `onBugCreated` | The attribution: the filter, the cache, the trail, the candidates, the ranking, the history, the decision and the history of the files. |

## What the tests hold

| What | What it prevents |
|---|---|
| The trail a person carried is written into the rows of this app, and the lookup of this app finds them | An attribution that finds nothing because the tables of the other app are not read |
| The history of the files is read out of this app's own database, and the decision carries the count it read | A history that is written and never read by the app that owns it |
| A history that was not read is `null` in the decision, and not a zero | A count of nothing the app does not know, reported as a count of nothing |
| The owner is the candidate with the most mentions, and a tie is broken by the most recent mention and then by the account id | A panel that names a different person every time it is opened |
| There is no owner when there is no candidate | A button that cannot work |
| The panel says `none` when the reads worked and no issue that names the module is assigned | A bug that is blamed on nobody, or on a guess |
| The panel says `unknown` when the bug could not be read | A bug that is reported as unowned when the app only failed to look |
| The panel says `unknown` when the issues that mention the module could not be read | An owner that is named from a part of the modules only |
| The panel looks for at most three modules | A read of one panel that grows with the length of the report |
| The panel names the pull request only when this app traced the bug to one | A claim about a pull request this app may not read |
| The panel keeps the three best candidates and reads the workload of each of them at once | A triage that weighs one person while the panel shows three |
| A workload that could not be read is not an empty workload, and the panel does not say that the person is not overloaded | A panel that claims a person carries nothing when the app does not know |
| A workload that could not be read is not an empty workload | An owner shown as carrying nothing when the app does not know |
| The panel shows the workload of Jira when the graph did not answer | A workload that is lost when the graph is refused |
| The panel names the owner and offers the button | A panel that shows nothing when the app knows something |
| The assignment writes the bug the server names, and nothing else | An assignment made for a bug nobody asked about |
| The graph is never reachable from a trigger | A call to the graph with no person behind it |
| The panel says that this account may not read the bug when Jira forbids the read or answers that there is no such bug | A bug that is reported as unreadable when the person simply may not read it |
| The panel says that this account may not read the issues that mention the modules when the platform forbids the search | A search that is reported as unreadable when the person simply may not read it |
| No read of this app asks for the app's own grant | A read that answers for a person who may not read the ticket — the finding of AMS-80761, in the reads it did not name |
