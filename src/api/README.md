# The boundary to the platform

Every read of an external API goes through the shape in this folder. It is
the only place in `src/` that talks to `@forge/api`. The working notes beside
it in `docs/` are gitignored, so this file is the contract a reviewer needs.

| File | What it holds |
|---|---|
| `http.ts` | The shape every read answers with, the readers of a body, and the check a path segment has to pass |

The **clients** live with the app that reads, because the platform does not
let one app hold the scopes of another: `apps/bitbucket/src/api/` holds the
Bitbucket client, and `apps/site/src/api/` holds the Jira and Confluence
clients. The client of the Teamwork Graph is
`apps/site/src/data/twgClient.ts` — the graph has no client of its own here,
because it is read through the Jira REST fallback as well. Every one of them
builds on the boundary in this folder.

## What the boundary guarantees

1. **A read is a value, never an exception.** Every function answers
   `{ ok: true, value, status }` or `{ ok: false, failure }`. A failure is a
   **code** and a status: the platform answered and said no, or the answer
   never arrived, or the answer arrived in a shape this client cannot read.
   The caller turns the code into `unknown` or `skipped` — the sentences live
   in `src/llm/reasons.ts` and in the module that owns the check, and the
   code travels beside the sentence for the logs.
2. **Nothing is a silent pass.** A read that failed is not an empty list, an
   empty page or a pull request with nothing in it. A caller that cannot
   conclude anything says `unknown`.
3. **Every read runs as the app** (`api.asApp()`) **or as the person who is
   looking** (`api.asUser()`), and which one it is depends on **whether a
   person is there**. The checks of the pull request app run on the pull
   request event, and a trigger has no user to run as, so those reads run as
   the app. The reads of the **site** app are the ones a person is looking
   at, so they run as that person: the answer is about what they may read,
   and the app's own grant would answer for everybody and guard nothing. The
   pull request app makes the same kind of read where a person is there — the
   check of whether the caller may read the pull request — and that read runs
   as the person too. Teamwork Graph cannot be used from a trigger for the
   same reason — it only ever runs as the user.
4. **Every path is built with `route`, and every segment in it is checked
   first.** `safeSegment` refuses a segment that is empty, too long, holds a
   character that has a meaning in a path, or walks up the path — `route`
   refuses the last one by throwing, and a read that throws is a read that
   never happened. The uuid the platform spells **with braces** is checked
   like any other segment: what is inside the braces is a segment of its
   own, and a spelling that cannot be written is not a spelling.
5. **A list that was cut off says so.** A paginated read that hits the
   bounds of this client answers `complete: false`. A part of a diffstat is
   not a diffstat, and a part of a tree is not a tree: the caller may not
   draw a conclusion from either. An **entry** that cannot be read is
   dropped, and the list says `complete: false` as well: a list that lost an
   entry is not the whole list. An **entry of the tree whose type cannot be
   read** is dropped and **named** as well: an entry that does not say
   whether it is a file or a directory is a subtree that was not walked, and
   a subtree that was not walked is not an empty subtree. An entry that has
   **no name** to be named with is dropped as well: the list says that it
   lost an entry, and not which one. A **page that came
   back full** and that the platform named no next page for is a page the
   platform may have cut short, and the list says `complete: false` for that
   reason too. A page that came back full is full by the length the
   **platform** names, and by the length that was **asked for** when the
   platform names none. The **links of a ticket** are answered in a plain
   list that names no page and no count, so this client knows nothing of a
   list the platform may have cut short: the list is read as the whole list
   it is given, and the number of links that are read is bounded. A list
   that holds more links than the bound is a part of one, and it says so.
6. **The shape of the answer is this client's business.** The body is read
   with readers that return `null` for what they cannot read, and a value
   that is not the shape the caller needs is refused — the answer is not
   believed because the platform sent it.
7. **The status of the answer is carried.** A read that succeeded carries
   the status it came with, and so does a read that failed: a 200 that could
   not be read is a different thing from a 404, and the logs have to say
   which one it was.
