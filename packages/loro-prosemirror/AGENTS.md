# @meridian/loro-prosemirror

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [editor binding](src/sync-plugin.ts)
- [document conversion](src/codec.ts)
- [Undo](src/history.ts)
- [room updates](src/room-imports.ts)

Bind ProseMirror to `@meridian/document-model`.

- Mount from the room's normalized read using the editor schema. Between
  transactions the editor must equal that read plus its kept caret path;
  pass the kept blocks to every read and write. Only give `previous` or
  `since` a document satisfying that assumption.
- Code readers don't delete extra stored blocks. Every first writer uses
  the same reserved code block and text key so it can type before seeing
  another writer. Undo the text, not the code block.
- Import peers through `importRemoteUpdate`, not the raw room or Loro doc.
  It protects IME composition. Register a draft for the whole fork's
  life, including when no editor is mounted, and publish its returned
  restores. Forward a Live copy's own writes too.
- Record pieces in draft writes that move text across blocks, so review
  treats both ends as one change. The editor supplies unique IDs in its
  transaction. Materializing an empty placeholder must keep the DOM
  textblock in place or IME loses composition.
- Use Loro's `UndoManager` for text so inverse positions track later edits.
  Create it before the first write and destroy it before freeing docs.
  Use `UNTRACKED_ORIGIN` for writes not managed by editor history. Limit
  editor steps, not manager items: interspersed peer batches can split one
  step across many items. Keep an IME composition in one step; qualify its
  counter by view because views share history but number independently.
- Structure Undo uses the document model's rule, not a second text manager.
  Keep each step's original read on every Undo and Redo.
- A peer removal keeps the selection head's path on screen until the head
  leaves or typing restores it. A removal marked not to keep the caret
  (Press or a package merge) skips this rule; a local import keeps nothing new. Map non-text selections rather than deriving
  them from text cursors. Call `prepareLocalChange` while the editor and
  docs still agree on positions.
- Destroy the editor before freeing docs; teardown can deliver held batches.

Changing sync, Undo, or the binding? Run `pnpm test:probes round-trip block-changes-fuzz two-editors`.
