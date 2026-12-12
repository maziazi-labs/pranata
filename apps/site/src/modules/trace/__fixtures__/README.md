# The payload of the bug trigger

`issue-created.json` holds the payload of the **bug trigger** of the site app:
the event type `avi:jira:created:issue`, which is the one event the Trace
trigger of the app is subscribed to (`apps/site/manifest.yml`, trigger
`pranata-trace-bug-created`).

The test of the handler — `../onBugCreated.test.ts` — reads this file instead
of writing the payload out itself, so the payload can be replaced without the
test being written again, and so that the shape the handler depends on is
asserted in one place.

## What this is, and what it is not

**This payload is hand-written in the shape the platform sends, and it is not
a recording of a live trigger.** The values in it are placeholders and the
ticket in it is the demo ticket of the repository (`PROJ-114`); nothing in it
was copied out of a live site. No trigger of this app has been captured from
the platform's own event log yet, so the shape here is the shape the
handler's own types describe and the shape the trigger is subscribed to — not
a shape that was observed.

The same rule holds in `src/llm/__fixtures__/README.md` for the answers of
the reasoning layer: a fixture that is not a recording says so, and is never
written as if it were one.

## The fields the handler reads

The handler reads these and nothing else:

- `selfGenerated` — the first statement of the handler. `false` here: the
  event was caused by a person, not by the app itself.
- `issue.key` — the key of the issue. The decision that is written down names
  it, and the cache of the attribution is read by it.
- `issue.fields.issuetype` — the kind of the issue. Only a bug and an
  incident are attributed; a story and a task are not.
- `issue.fields.summary` — the title of the issue, the first half of the
  report.
- `issue.fields.description` — the report itself, the second half. It is read
  as a text or as a document; it is a text here.
- `issue.fields.created` — when the issue was created. It is the moment the
  decision is written down under.

The handler does not read `eventType`; the file carries it because it is part
of the payload of the trigger, and because the name of the event this payload
is of belongs with the payload. The platform sends more than this as well.
The payload in the file is as small as the handler allows: every field that
is not read is left out, except the name of the event, which belongs with the
payload of the trigger. The test `carries the event it is of, and nothing
else` says so.

The report of the payload names a file (`src/export/report.ts`), because a
report that names no file leaves the handler nothing to look for.

## How to replace it with a captured payload

1. Let the trigger run on a site, and take the payload the platform
   delivered out of the platform's own event log for that run — the trigger
   invocation the developer console records.
2. Diff it, field by field, against the file that is there now:
   - a field the log carries and the file does not is a field the platform
     sends that the fixture does not have;
   - a field the file carries and the log does not is a field the fixture has
     that the platform does not send.
3. Put the captured payload in the file, keeping only the fields the handler
   reads, and run the test. The shape tests in `../onBugCreated.test.ts` say
   what the file now holds and what the handler will do with it.

A payload captured on a real site carries the real ticket and the real report
of that site. Nothing in the test depends on the placeholder values: the key
of the issue, the moment it was created, and the files the report names are
all read out of the file.
