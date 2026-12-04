# @meridian/document-model

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Discard and reopen](src/discarded.ts)
- [review units](src/changes.ts)
- [removed paragraphs](src/removals.ts)
- [Undo](src/take-back.ts)
- [room boundary](src/rooms/document-rooms.ts)

Shared Loro document shape. No ProseMirror at runtime; callers supply a
`ShapeSchema`.

- Free every `RoomDocs` copy you create, after destroying any editor. Keep Loro
  handles in `scoped`, `inText` or `inMap`; they are WASM allocations, as are
  vectors and cursors. Store versions and cursor bytes as plain values. Run
  the [two-editors probe](../loro-prosemirror/.context/qa/two-editors.md) with
  `HANDLES=1` when touching a handle path.
- Read through `StructureView` and the normalizer. Never read override maps or
  text deltas to decide what shows. Write structure through `StructureWriter`
  and shown text through `replaceText` and `writableText` (the latter notifies
  Undo before writing). Never write a base map from a fork. Resolve text by
  `textOf(id)`, not by assuming the block ID is the text key. Follow
  `applyOps.renamed` after materializing an empty placeholder; never store
  the placeholder ID.
- `previous` and `since` let writes and reads skip untouched blocks. Pass only
  the actual previous or current projection, respectively.
- Use `docs.at(frontiers)` for planning and export from the destination's
  `writeVersion()`, not the planning copy's version. Give each writer a fresh
  peer; each fork text generation uses its own marked peer.
- Import through `RoomDocs.importBatch` or `forward`, never a constituent doc.
  They answer unread removals before readers run. Publish and save any
  returned restore as a local write. Import and acknowledge the entire
  batch, never a subset on corrupt data or a cutoff.
- A removal and its order key share one slot: a second map would let Undo
  delete the record while leaving the removal. Record only the topmost
  removed block and the state versions (not oplog versions) it saw. Never
  re-key a removed block while reordering siblings. Press removals don't
  keep the caret, but unread typing can still answer them.
- Undo uses [`take-back.ts`](src/take-back.ts) in every surface. Keep each edit's original
  `Edit.read` through every Undo and Redo; taking it again would let Redo
  remove typing the original edit never read. Commit rule-driven restores
  outside Undo tracking. Record turn or press attribution in the commit,
  not in transaction origin.
- One `applyOps` insert allocates a contiguous order-key range. Send a reply's
  header and body in the same insert: separate inserts in the same gap can
  interleave with another peer.
- A move of text between blocks must record its pieces; review never guesses
  by comparing text. Apply stamps a removal with the Live text it removes.
  Do Apply and Discard on command copies; for Undo Apply take back Live
  first so the fork can preserve and show the reversed change on forwarding.
  Late unread draft writes can reopen the whole discarded change. See
  [draft text and discarded changes](.context/state-machines.md).

[Round-trip probe](../loro-prosemirror/.context/qa/round-trip.md) ·
[Block changes fuzz](../loro-prosemirror/.context/qa/block-changes-fuzz.md)
