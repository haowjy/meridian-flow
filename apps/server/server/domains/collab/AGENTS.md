# domains/collab

Coordination and persistence for live documents. A document's Live text lives in its Loro room
(`DocumentRooms` on `document_snapshots`, `rooms/postgres-document-rooms.ts`); every read, write,
seed, copy and derivation goes through it. A draft's text is a fork room of the document
(`fork:<draft>:<document>`): the file grant sends a Draft chat's write there (`destinationAt`), and
the agent-edit host picks the room from the call's destination (`agentRoomFor`).

- A model write is one `modelEdits().write` in its command transaction: it commits a Loro batch through `DocumentRooms` ([model edits](.context/model-edits.md#edits-on-loro-rooms)). Nothing holds a write for a later save.
- Every room copy (`DocumentRooms.read`, a `RoomDocs`) has one owner that frees it.
- Derive read models from a cut of the Live room taken under its owner's write key and stamped with
  `documents.content_seq`, which every committed Live save bumps. Anything that rewrites room rows
  without changing the text (history compaction) leaves `content_seq` alone.
- Flush rooms before the caller opens a transaction or after it commits. A save opens
  its own keyed transaction; it cannot join a command.
- Schema-aware reads, seeds and writes go through `domain/markdown-document.ts` and
  the scoped link codec.
- A press's tree half is the project-tree package's `applyDraft` and `discardDraft`, run
  through `treeListStore.submit` in the press's command transaction (each list the Work spans);
  collab writes no tree row. A press's Discard puts
  what the Work created in live's Trash; its Undo makes it pending in the Work again, and
  Trash's Restore brings it into live instead
  ([press](.context/press.md#discard-and-what-goes-to-trash)); Work purge's leaves it in no view
  until retention purges it.
- A model edit plans under the lock its append takes, on the one connection of its command (`modelEdits().write`). Nothing reachable from it may open a second connection or wait on one; see [model edits](.context/model-edits.md). Each tree tool call is such a command too.
- `mergeCodeText` reads and appends under the document owner's write key inside the caller's transaction. It keeps the live text where the base→target patch and Live changed the same text (an Agent package's Undo).
- Destination selection is explicit: don't infer live versus a Work's view from a thread mode.

## Depth

[`.context/CONTEXT.md`](.context/CONTEXT.md) holds the contracts and links its focused pages.