8. **What could not be read is named.** A field the site refused, a field
   the site answered for without carrying, a field this client did not ask
   for, a field of the site that nobody asked for, a field of the ticket
   that the site did not carry, a field of the ticket that the site carried
   in a shape this client cannot read, a probe that could not be read, an
   entry of the tree whose type could not be read, a directory that was not
   walked: the answer says so, so that the caller can tell a thing that is
   not there from a thing that could not be read. A field is named **once**,
   however many times it came by: one field that was not read is one thing
   that went wrong. A name is in **one** list as well: a field of the ticket
   that the caller also named as a field of the criteria is named among the
   criteria — the check asks about the criteria first — and it is not named
   again among the fields of the ticket. An answer that carries **no fields
   at all** names every field of the ticket and goes on — one shape of
   answer has one answer, whether it came from the batch or from a probe.
9. **What was not asked for is not carried.** A field of the site that this
   client did not ask for travels in the answer only as a name: it would
   travel in a shape nobody read, and the shape of the acceptance criteria
   is read by name — a field nobody looked for may not become the criteria
   of the ticket.
10. **The fields of the ticket are never the fields of the criteria.** The
   title, the description and the labels are the ticket's own fields, and
   they are named in one place — `TICKET_FIELDS` in
   `src/core/contextSlice.ts`. A caller that names one of them as a field
   of the criteria gets no criteria out of it: the boundary refuses to read
   the criteria of such a field, the picker never picks it, and the slice in
   the core does not read it either. A title is not the acceptance criteria
   of a ticket, and a picker that handed the title to the model would answer
   with the title.

## What a caller gets

```ts
type ApiFailureCode =
  | 'not_found'
  | 'forbidden'
  | 'refused'
  | 'server'
  | 'unreachable'
  | 'unreadable';
type ApiFailure = { code: ApiFailureCode; status: number | null };
type ApiResult<T> =
  | { ok: true; value: T; status: number }
  | { ok: false; failure: ApiFailure };
```

| What happened | What the caller gets |
|---|---|
| The platform answered 404 | `not_found` |
| The platform answered 403 or 401 | `forbidden` |
| The platform answered 400 or 422 | `refused` |
| The platform answered 5xx | `server` |
| The call never arrived | `unreachable`, with no status |
| The answer arrived in a shape this client cannot read | `unreadable`, with the status |
| The answer was a body that is not JSON | `unreadable`, with the status |
| The path could not be built from what the caller gave | `unreadable`, without a call |

A status the platform answers with that is none of these (a 302, a 429) is
`unreachable` with the status attached, so the cause is in the logs.

`refused` is its own code because a request the platform **refused** is not a
request that was forbidden: a site that has no acceptance-criteria field
answers a 400, and the fields are then asked for one at a time.

## The reads

| Read | Calls | Answers |
|---|---|---|
| `resolveRepository` | `GET /2.0/repositories/{repository}` | The repository with the spelling of its path that answered |
| `readPullRequest` | `GET /2.0/repositories/{repository}/pullrequests/{id}` | The title, the description, the branches, the head commit and the moment the pull request was created (`createdOn`, `null` when the platform did not say) — or the reason the body cannot be read. A `created_on` that is there but is not a moment — not a string, or an empty one — is **not** a pull request without a moment: the read is refused as `unreadable`, because the comments are cut at the moment the pull request was created, and a moment that is not one would cut them at the wrong place |
| `readPullRequestDiff` | `…/diff` | The raw git diff, as text |
| `readPullRequestDiffstat` | `…/diffstat` | The files, what happened to each, the lines it changed, and whether the list is whole |
| `readPullRequestCommits` | `…/commits` | The commits and the first line of each message |
| `listRepositoryPaths` | `…/src/{commit}/…` | The paths of the files of the repository, whether the listing saw all of them, and which directories it did not read |
| `readJiraIssue` | `GET /rest/api/3/issue/{key}?fields=…` | The issue and its fields, with the text of the fields read as text, the criteria fields the site refused, the fields of the ticket and of the criteria that could not be read, and the host of the site the ticket lives on |
| `readJiraComments` | `GET /rest/api/3/issue/{key}/comment` | The comments, and whether every page of them was read |
| `readJiraRemoteLinks` | `GET /rest/api/3/issue/{key}/remotelink` | The links of the ticket that point outside Jira, and whether all of them were read |
| `readConfluencePage` | `GET /wiki/api/v2/pages/{id}?body-format=storage` | The page, its title and its body |

The repository is addressed by its **UUID**, because the pull request event
carries the UUID and no slug. The slug form of the path is used when the
caller knows both halves of it — the panel knows them from the page's URL, a
trigger does not.

