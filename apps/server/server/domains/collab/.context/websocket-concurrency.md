# WebSocket concurrency and durability

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [socket update boundary](../../../lib/loro-ws-handler.ts)
- [room ownership](../rooms/postgres-document-rooms.ts)
- [model room writes](../adapters/drizzle-agent-room.ts)

An Ack means **imported**, not persisted. A tab retains its update and exchanges it
again if the next Join finds the server lacks it. The browser can drop its saved copy
only using saved versions, not Acks. This distinction matters when an unsaved batch
survives in a tab but not the server process.

Saved versions are what committed rows hold as far as this process knows. Capture
at export, not after an awaited insert: typing can change the room in between.
A fork with no structure row inherits Live's saved structure, not the potentially
unsaved version of the loaded copy. A process reports a lower bound; saves merge
stored rows first. Keep join version and saved frames separate from the Join messages so they can
use the batch fragmentation path; a large room can exceed the unfragmented cap.

A save registers ahead refs under the same keys as arrivals and returns exported
keys to the dirty set on rollback. Debounce and idle callbacks start outside the
scheduling transaction. A command shares the owner's write key with a save, but
typing takes no key. Publish a command batch only after commit.

Access ends by key and the client joins again. A move or Apply that changes the
source owning a document must invalidate both the old and new access. See the
[room state machine](../../../lib/.context/state-machines.md#a-joined-wsloro-room).

On [shutdown](../../../lib/.context/CONTEXT.md#composition), stop the gateway and drain
tree admissions before collab saves and frees its document rooms.
