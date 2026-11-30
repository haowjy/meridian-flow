# @meridian/document-model

A Meridian document as Loro docs, shared by the browser, the server and agent-edit. Design:
`work/local-first-design/loro-build/design.md` §1 and §4 in the docs repository.

- A document room holds one structure doc (value maps `parent`, `order`, `node`, `attrs`,
  `pieces`, keyed by block id) and text docs keyed by doc key (`RoomDocs`),
  not by block id. Use `textOf(id)` to read what a block shows. A draft's fork writes only the `d.*` override maps and its own forks of the text
  docs it wrote; it reads Live's text for every other block. Discard switches which text doc
  its paragraph reads; see [text generations](.context/state-machines.md). Never write a base map from a fork:
  `StructureWriter` is the one writer of structure values. A press deletes the overrides it read
  (`deletePressed`), and an Undo puts back the values its edit changed and nothing more
  (`putBackValues`). Never read a `d.*` map directly; go through `StructureView`, and tell a
  stored map's kind by `mapKind`, not by its name.
- Every `LoroDoc` is WASM memory no garbage collector frees. Whoever creates a `RoomDocs`
  (`create`, `load`, `draftOf`, `fork`, `at`, `DocumentRooms.read`) calls `free()` on it; any use
  after that throws `RoomDocsFreedError`. In the browser, destroy the `EditorView` first, then free
  its docs. A planning view at a read's frontiers is `docs.at(docs.frontiers())`, not a raw
  `forkAt`: it works after the history cutoff and frees like any copy. Export its writes with
  `view.exportSince(docs.writeVersion())`; the view's own `version()` ships a block it forked from
  Live with that block's whole history.
- Every container and cursor Loro returns is a WASM handle that no garbage collector frees: use it
  inside `scoped`, `inText` or `inMap` (`handles.ts`) and never keep one past its call; `DocCursor`
  holds a cursor's bytes. Versions are plain values (`version.ts`, below). Run the two-editors probe
  with `HANDLES=1` after touching code that makes handles: it names any left unfreed.
- Every reader goes through the read normalizer (`readDocument`, `readInline`, `StructureView`,
  `textUnits`), and every writer compares against it, so a merged state the schema forbids reads
  the same on every peer and a write-back emits nothing for it. Don't read the maps or a text's
  delta raw to decide what a document shows. Every text write goes through `replaceText`, which
  addresses shown units. The unstored empty paragraph an empty container or document shows has
  the placeholder id `<parent>/empty` (`emptyParagraphId`), which no block is ever stored under:
  the first write into it stores a paragraph under a fresh id (the binding renames the editor's
  node in the same transaction; `applyOps` takes `newBlockId`), so the id never leaves its parent
  and never names a removed block. `writeDocument` skips it only as its container's one empty
  block (`storedOf`, `isDerivedEmpty`), and throws if it would store a new block under one;
  `applyOps` addresses it through `derivedEmptyParent` and returns the fresh id it stored each
  placeholder under (`renamed`). A caller that goes on addressing the paragraph after the call
  must follow `renamed`: agent-edit moves the paragraph's ref onto the fresh id
  (`LoroDocument.apply`), or a later edit in the same command finds no block.
  Which blocks show is one function, `StructureView`'s `showRule`. Don't write a second copy of
  it. A local write
  into a text doc takes the doc from `writableText`, which tells `beforeTextWrite` listeners
  first: the editor's Undo starts its Loro `UndoManager` for the doc there.
- `writeDocument`'s `previous` and `readDocument`'s `since` make a write or a read cost what
  changed: a block that is the same object as in `previous` (under the same parent) is not
  compared, and a read keeps `since`'s object for every block that reads as it did. Pass them
  only with what the docs read as now; with neither, both work on the whole document.
