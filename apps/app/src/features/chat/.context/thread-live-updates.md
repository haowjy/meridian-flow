# Thread live updates

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [chat binding](../ChatView.tsx)
- [resume and catch-up](../../../../../../packages/thread-client/src/socket/ws-thread-subscription.ts)
- [Stop and hand-back](../../../../../../packages/thread-client/src/hand-back/operation.ts)

One mounted subscriber owns the thread's transport subscription and snapshot, and it
is the chat's one run-state feed. A thread that moved while the writer was elsewhere,
a run that wakes the parent from a background child's report, or a message another
client sent therefore renders without a reload.

## Snapshot revalidation

Publish a snapshot only after sync applies it inside the query function. A
cancelled autocompaction emits no `RUN_FINISHED`, so execution changes also need
a refresh. A passive tab learns another client's waiting message from the snapshot,
not a user-turn frame. Check gaps at refresh time so this tab's acknowledged
send need not refetch. Missing targets request history, not synthetic turns.

Don't gate refreshes on a mount-scoped latch or move the snapshot fetch behind a cache
window: either breaks live updates for a background child's report or another client's
message.

Reconciliation mechanics are in the app-level
[`.context/CONTEXT.md`](../../../../.context/CONTEXT.md).

## Joining a live run

Join from the newer of the first accepted snapshot's cursor or the held
delivery cursor; later reads don't rewind. Do not join a pending creation.
Activity and Work projections that join without a cursor refresh on acknowledgement
and gaps to cover missed changes. A live Work change uses the same list/snapshot
patch as a local pick, without waiting for the name or keeping a second cursor.

## Live CUSTOM events

[`reduce-turn-event.ts`](../../../../../../packages/thread-client/src/turns/reduce-turn-event.ts) reduces AG-UI `CUSTOM` frames by name. An unmatched name falls
through to an opaque custom block on the streaming reply and renders "Unknown
component", so when the server adds a CUSTOM name, add its branch and a reducer test in
the same change.

## Stop and hand-back

The operation is the shared thread-client one
([thread-client context](../../../../../../packages/thread-client/.context/CONTEXT.md));
the server's boundary and adoption facts are in the runtime
[delivery context](../../../../../server/server/domains/runtime/.context/delivery.md).
What only the app holds:

- References come back as chips only when the chat proves their owner
  (`chatReferenceResolver`): Scratch on this chat's lineage or its Work, Uploads
  on this chat, or a Space or home reference. Anything else comes back as its link
  text, so no content is lost. An
  image takes its type from the message's image block, not the extension.
- `StopStatus` belongs to the tab that pressed Stop. An answer naming a cancelled
  execution reads `stopping` while the held record still shows it. `failed` stays after
  the chat goes idle and with text in the composer, so the retry stays reachable.
- A compaction divider's Stop is this one; only a handoff brief's own Stop uses the turn
  cancel route.
- While a hand-back is in flight, `hiddenWriterTurns` keeps those rows out of the
  transcript.