The platform spells its uuid in more than one way, and a spelling it does
not know answers that there is no such thing. The spellings are therefore
tried in turn — the slugs, the bare uuid, and the uuid with the braces the
platform writes it with — and the one that answers is the one the read goes
on with. The braces are written into the path **encoded**, because a path may
not hold them raw.

The spelling is resolved **once** for a listing of the tree: a site that
knows the repository under its uuid alone answers every directory of the
tree with a 404 under the other spellings, and a listing that asked again
for every directory would spend half of its calls on answers it already
knows.

A caller that reads more than one thing of the same repository resolves the
spelling **once for all of them**: `resolveRepository()` answers with the
repository and the spelling that answered, and that repository is what the
other reads are given. The spelling is then asked for once per event and not
once per read.

The spelling is carried as **text** — the path of the repository under
`/2.0/repositories` — and not as a `Route`. A `Route` is an object, and an
object does not survive a round trip through JSON: a spelling that came back
as a plain object would be written into the path as `[object Object]`. The
text is written into the path here, where every segment of it is checked; a
spelling that cannot be written is not a spelling, and the spellings the
caller knows by name are used instead.

The diff is read as **text**: the platform answers that endpoint with
`text/plain`, and `src/core/filterCleanDiff.ts` reads that format. A body
that is not a diff is refused rather than read as an empty diff: an empty
body is an empty diff, and anything else is a body this client cannot read.

The page is read in the **storage** format, which is the format the decisions
are written in. A page read in the wrong format has no headings, and a page
without headings cannot be sliced into the decisions it holds. A page that
came **without a body** is refused: a page that says nothing and a page that
could not be read are two different things, and the caller may not confuse
them.

The fields of a ticket are written in the **Atlassian Document Format**, and
the text of them is flattened at the boundary, in `adf.ts` — one block per
line. Everything above the boundary reads text, and the slice in
`src/core/contextSlice.ts` reads a criterion out of a line. A criteria field
that the platform sends as a **list** of criteria is kept as a list, because
that is what the slice reads. A block of code is a block: its words are a
line of their own, and not the tail of the line before them.

A document is read **whole** or not at all. A document that is deeper than
the depth bound is not read, and neither is a document that holds a node
this client cannot read: a child that is not a record, a record that
carries neither a type nor children, a **text** node whose text is not a
text, and an inline node — a mention, an emoji, a date, a card — whose words
cannot be read. The words of such a node would be missing, and a field with
missing words is a field that was not read: the field is named among the
fields that could not be read. A **hard break** is a newline and no words,
and a document that is empty reads as the empty text.

The acceptance criteria are read from whichever field the ticket keeps them
in: Jira Cloud's own field is `customfield_10111`, a team that keeps them in
a field of its own names that field, and `pickAcceptanceCriteriaField()`
answers which one carries them. The field that carries them is asked for by
name, and a field that is not asked for is not returned. Every field is asked
for **once**: the query of the issue names a field one time, because a query
that names a field twice is not a shape the API documents, and a site that
answers 400 for it would turn a readable ticket into an unreadable one. A
site that **has no such field** answers a 400, and the fields are then asked
for **one at a time** and in **one batch**: one field the site does not have
must not take the other fields with it, and a field that is there but empty
must not hide the field behind it that carries the criteria.

**One rule says whether a field carries the criteria**, and both layers
read it: `carriesAcceptanceCriteria()` in `src/core/contextSlice.ts`. A
value carries the criteria when at least one of its lines is not empty
**after the bullet is stripped** — a field that holds a bullet and nothing
else holds no criterion. The bullet is stripped **whole**: a checkbox is
`- [ ]` or `- [x]`, and what is left of a checkbox that was cut in half is a
bracket, and a bracket is not a criterion. The picker in `jira.ts` and the
slice in the core ask the same question of the same value, so that the two
of them cannot disagree: a field the picker calls empty is a field the slice
reads as empty.

The **fields of the ticket** — the title, the description and the labels —
are never the fields of the criteria. They are named in one place, in
`TICKET_FIELDS` in `src/core/contextSlice.ts`, and both layers refuse them:
the picker does not pick a field of the ticket, and the slice does not read
one as the criteria. A caller that names the title as a field of the
criteria gets no criteria **out of the title** — the title is not the
acceptance criteria of a ticket, and the slice of it would answer with the
title. The list of fields may still hold the criteria of another field, and
the slice reads those.

