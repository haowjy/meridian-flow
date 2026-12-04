# @meridian/loro-prosemirror

Our binding of ProseMirror to the document shape in `@meridian/document-model`. Design:
`work/local-first-design/loro-build/design.md` §6 in the docs repository.

- Between transactions the editor's document is the docs' read plus the removed blocks it keeps
  for its caret (`readProseMirror` with `LoroSyncState.kept`, almost always empty). Start an
  editor's state from the read, and keep it true: every local write is computed against it, and
  every read or write the binding makes while prose blocks are kept passes them (`kept`). Read
  with the editor's schema at mount.
- Code readers use `readCodeShape` (or `readCodeBlock` for the ProseMirror node). It picks the
  first visible root code block, without deleting other stored blocks. An empty code file
  initially has no stored block. Its first writer uses the same reserved block and text key
  as every other first writer (`writeCodeBlock`), so a peer can type before seeing the
  creator's write. Once stored, the block is the file itself: Undo takes back text, not the block.
- Import a peer's batch with `importRemoteUpdate` (`room-imports.ts`, the room's one import door), never `RoomDocs.importBatch` or `doc.import`.
  It holds the batch while an editor on the room is composing (an import mid-composition doubles
  or drops the composed text), and forwards a Live batch into every draft its holder registered
  (`registerDraft`, for the fork's whole life, editor or not); a Live copy's own writes forward
  them through `forwardLocalWrite`. The import answers a removal the batch brings that did not read
  this copy's typing before any editor reads it; the caller's `publish` sends that restore, and a
  draft's forward restore goes out through the `publish` it was registered with.
- A draft's write records the blocks its transaction moved text between (`movedPieces`, read from
  the steps: a replaced range that starts in one textblock and ends in another, which covers a join,
  a delete or typing across a paragraph boundary and text ProseMirror reads back from the page (IME,
  dictation); kept text that lands in a block with another id, which covers Enter and a paste of
  paragraphs into one; and a drop, `uiEvent: "drop"`, from the blocks it deleted from to those it
  inserted into), so review takes them as one change. Any other caller of `writeProseMirror` on a
  draft that moves text between blocks passes `pieces` too.
- Every block the editor hands the binding has a unique `id`. The app's block-id fixer gives a
  split or a paste its ids inside the same transaction; the binding throws on a missing or
  duplicate id rather than inventing one. In prose, the one id the binding changes is an empty container's
  placeholder `<container>/empty`: its `filterTransaction` gives a node holding one a fresh id
  (`newBlockId`, from the caller) once it is anything but that container's one empty paragraph,
  so the docs never store a placeholder id (`writeDocument` throws if one would be). It runs
  before or after the fixer's filter alike: the fixer never gives a placeholder id, and a renamed
  node is unclaimed by any other. Typing into a placeholder is still typing for the history: the
  write stores the paragraph, and the burst stays one Undo step. An editor whose node view rebuilds
  a textblock on any attribute change breaks an IME composition at that rename: the app's
  paragraph view keeps its element.
- Two comments on the same text are two style keys, `comment_<id>`; `marksOf` orders marks the
  same on every peer.
- Typing (one replace of inline content inside one textblock) goes through `replaceText` on that
  block's text doc alone; any other change goes through `writeDocument`. `replaceText` writes a
  style op only where Loro's stored style differs from the editor's, so typing inside a mark is
  one op.
- A change costs what it touches, by identity. The codec maps each ProseMirror node to its
  `ShapeBlock` and back (`blocksOf`, `nodeOf`), so a node a transaction left alone is the block it
  was. A write passes the transaction's starting document as `previous` and compares only the
  blocks that are new objects; a remote batch is read with `since` (the editor's document, the
  doc keys the batch changed) and keeps every other node. A Discard record also invalidates
  its paragraph, even when the batch writes no text. Both
  lean on the invariant above: a `previous` or `since.doc` that is not what the docs read as
  writes or shows the wrong thing.
- Ctrl+Z is `UndoHistory` (`history.ts`), passed to the plugin as `history`: one Loro
  `UndoManager` per text doc the copy writes, and editor steps over them. Don't build a text
  inverse of our own: Loro's manager keeps inverses as positions carried through later edits,
  which is what a chain of dependent steps needs (design §6). A manager records only commits
  made after it exists, so it is created at the doc's first write (`RoomDocs.beforeTextWrite`);
  every local write into the copy that no Ctrl+Z should take back commits under
  `UNTRACKED_ORIGIN`, or it becomes an item that blocks the steps below it on that doc.
  `destroy()` the history before freeing the docs: each manager is WASM memory.
- The structure doc has no manager. Every step runs (design §2, "An Undo always runs"):
  `UndoHistory` keeps what each step did as a `document-model` `Edit` (structure values, text
  spans); a run undoes or redoes the step's items on each text doc's manager, then
  `putBackValues` writes its values back, a block it made going as a removal, and runs rule 1 over
  what it wrote. That rule is `document-model`'s (`take-back.ts`), shared with the press's Undo:
  change it there, not here. A step whose run changes nothing (a peer already took out all it
  did) leaves the history. A step's `Edit.read` is taken once, at its write, and no run retakes it:
  every Undo and Redo counts what the step read. A join's Redo copies only the text the join read,
  so a peer's typing in the joined block must bring that block back and a
  Ctrl+Z after a Redo of a table must keep a peer's paragraph in it. The history keeps steps (500), not manager items: a manager has no
  item limit, since one typing step split by a peer's batches is an item per key, and a limit
  would drop part of it. Typing joins the open step within `GROUP_MS` (500 ms); writes from the
  same view's IME composition (`tr.getMeta("composition")` qualified per plugin instance, because
  ProseMirror numbers compositions from 1 in each view while views share one `UndoHistory`, plus
  a 50 ms post-`compositionend` window for a final typing transaction that arrives after the end
  event without `composition` metadata) stay in that step however long the writer pauses.
  `groupStart()` runs in `beforeTextWrite` before each text doc's first commit in the step so
  every commit to that doc in the step (including a cancelled composition) merges into one manager
  item. Any other write starts a step, and a write that sets structure ends it. Undo and Redo
  commits carry no message: attribution reads them as the writer's.
- The caret rule (design §1, "Removed blocks"): when a peer's batch removes the block holding the
  selection's head, or a block above it, the editor keeps every removed block on that path in its
  document. Discard and press inverses do not keep their removed blocks for the caret: the
  press already restored the version the writer asked for. Later typing can still answer their
  removal records. A local transaction with a step inside a kept block restores them (`restore`, which
  publishes) and then writes as usual; any other write leaves them removed in the docs. The head
  leaving them ends it, and `appendTransaction` reads them off the screen. A local import
  (an Undo or command) keeps nothing new. Call `prepareLocalChange` before writing, while
  the editor and the docs agree on positions, then notify with the changed keys. Non-`TextSelection` selections
  (`NodeSelection`, `CellSelection`, `GapCursor`, `AllSelection`) are kept as mapped across
  `remoteTransaction` rather than reconstructed from text cursors.
- Destroy the `EditorView` before freeing its `RoomDocs`: destroying it releases held batches into
  docs still alive.

Probes: [round-trip](.context/qa/round-trip.md), [two-editors](.context/qa/two-editors.md).
