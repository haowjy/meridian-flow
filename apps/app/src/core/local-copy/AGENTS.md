# core/local-copy

The browser's stored copy of one room, for every kind of room (a document's Live or fork room,
a project's or account's tree list). `LocalRoomCopy` owns the IndexedDB store (a snapshot per doc
key plus a log of envelope batches, layout in `local-copy-store.ts`), appending and compacting
it every 200 batches, the `BroadcastChannel` that carries a tab's batches to the other tabs, and
the `copy` port the transport joins with. A session hands it a `CopiedDocs` (`RoomDocs` is one;
the tree list adapts its one document) and decides what to do with each batch it imports.

- A new room kind uses `LocalRoomCopy`; don't open `LocalCopyStore` or a copy channel from a
  session.
- `scope` keeps tabs that hold different copies under one name apart (the tree list's id).
- `copy-names.ts` is the one place a stored copy's name is built for lists; the document
  copies' names (and their per-incarnation locks) live in `core/editor/local-document-copies.ts`.
- `release` drops the store without writing (a copy about to be deleted); `close` compacts first. A compaction is skipped when another tab wrote or compacted since this tab read: clearing the log would lose its edits. `replace` swaps the whole copy and its owner in one transaction and is never skipped for another tab's edits (a tree list's identity changes with its data), unless the store already names that owner: then another tab replaced it first and its edits stay. An `append` for an owner the store no longer names is dropped; the owner is checked inside the store's own transaction.
