# The payload of the check trigger

`pullrequest-created.json` holds the payload of a **pull request trigger** of
the Bitbucket app: the event type `avi:bitbucket:created:pullrequest`, which
is one of the two events the Check trigger is subscribed to
(`apps/bitbucket/manifest.yml`, trigger `pranata-check-pull-request`; the
other one is `avi:bitbucket:updated:pullrequest`).

The test of the handler — `../onPullRequest.test.ts` — reads this file instead
of writing the payload out itself, so the payload can be replaced without the
test being written again, and so that the shape the handler depends on is
asserted in one place.

## What this is, and what it is not

**This payload is hand-written, and it is not a recording of a live trigger.**
The values in it are placeholders, and nothing in it was copied out of a live
site. The *shape* it follows is the one the repository's own notes write
down — `apps/bitbucket/src/api/repositoryRef.ts` records that the payload was
seen by the recon probe in the development workspace on 2026-12-09 — but this
file holds no captured payload: no trigger of this app has been captured from
the platform's own event log yet.

The same rule holds in `src/llm/__fixtures__/README.md` for the answers of
the reasoning layer: a fixture that is not a recording says so, and is never
written as if it were one.

## The fields the handler reads

The handler reads these and nothing else:

- `selfGenerated` — the first line of the handler. `false` here: the event was
  caused by a person, not by the app itself.
- `eventType` — the handler only acts on an event whose type is a pull
  request event (`avi:bitbucket:…:pullrequest`).
- `repository.uuid` — the repository the pull request belongs to. The
  platform spells the uuid with braces, and the handler unwraps it once, at
  the boundary (`apps/bitbucket/src/api/repositoryRef.ts`).
- `repository.slug`, `workspace.uuid` — read by the same reader, to know the
  slug of the repository and the workspace it is in.
- `context.cloudId` — the fallback of that same reader for the workspace. The
  reader consults it only when the payload carries no `workspace.uuid`; this
  payload carries one, so the fallback never fires here. The field is in the
  file because the platform sends it.
- `pullrequest.id` — the number of the pull request. It has to be a positive
  whole number that fits in a JavaScript number, or the handler returns
  quietly.

The platform sends more than this. The payload in the file is as small as the
handler allows: every field the handler does not read is left out, and the one
field it reads only as a fallback — `context.cloudId` — is in the file because
the platform sends it. The test `carries nothing the handler does not read`
says so.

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
   reads, and run the test. The shape tests in `../onPullRequest.test.ts` say
   what the file now holds and what the handler will do with it.

A payload captured on a real site carries the real uuids and the real numbers
of that site. Nothing in the test depends on the placeholder values: the
number of the pull request and the uuid of the repository are both read out
of the file.
