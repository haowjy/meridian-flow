# Compaction surfaces

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [divider](../compaction/CompactionDivider.tsx)
- [compaction state](../compaction/compaction-model.ts)
- [queued controls](../thread-controls/thread-controls.ts)
- [composer response](../ChatComposer.tsx)

What the writer sees of compaction. The data contract is the runtime's
([`packages/contracts/src/threads/README.md`](../../../../../../packages/contracts/src/threads/README.md)).

## Rows and replies

A compaction row never splits a reply (keeping one action row and one Info scope
across both parts), and deliveries never attach across a divider. A reply never
spans the fork point or two owners.

Only compaction boundaries draw a horizontal rule. Pre-compaction
`compaction_notes` turns are model-only plumbing and draw no transcript row.

The empty, complete assistant turn directly before a compaction is the reply a
context overflow completed before recovering; it draws no row.

A divider is a closing turn for the failed-reply rule (`chatMovedPast`): a failed
reply followed by one no longer offers Retry. A queued command isn't a transcript
row and doesn't count. An autocompaction's failed reply comes after its divider, so
it stays current.

## The divider

The client owns no reason-specific failure copy: a manual failure is a card with
the server's generic `turn.error`, or a fallback when that is null. A failed
divider keeps a neutral label; only its card reports failure, so
nothing survives once a replacement is queued. An autocompaction's failure stays
quiet, carried by the failed reply under the newest message.

A complete divider offers Fork and Info, not reversal, Copy or Hand off. Any local terminal
divider (`complete`, `cancelled`, or `error`) also offers Edit (loading `/compact <instructions>`
into the bottom composer to create a sibling compaction) and shows `< k / N >` when branched.

## Composer during a run

Only a handoff brief has its own Stop; every other run, compaction included, uses
the chat's Stop.

## Queued commands

`/compact` always runs as the command and is never sent to the model as a message.
The app doesn't pre-check a chat with no completed reply: the server refuses with
409 `compact_requires_completed_reply` and the refusal shows on the command's row.
Queue order is the server's, and the client special-cases none of it.

Enqueue mints the id optimistically and retries under the same id, because the
server treats a repeat as the original. Queued commands render at the transcript
tail and take no transcript position until they run. A queued row's withdraw
(Stop on a compaction, Undo on a write-mode switch) cancels the command before
it runs; it is not the Stop of a running divider.

Stop on a queued row removes it at once and, once any in-flight enqueue settles,
always calls the server, even for a row whose enqueue looked failed: only the
response may have been lost, and a command the client hid can't be allowed to run
unseen. The server answers `withdrawn`, `already_started` or 404.

- A confirmed answer keeps the id hidden against stale run-state records. On
  `already_started` the row goes and the pending divider carries the state.
- A 404 only drops the local send: the enqueue may still have been committing, so
  if the record lists the id later the row shows again.

A queued row stays until a transcript turn carries its control id or proof shows
it won't run: this device's Stop, or an accepted snapshot at or after the record
that dropped it whose turns lack the id. A dropped row asks for that snapshot.

Rows and dividers carry no live region because virtualization unmounts them;
announce through the global polite announcer.

Compaction turns have no AG-UI stream, and a cancelled one ends without
`RUN_FINISHED`; see [thread live updates](thread-live-updates.md).