The slice in the core reads the criteria from the field the caller names,
and the caller may also name the **list of fields** to look at
(`acceptanceCriteriaFields`). The named field is read **first**, and a named
field that carries no criteria falls back to the list: the slice then reads
the first of those fields that carries the criteria, and not a field the
boundary never carried. The list refuses a field of the ticket as well, and
the two layers then agree on the same payload — the picker names the field
that carries the criteria, and the slice reads the criteria of that field
wherever it lives.

The fields the site refused are named in the answer
(`refusedCriteriaFields`), and so are the fields that are **there but that
this client cannot read** — a checklist, say (`unreadableCriteriaFields`). A
field the site answered for with a body that carries **no fields at all** is
named too: whether the field is there is not known, and a field that is not
known to be there is not a ticket without criteria. The read of the ticket
**goes on** when that happens: one shape of answer has one answer, whether it
came from the batch that asks for the issue and the criteria at once or from
the probe that asks for one field on its own.

The fields the criteria may live in are one list, and the slice in
`src/core/contextSlice.ts` reads the same one: a slice that read a field the
boundary never carried would answer that the ticket has no criteria.

A field the site answered for **without carrying it** is named as well — in
the batch that asks for the issue and the criteria at once, and in the probe
that asks for one field on its own. The client cannot tell a field that is
empty from a field that was not sent, and a ticket that is reported as
having **no** criteria is a wrong answer where `unknown` is the right one.

The fields of the ticket itself — the summary, the description and the
labels — are asked for with the issue, and they are read into the shape they
are declared with. A site that answers 200 without one of them did not send
it: whether the field is empty is not known. So is a field the site carried
in a shape this client cannot read — a title that is not a text, a
description that is neither a text nor a document, labels that are not a list
of texts. Such a field is named (`unreadableFields`), so that a caller does
not read a ticket without a title as a ticket that has one. A field the site
carried as **empty** is not named: an empty description is a ticket with no
description, and that is known, and so are no labels — a list of no labels
is a list of labels. A title is not empty — a ticket always has one — so a
summary that is not a text, and a summary that is empty, are named even when
the site sent them. The labels follow the same rule: `null` is not a list of
labels, and it is named.

A name is in **one** list. A field of the ticket that the caller also named
as a field of the criteria — whether the site refused that field or whether
it could not be read — is named among the **criteria**: the check asks about
the criteria first, and "the criteria of that field could not be read" is the
fact that holds the run back. It is not named again among the fields of the
ticket. One thing that went wrong is one thing that went wrong, and two
lists that name it say that two things went wrong.

A field of the site that this client **did not ask for** is named as well,
and it is not carried: it would travel in the answer in a shape nobody read,
and the shape of the acceptance criteria is read by name — a field nobody
looked for may not become the criteria of the ticket. A caller that needs a
field of the ticket names it.

A **probe** asks for one field, and it reads one field: a field the site
volunteers in the answer to a probe is not read. The field the probe asked
for is named as one this client cannot read, and the volunteered value is
left out — the client asked for one field, and a field it did not ask for is
not a field it may rely on. The volunteered fields are **named**, the same
way the fields the site volunteers to the batch are named: one read of one
issue answers in one way, whatever the shape of the answer was. A probe that
could not be read — the site answered with an error, or the call never
arrived — does not take the other fields with it: the field is named, and
the read of the ticket goes on. Only a refusal is a refusal of the
**field**: the site does not have it, and it is named as refused.

The number of criteria fields one read of an issue asks for is **bounded**:
the fields beyond the bound are not asked for, and they are named, because
the criteria may live in one of them and this client did not look. The bound
is what keeps the reads of one issue bounded: the request that was refused,
the issue without the criteria and one read per field.

The issue and the criteria are asked for **at once**: when the site refuses
the request, the issue without the criteria and every criteria field are
read in one batch, because none of them depends on another.

What the caller says follows from the criteria themselves, not from the
lists: a field that carries the criteria means the criteria are **known**,
whatever else was refused; no field carries them and one of them was refused
or could not be read means the criteria are **unknown**; no field carries
them and none was refused means the ticket has **none**. A refused field is
not a ticket without criteria — it is a ticket whose criteria this client
could not read.

A Confluence page is attached to a ticket as a **remote link**, not as an
issue link — an issue link is a relation between two tickets. The page the
check is made against is therefore found in the remote links
(`readJiraRemoteLinks` and `findConfluencePageInRemoteLinks`), and the id
of the page is read out of the address of the link.