- A removal is a record in `order[id]`, JSON text of `{ at, seen }`: the key the block had, and
  the `DocVersion` the remover's copy showed of every text doc under it (its state's, not its
  oplog's: a view checked out at a read holds ops it never showed). `StructureWriter.remove`
  is its one writer, on the topmost removed block only. A write that re-keys siblings never
  re-keys a removed block the editor keeps (`orderKeys`' `pinned`): a new key would bring it back. What shows is the structure doc's alone: a
  block shows when its `order` is a key (`isOrderKey`, a first-character test; no read parses a
  record) and its ancestors show. A removed block comes back only by a write of its key:
  `restore`, an Undo's `putBackValues`, or rule 1, which `RoomDocs.importBatch` and `forward` run on every
  import, before any reader: they return the restore the copy wrote (`Imported.restore`), and its
  holder sends and saves it like a local write (`encodeChanges`). A restore only sets `order` back
  to the record's key: a block a split or a join copied can then show beside its copy, which the
  writer deletes. They are the doors for incoming batches; never import into one of its docs directly. `removals.ts` holds the rule's functions; `UNTRACKED_ORIGIN` commits keep them out of
  every Undo history. Never move the record into a second map: an Undo can then delete it while
  another peer's removal stands.
- A batch is an envelope of `(docKey, bytes)` (`encodeEnvelope`); a room's version is the same
  shape with version vectors (`encodeRoomVersion`). In code a version is plain peer counters
  (`DocVersion`, `RoomVersion`, `version.ts`), never a Loro `VersionVector`: a vector is WASM
  memory too, and versions are read on every batch, so one that escapes leaks per keystroke for
  the life of a tab or the server. A function that needs a vector makes it with `withVector` or
  reads one out with `plainVersion`, which free it. Import and acknowledge a batch as one:
  `importBatch` and `load` check every entry before touching any doc, so bytes that aren't Loro's
  (`CorruptDocBytesError`) or an update below a doc's shallow cutoff (`HistoryCutoffError`)
  import nothing.
- Every Undo follows one rule (`take-back.ts`, design §2 "An Undo always runs"): the editor's
  Ctrl+Z and Redo, a press's Undo, a turn's restore press and agent-edit's undo. It runs whatever was
  written since. Text goes back by its inverse, which deletes the edit's characters that still
  stand and puts back the ones it deleted (Loro's `UndoManager` in the editor, `textInverse`
  here). Structure goes back key by key to the value before the edit, last writer wins. Every
  edit, stored or an editor step, keeps what its copy showed of the text docs under the blocks it
  touched (`Edit.read`, `readOf`, taken at the edit and never again; Discard counts its
  old text before changing which doc each paragraph reads: an editor step's
  Undo and Redo count what the step read, not what a run since showed, or a Redo of a join, or a
  Ctrl+Z after a Redo, takes a peer's words the step never read). A removal the Undo writes counts as
  read only those versions, what its record had read, what a removal below it read and the Undo's
  own ops; a doc outside them is unread. Under a block the edit made, a doc that shows no character the edit's
  copy didn't and the undoing side didn't put back counts as read whole (`showsUnread`): ops whose text an Undo
  since took out bring nothing back. Rule 1 (`answerRemovals`) then runs
  over the Undo's commit, the text it put in, the shown blocks it moved and the blocks it brought
  back (a container a peer removed around one comes back too), so a block anyone typed into comes
  back and no one's words leave the screen. Text can show twice, and a later write over
  the edit's characters can lose letters with them: the owner accepted both (design §2). The text
  inverse reads a delete beside an equal insert as no change only when the insert's characters
  are the undoing side's (`unchanged`, `putBackBy`): the edit's own peers, the Undo's copy, or a
  copy whose commits name an author (an earlier Undo's or press's); a writer's retype is a real
  change. Don't add a test that leaves an Undo out; the one case an Undo
  can't run is history cut away (`holdsEdit`). Every commit message is `commit-message.ts`'s:
  who wrote it (`by`: a turn or a press; none is the writer).
- Each writer takes a fresh peer id (`freshPeerId`, `freshServerPeerId`). Live and the
  structure use their room's peer; each fork text doc takes its own marked peer so generations
  of the same paragraph can merge without reusing op ids. The mark is independent of the
  server/client split. A draft's Live copy always takes a distinct room peer.
- The block-change model (`changes.ts`, `invert.ts`; design §2) works on a draft copy and forwards
  it first. `changedBlocks` groups what differs from Live into changes: blocks under an inserted
  or removed container, and blocks a write moved text between, by the `d.pieces` record that
  write made (`WriteOptions.pieces`; one key per pair, `pieceKey`). The writer of a split or a
  join says which blocks they are; nothing here compares two texts to guess. Records form a graph:
  changed blocks connected in it are one change. A record goes when a press deletes it with the
  changes it holds (`piecesOf`); a record whose blocks no longer differ groups nothing. A block
  hidden on both sides is never a member: under a changed block, or linked to one by pieces, it
  hangs off that change (`BlockChange.hidden`), so a press writes none of its overrides into Live
  and deletes them with the change. It runs on every fork save and Live batch, so it reads only
  blocks the fork holds text or an override for (a block with neither reads as Live's).
  `applyBlocks` imports the fork's text into
  Live and writes the chosen overrides there, a removal as a new record stamped with the Live
  version the writer was shown (`liveVersion`; a text doc it lacks counts as never shown);
  `discardBlocks` returns the fork's paragraphs to reading Live without writing text.
  Both settle the overrides they read. Discard keeps the structure of blocks not visible in Live
  under a removal record without changing their text keys. The server answers it when an unread
  draft write arrives, not when a removal came from Live. For paragraphs that read Live after
  Discard, only the server merges a retired text doc back when a draft write in it is absent
  from both the Discard's record and Live. An unread draft write in any fork-owned doc a
  discarded change recorded brings the whole change back, including the other half of a split
  or join. Reopen imports the old text of shown members into the current docs, never sets
  their old text keys. Structure keys point to the Discard that hid them; reopening that record only
  affects keys that still point to it. See [discarded changes](.context/state-machines.md#discarded-changes).
  Run each on a
  command's own copy, so the press's writes have peers no later write shares. Each returns, per
  change, the edit it made in each room (`PressedChange`, JSON for `press_changes`). `undoPress`
  takes both sides of every change back (`takeBack`), Live's first; then the fork is returned to
  pending. A press over several drafts is undone one draft at a time, newest first.
  A turn's restore press (its card's `Undo turn`) is the same rule: `undoEdits` over the turn's stored edits, newest first (the
  server's `drizzle-turn-restore.ts`); there is no frontier restore. The hand-run fuzz is
  [block-changes-fuzz](../loro-prosemirror/.context/qa/block-changes-fuzz.md); run it at 10,000
  seeds after changing any of this.
- No ProseMirror at runtime: callers pass a `ShapeSchema`, which `@meridian/loro-prosemirror`'s
  `shapeSchemaOf` builds from the schema.

`./rooms` is the server's one door to a document room (`DocumentRooms`) and its in-memory
adapter, which keeps the door's orderings but saves only on `flush` and `unload`. The hand-run
probe that exercises this package with the binding is
[round-trip](../loro-prosemirror/.context/qa/round-trip.md).
