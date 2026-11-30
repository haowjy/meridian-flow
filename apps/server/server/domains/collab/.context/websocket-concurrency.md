# Collab — WebSocket concurrency boundary

A tab's batch is imported into the loaded room as sent (`DocumentRooms.write`), relayed to the
room's other sockets and acknowledged at once; nothing is judged or refused for what it says. The
room saves the docs it changed within seconds (`debounceMs` 2 s after the last batch, at most
`maxDebounceMs` 10 s after the first unsaved one, `ROOM_SAVE_MAX_WAIT_MS`). So the ack means
received, not saved: a batch acked but not yet saved is lost if the server stops without its drain.
The tab still holds it, and its next Join sends what the room's version lacks.
On graceful shutdown the [app](../../../lib/.context/CONTEXT.md#composition)
closes socket connections and drains tree rooms first. Collab alone closes the
document rooms: each room saves until no dirty documents remain, then frees its
in-memory copies.

What a room has saved is reported apart from the ack, to sockets whose Join asked (`saved: true` in
its auth). The room keeps `saved` per doc: the versions its rows hold, as this process last read or
wrote them. It is set at load from the rows (`savedAtLoad`, before `forward()`) and moved only
after a save, a command or a seed commits, to versions read at the moment each row was exported
(`writeSnapshots`), never read back from the room after the insert's awaits, because a batch
imported during them is in the room but not in the row. A draft's room with no structure row of
its own reads its structure through a fork of Live's in-memory structure, which can hold ops Live
hasn't saved, so its saved structure is Live's saved structure, and it moves with each Live save
until the draft writes a structure row (`inheritsStructure`). Straight after the Join's answer
the socket gets a saved frame, a `DocUpdate` tagged `LORO_SAVED_CRDT`, stating every doc's saved
version (`RoomSync.saved`, about 26 bytes a doc: 8 KB at 300 docs, 78 KB at 3,000); after each
save that moved one, a frame naming the docs it moved, encoded once per save. Both go through the
same fragmenting writer as batches; nothing rides in the unfragmented `JoinResponseOk`, which a
large room's statement would push past loro-protocol's 256 KiB. Rows only grow (every save merges the stored rows
first), so a process's `saved` is a lower bound of what Postgres holds, whichever process wrote it.

Client-minted ahead refs from the saved content register on the save's
connection. The save and the first file to occupy a linked path share that
path owner's write key; a home link can add the account key on a rerun.
A rollback returns the exported keys to the dirty set before the rerun.
The browser's copy decides whether it may delete words from that, not from the ack
(`apps/app/src/core/transport/.context/CONTEXT.md`).
Two sockets relaying one update import it twice; Loro ignores the copy.

A command takes the document owner's write key and reads its copy of the
room inside its transaction, merged from the stored rows and the loaded room
(`DocumentRooms.read`, `commit`). It writes the rows of the docs it changed and hands its batch to
the loaded room only after commit, so a rollback never reaches an open editor. A tab's batch
takes no lock; the room's save takes the same key, so a save never lands between a
command's read and its commit.

A room loads only once its owner row exists. It keeps the owner’s write key
for saves and compaction. Debounce and idle timers start outside the scheduling
transaction, so a save can take its key without joining that transaction or
inheriting its open-root record.

Access is decided at the Join and ends when the gateway ends the room: a batch takes no edit
grant and takes no write key. Document rooms register under their Work and lineage owners, their
project and their document (`accessKeys` in `lib/loro-ws-handler.ts`), so an archive, a project's
deletion, a document's move to another source, or its coming into Live from a Work's draft (an
applied create, whose room was admitted as the Work's) ends them (`RoomError` `access-changed`),
and the client joins again at the new access (`writeLive` in `tree/adapters/tree-list-rows.ts`
names both).