Two things about the links are said rather than guessed:

- A link this client cannot read is a link that is **not known to be there**.
  The read answers `complete: false`, and a caller that got a part of the
  links may not say that the ticket links to **no page** — the page may be in
  the link that was not read. The page answer says so as well: it carries
  the id of the page **and** whether it may be trusted, because "no link
  names a page" and "the page was not looked for" are two different things.
  The id that a link **that was read** names is carried all the same — the
  id is a fact, and only the trust of the answer is in doubt. The answer is
  `{ pageId: '98765', known: false }` when the links are a part of one and
  one of them names a page, and `{ pageId: null, known: false }` when none
  of them does.
- The address of a link is only read as a page when it names a page of the
  site the **ticket** lives on. The shape of a page link is not enough: a
  link to another site that happens to carry the same shape — another team
  of Atlassian, say — names a page of *that* site, and the check would be
  made against a page that has nothing to do with the ticket. The host of the
  site is the one the platform names in the address of the issue itself,
  and `readJiraIssue` carries it (`siteHost`). A site this client could not
  name names **no** page, and the page answer says that it may not be
  trusted: a caller that cannot name the site may not say
  that the ticket links to no page. Whether a live issue always carries that
  address was not measured; a site that does not name itself therefore has
  no page in this client's answer, which is the safe side of the mistake.

The comments of a ticket are read in pages, and the page that was asked for
does not decide where the reading ends: the platform says where the next
page begins — by an index or by a cursor, or by the address of the next page
— how many comments there are in all, and whether the page is the last one. A
page that is short **and** that the platform says is not the last one does
not end the reading, and neither does the platform's own count end it while
the platform says that there is more. The count and the length of the page
both keep the reading going: a platform that says there are more comments
than were read is not finished, and a page that holds as many comments as one
page may hold is a page the platform may have cut short.

A body that is a **plain list** of comments carries no address of a page
after it: such a list is read, and a list that holds as many comments as one
page may hold is a list the platform may have cut short — the read says that
it is a part of one. A plain list that holds **fewer** comments than one page
may hold is read as whole: a platform that cut it short without saying so is
indistinguishable from one that did not, and the read says nothing about it
because it knows nothing.

A comment whose **body** this client cannot read is a comment this client
cannot read: it is left out, and the list says that it is a part of one. What
a reader would act on is the text of the comment.

The query of the address the platform names is carried **as it is**: the
names this client does not know are carried too, because the platform named
the page and the read goes where the platform says.

## What is bounded

| What | How much |
|---|---|
| Files in one page of a list | 100 |
| Pages of one list | 20 |
| Directories of one round of the tree | 16 |
| Rounds of the tree | 3 |
| Calls of one listing of the tree | 40 |
| Comments of one issue | 20 pages of 100 |
| Links of one ticket | 100 |
| Criteria fields one read of an issue asks for | 2 |
| Reads of one issue when the site refuses the fields | 4 |
| Characters of one path segment | 128 |
| Characters of one name in the tree | 128 |
| Depth of one document | 50 |

A document that is **deeper** than the depth bound is not read: the words
below the bound would be missing, and a field with missing words is a field
that was not read. The field is named among the fields that could not be
read. The same holds for a document that holds a node this client cannot
read — the words of that node would be missing as well.

What does not fit is **reported**, not hidden: a diffstat that ran out of
pages answers `complete: false`, a list of commits answers `complete: false`,
the tree answers `complete: false`, and a comment that could not be read
answers `complete: false` as well. The tree answers `complete: false` when
its calls are spent too: the bounds of the tree multiply, and a walk that
outruns the time of the function is a walk that never answers at all.

The tree is the one listing that reads more than one thing at a time, so it
is also the one listing that has to say **which** of its directories were
left out: the listing carries them in `unreadDirectories`. A directory the
walk never reached, a directory whose calls were spent, a directory whose
name could not go into a path, a directory whose pages ran out, an entry
whose type could not be read, a path that names a directory outside the
one that was read and a directory the platform named **twice** are seven
different things, and all seven are named. A directory is named **once**:
the same name twice says nothing new. The root of the repository is
written as `.`: it is the only directory that has no name of its own.

The platform normally names the entries of a directory by their name in it.
When it names one by a **path from the root** instead, the walk goes on with
the path, so that the subtree under it is not lost — and the listing stays a
part of the tree, because a shape this client does not know is not a shape it
may call whole. A path that names a directory **outside** the one that was
read is not a child of it: it is not walked, and it is named.

