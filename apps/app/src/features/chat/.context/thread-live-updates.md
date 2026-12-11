# Thread live updates

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [chat binding](../ChatView.tsx)
- [resume and catch-up](../../../../../../packages/thread-client/src/socket/ws-thread-subscription.ts)
- [Stop and hand-back](../../../../../../packages/thread-client/src/hand-back/operation.ts)

One mounted subscriber per thread is the only run-state feed.

## Snapshot revalidation

Publish a snapshot only after sync applies it inside the query function. Normal
run lifecycle events (`RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`, `meridian.usage`,
`meridian.turn.created`, `meridian.thread.status`) update the cell in place without
refetching the full snapshot: `meridian.usage` carries both the settled `ModelResponse`
(upserted onto the turn's `responses`) and running `threadUsage` totals, every
non-assistant turn (user, handoff seed, compaction, system) arrives as
`meridian.turn.created` (or `meridian.write_mode.switched` for mode
dividers), and cancelled autocompactions and settled handoffs emit `RUN_FINISHED` /
`RUN_ERROR`. Snapshot refetches are only for replay gaps and unanchored dividers.
Missing targets request history, not synthetic turns.

Don't gate refreshes on a mount-scoped latch or move the snapshot fetch behind a cache
window: either breaks live updates for a background child's report or another client's
message.

Reconciliation mechanics are in the app-level
[`.context/CONTEXT.md`](../../../../.context/CONTEXT.md).

## Joining a live run

Join from the newer of the first accepted snapshot's cursor or the held
delivery cursor; later reads don't rewind. Do not join a pending creation.
Work projections refresh on live receipt events and gaps (with `skipSnapshot: true`);
a chat Work move patches the cached thread list, feeds, and snapshot via the
project-chats row hint rather than invalidating `/threads`.

## Live CUSTOM events

[`reduce-turn-event.ts`](../../../../../../packages/thread-client/src/turns/reduce-turn-event.ts) reduces AG-UI `CUSTOM` frames by name. An unmatched name falls
through to an opaque custom block on the streaming reply and appears as an
undisplayable item, so when the server adds a CUSTOM name, add its reducer branch in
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
  text, so no content is lost. An image takes its type from the message's image
  block, not the extension.
- `StopStatus` belongs to the tab that pressed Stop. A failed status stays after
  the chat goes idle and with text in the composer, so Retry stays reachable.
- A compaction divider's Stop is this Stop; only a handoff brief's own Stop uses
  the turn cancel route.
- While a hand-back is in flight, `hiddenWriterTurns` keeps its rows out of the
  transcript.