A path from the root may reach **deeper** than one level: the walk reads the
directory it names, however many levels down it is. What the rounds bound is
the number of steps of the walk, not the depth of the tree — and a directory
that is named **twice**, once by its name and once by a path from the root,
is read **once**: its files are listed once, and the calls of the listing are
spent once. The two namings may name two different directories, and only one
of them was read, so the listing answers `complete: false` for that reason
as well, and the naming that was not read is named.

The envelope of a Bitbucket list names the length of the page (`pagelen`),
the number of the page (`page`) and the address of the next page (`next`). It
carries **no count of the whole list**, so a page that came back full and
that the platform named no next page for is a page the platform may have cut
short: the list answers `complete: false` for that reason. A list that was
read whole and whose last page was not full is a whole list.

A page that names **no** length is judged by the length that was asked for:
a page that holds as many entries as one page may hold is full, and a full
page that names no next page makes the list a part of one. The commits
endpoint and the source endpoint were never measured, and their envelope may
be of that shape.

A pull request without a **description** is a pull request with no
description: the platform spells it as `null`, and a whole check must not go
unknown over an empty field. A description in any other shape — one the
platform carried, or did not carry at all — is a description this client
could not read, and the read is refused: a caller that is handed an empty
description would read a pull request without one where the truth is that it
could not be read. A pull request without a **branch** or without its **head
commit** is a pull request this client cannot read: the branches and the
commit are what the checks are made against, and the read is refused rather
than answering with an empty branch.

A directory whose page could not be read **fails the listing**, like a page
of the diffstat fails the diffstat: a tree nobody may draw a conclusion from
is not a tree that is reported as a part of one. What is *not* a failure of
the platform — the calls being spent, a name that could not be written into
a path — leaves the listing a part of one, and the listing carries the status
of the last answer that came.

## What was measured, and what was not

The Day-0 recon measured the pull request, the diff, the diffstat, the Jira
issue and the Confluence page against the dev site. The **commits endpoint,
the comments endpoint, the remote-link endpoint and the source endpoint were
not measured** — the shapes they are read for are the ones the platform
documents, and the clients read them defensively: a body that is a plain list
of comments is read as well as one that carries a `comments` or a `values`
envelope, and a commit message is read as an object with a `raw` text or as a
plain string.

The **remote-link endpoint** is the one whose completeness this client knows
nothing about: it is answered in a plain list that names no page and no
count, and whether the platform ever cuts such a list short was not measured.
The list is therefore read as the whole list it is given, and the number of
links that are read is bounded.

A path that the platform reported as **empty** is not a path: a removed file
has no new path, and the diffstat entry of a removed file is read by its old
path.

The **acceptance-criteria retry** was not measured against a live site either:
the 400 that a site without the field answers was taken from the platform's
own answer to a request for a field it does not have. Neither was the
answer to a request for a field the site **has**: whether such an answer
carries the field under its own name was not measured, and a field that is
not carried is therefore named as one this client cannot read.

The **uuid paths of a repository** were not measured either: the recon read
the repository by its slugs. The spellings are tried in turn, and the one
that answers is used, because a spelling the platform does not know answers
that there is no such thing.

The **count of a whole list** is not measured either: only one page of each
list was ever read, so whether the `size` of the envelope is the number of
entries of the page or the number of entries of the whole list could not be
told apart. The client therefore does not rely on it: it reads the length of
the page (`pagelen`), which the recon measured as the platform's own page
length, and it reports a list as a part of one when a page came back full
and the platform named no next page.

## The scopes the reads need

| Read | Scope |
|---|---|
| The pull request | `read:pullrequest:bitbucket` |
| The diff and the diffstat | `read:repository:bitbucket` |
| The issue, its comments and its remote links | `read:jira-work` |
| The body of a page | `read:page:confluence` |

The **diff and the diffstat are refused with a 403 without
`read:repository:bitbucket`** — they are read from the repository, not from
the pull request. The manifest of the root app declares
`read:confluence-content.summary`, which is not enough for a page body — the
page body needs `read:page:confluence`. The manifest belongs to issue #25,
and this folder names the scope it has to carry.

## The merge check never comes here

The merge check reads the key-value store and nothing else — no REST, no
model, no SQL. It runs on the merge path, where latency is a correctness
concern.
