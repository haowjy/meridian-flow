# collab — live document infrastructure

This page records the contracts that cross collab's Loro rooms, persistence and transport boundaries.
The focused pages hold the press, authority, reversal and WebSocket details; this page keeps
their shared rules.

## Boundary

`CollabDomain` supplies the Postgres adapters around `@meridian/agent-edit` and
`@meridian/document-model`. A document's Live text is its Loro room (`DocumentRooms`,
`rooms/postgres-document-rooms.ts`, on `document_snapshots`): a structure doc and a text doc per
block. A draft's text is a fork room of the document (`fork:<draft>:<document>`, with its
`document_forks` row): a drafted write lands there, and the press applies or discards its changes
into Live with its tree records ([the press](press.md)).

A model's document write is a command (`modelEdits().run` and `.write`,
[model edits](model-edits.md)); its reads enter through the agent-edit router
(`domain/agent-edit-router.ts`), which runs each at the grant's destination (Live, or the chat's
draft fork), or in Live for a `version: "live"` read. A draft's owner is the
Work it belongs to (`drafts.work_id`; a Work has several and one default), or for a chat with no
Work its lineage (the first chat, its forks and subagents; a handoff starts a new one). A chat
writes into the draft its root names (`threads.draft_id`, read through `Thread.draftId`, which
falls back to the Work's default when the root's draft is deleted or of another Work).
Selection, deletion, and carrying a root draft can change the effective draft on more than
one chat. They compare the same effective-draft read before and after the change and enqueue
a [Work context refresh](../../runtime/.context/delivery.md) for each changed chat in the
same transaction.
`shared/draft-owner.ts` is the one reader of a draft's owner and lifecycle (`draftOwnerSql`) and
holds the move rule (`carryRootDraft`: a chat that changes Work carries an unshared draft and
names the destination's default otherwise). A Work's drafts are listed, made, renamed, deleted
(`deleted_at`, Undo restores, purged 30 days later with its forks) and picked for a chat in
`adapters/drizzle-work-drafts.ts`. A lineage is writable while some chat in it is live. Scratch
and upload content is always live.

Nothing holds a write: each lands in its command's transaction, so a read always shows the
writes before it.

The composition root wires required services and provider ports. It owns no business behavior
or mutable runtime state. What a command needs is required (`notices`, `threadContext`); the
optional deps are side channels a suite may leave out (events, room bounds, ahead-ref arrivals
and registrations, live text hints). `collab-facade.ts` only assembles the
domain surface. Agent-edit owns the memory-only mutation kernel; collab owns authorization,
persistence, and coordination.

## Revision and removal

Agent-edit's `cutRevision` (`@meridian/agent-edit/integration`) is the one revision derivation, for
the model's reads and writes and for collab's readers alike. It produces a revision from the room
version, holder URI, and sorted stored-link/image identities: the version covers every text and
structure change, the link spelling covers tree-only moves. Reads and applies compute the token
synchronously in their prepared link scope; an unverified recovery returns `null`, never a later
read's token.

A removed document's rooms end (`RoomError` `document-deleted`) only while the removal still
stands: `closeRemovedRooms` reads the removal records once, outside DB locks, and tells the room
gateway (`onRoomsEnded`) about the documents still removed. A `deleted` removal retains all bytes,
so restoring the document finds its text as it was.

## Save, replay, and grants

A model's write runs in its command's transaction: the append, the receipt and the stored tool
result commit together, and live rooms receive the write only after commit, so a rollback is
invisible to open editors. The grant is confirmed once per write and a write whose Work lost
access is refused. Document creation joins the caller's transaction: ContextFS or project
bootstrap declares the owner before it creates the identity and seeds the first text.

A chat's write mode (`threads.ai_write_mode`) picks where a write lands: the file grant's
`destinationAt` answers the chat's draft for a drafted source in Draft mode or where the place asks
for review, and Live otherwise. At a draft the agent-edit host reads and writes the draft's fork
room, except for a document only the draft holds, whose text is in its Live room (`agentRoomFor`).

A write into a room where the model has no frontier plans on the current room. A write with a
usable frontier plans on the room at that frontier and merges onto the current room. A write that
changes nothing still reports the changes since the frontier and records its own. Every model call
reads its room fresh through agent-edit's `readRoom`, a copy of the loaded room taken without a write key. A frontier is keyed by its room's name (`loroRoomName`: `live:<document>` or
`fork:<draft>:<document>`).

A call whose caller passes `frontiers` (the read and write tools, and reference reads, which
pass `recording` only) records an observation frontier in the room its result rendered from. A
write plans on the `planning` lookup when usable, otherwise on the current room; neither path
refuses concurrent text. An undo or revert records none: the batches its inverse committed into the chat's room join the
reply's own (`DocumentEditResult.updates`), which a later write plans on. `format: "edits"` reads
record none either. A model edit as a command
records its own, in its transaction ([model edits](model-edits.md#what-the-model-was-shown)).
See [runtime document text](../../runtime/.context/document-text.md#observation-frontiers).

An arrived write into an archived or deleted Work or a frozen lineage is kept in
its draft and answers `returned` with `kept: true`. A Scratch write instead lands live
in its own Work or lineage list. An archived Work's Scratch and its documents
join read-only until the Work is unarchived. A purged draft answers
`returned` with `purged` and has nowhere to store the write. A removed document
or a block the writer deleted, merged or moved is returned without keeping the write (`block_gone`, from the write core). An insert whose anchor block the
writer deleted lands where the anchor was: it is new words, and the anchor's tombstone still
places them.

Concurrent chat edits and writer deletions are Loro peers: a write merges with them. Who changed
what since a read comes from the changes' commit messages (`readCommitMessage`'s `by`), never text similarity.

## Transaction and lock contracts

The Work mutation boundary (`projects/adapters/work-projection-mutation.ts`)
reads the Works and lineages a write names, including those that own its drafts,
under the project key. `prepareWrite` and `mutate` check the key against the
owners and mark them for pending-count reconciliation in the same transaction.
One draft can have forks and tree records on its Space list, editable attached Space
lists and the viewer's Personal Space (`~/spaces/me/`). Account files and Scratch
stay Live. Crossing from Scratch into a draft creates a copy; applying it never
moves or removes the Scratch original.
The stored Work and draft counts contain only the owning Space's list. Review and the Work's
draft-list route count current attachments the viewer can read. Detaching hides pending
changes without disposing of them.
Changes on those lists send a draft hint after commit without rewriting the owning Work.

The draft is created with its Work or root chat. The model write checks its owner's
lifecycle under the project key before executing. If it changed while the tool
was preparing its write, the tool prepares again in the new view. Document write
seams still confirm permission under the write keys. New room joins are read-only
for a closed owner; an already-arrived typing batch still merges in memory.

A command's room copy is read in its transaction (`DocumentRooms.read` inside it copies the stored
rows, merged with what the loaded room holds), so what it plans on is what it holds the lock for.

The [write keys](../../../shared/.context/write-keys.md) come first. The
runner takes every project and account key together, before a command's claim,
or chat locks. Room saves and
tree-list writes share their owner's key. An Apply or Undo reads its room copies
under those same keys; a typing batch still merges in memory without waiting.

A card Undo locks its own chat and the receipt Works' chats parents first, using
the [runtime's chat lock order](../../runtime/.context/spawn.md#lineage-cancellation).
Model edits register the ahead refs
they mint on the command's connection.

A fork save takes the document's Space key. A draft purge finds every Space list holding
its fork or projected tree rows and takes those keys before disposing of the rows. A save after
purge finds no draft or content to write.

**What reruns.** A command or an opted-in root reruns each time an effect discovers
another [write key](../../../shared/.context/write-keys.md). `runInCommandTransaction`
also reruns a command's transaction, up to three attempts, on a
deadlock (`40P01`) or serialization failure (`40001`; none reaches a command today: commands run
at read committed, and a read snapshot opened inside one joins it). Nothing else reruns on a
deadlock: room saves, the run loop, background sweeps, imports, and context-port writes outside a
command (REST writes and creates, upload finish) fail, and the context port answers them
`io_error` (502, retryable). A rerun attempt starts clean only because:

- its after-commit callbacks, locals and `beforeCommit` participants die with the rolled-back
  attempt, and its after-rollback callbacks run before the next one;
- what an effect keeps outside the transaction is reset per attempt: the reply's own updates
  (`effectSettler`), the closures a body fills (`refusedEvidence` in model edits, the tree tool's
  history `handle`), and object-store copies made inside the attempt, which a rollback releases
  (`copyBinaryDocument`);
- Copy puts its objects once, before the command, and keeps them only if the committed attempt
  wrote them (an after-commit flag), releasing them otherwise;
- a catch that turns errors into an answer (`callAdapter`, a bound write, a collab markdown write,
  a Work receipt reversal) rethrows when `restartsTransaction` says someone above reruns it.

In dev and test, a second connection taken while a command
transaction is open throws (`assertOutsideCommandTransaction`): a wait on it is invisible to
Postgres and can hang both sides for good. A step that must run before any transaction opens
(the press saving its loaded forks, a Copy's read) calls `assertOutsideTransaction`, which
throws on the same switch inside any transaction. The tree list store takes no mutex (its in-memory
copy is marked `pending` by the root transaction that changed it, and any other transaction
reloads; a rollback at any depth drops the copies the transaction held), so it joins the command's
transaction. A card Undo's Work receipts run in the same command as its documents
([reversal](reversal.md)): the command reads its receipts once under the
project key before it locks the chats it may cancel.
No process-level lease or mutex exists. A failed push is reported and not retried: the next Live
commit or the next connection to the room catches it up.

## History and derivation

A room's history is its docs' Loro oplogs. History is compacted by age on unload (design §4,
"History cutoff"): a room past about 5 MB can cut docs to their frontiers as of 7 days ago
(`history_mark`). A paragraph whose text a fork still owns keeps the existing cutoff across Live
and every fork, even if Live already has every saved op: a late edit can depend on that history.
A client update that depends on history below a cut is refused
(`HistoryCutoffError`, `RoomError` `history-cutoff`). A write whose recorded frontier is below the
cut plans on the transcript instead ([agent-edit](../../../../../../packages/agent-edit/.context/CONTEXT.md#the-edit-core)).

`domain/document-derivations.ts` is the sole pipeline from a document's text to stored text:
block rows, the order and counts on the room row, `documents.size_bytes` and
`updated_at`, and the link index. Capture reads `documents.content_seq` and the location version
before reading the Live Loro room. Only certification takes the owner's write key: it rechecks both
stamps before publishing the result.
Every committed save of a Live room bumps `content_seq` in its transaction and, after commit,
schedules a derive (`onLiveSaved`); a compaction rewrites rows without bumping it. Typing a tab
sent but the room has not saved yet can be in a cut, and that save makes the cut stale. Recovery
sweeps stale rooms and retries failures without advancing certification.

Only a document with text is derived. A stored file (an uploaded, imported or copied binary)
has no Live text; the store's `stale` leaves it out with `storage_url IS NULL`, so it never gets
a room row. Both `storage_url` and the file's tree `file_type` come from its blob, and the
projection never gives a stored file a tracked type ([context](../../context/.context/CONTEXT.md#document-content-and-filetype-rules)),
so the filter and "tracked `file_type`" select the same documents; the filter stays on
`documents` because a draft-only document has no `tree_nodes` row. Dropping the filter, or
letting a stored file be derived as "no text", breaks silently: "no room" selects the file,
it derives to zero blocks, and certify writes a room row and sets the file's `size_bytes` to 0,
which chips, the viewer and chat attachments then read.

Storage is `document_block_rooms` (one row per document: `block_order`, word count,
`document_hash`, and the `cut_*` and `extractor_version` watermark) and
`document_blocks` (one row per top-level block, keyed by its block id: `text`,
`content_hash`). A block row never holds its position, so inserting a
paragraph rewrites one array and no block row. Certify (`certifyDocumentDerivation`) is
under the same write key and compares the cut against
`content_seq` and the location version, read the `(block_id, content_hash)` pairs, upsert the blocks
whose hash changed (all of them when the room's `extractor_version` is older than the cut's,
since a hash does not cover how the text was extracted) and delete the removed ones, replace `document_links`, and write the
room row (`block_order` only when the order moved). Text is produced and hashed before
the transaction, so certify never reads text back and a later normalizer can run there
too. A move is certified like an edit: it bumps the node's `location_version`, which
fails the compare-and-set, and the re-derive writes the room's rows again with no
`documents.updated_at` bump (`document_hash` is unchanged).

Reads of the block rows go through one port, `BlockText` (`domain/ports/block-text.ts`,
`adapters/drizzle-block-text.ts`): `grepTexts` and `wordCounts`. The adapter owns freshness. A
reader trusts a room only when its `cut_content_seq` and `cut_location_version` match the
document's and its
`extractor_version` equals the code's (`staleForReaders`); anything else is unknown to the
reader, which reads the document itself (grep) or shows nothing (`ls -v` word counts). The
blocks hold Live's text, so `grepTexts` leaves a document out for a reader whose draft has a fork
of it (`document_forks`): that reader reads the fork. The
sweep (`staleForSweep`, on the writer port's `stale`) differs on one point: it skips a room a
newer extractor certified, because builds overlap in a deploy, the older build's certify
refuses that room, and retrying it burns three attempts per room per sweep. A later read-side
prefilter should extend `grepTexts` (required literals in, a skip set out) rather than add a
second reader.

One function, `grepBlocksOf` (`domain/grep-blocks.ts`), projects a doc into blocks with their
destination-free markdown and grep text. The derivation hashes and stores it; `readHashlines`
adds bodies and links. That shared path is why the stored and room-copy texts agree.

`document_hash` is the ordered block `content_hash` list plus the link facts Live reads;
`updated_at` moves only when it changes, so an extractor bump or a move is not an edit.
`content_hash` is the hash of the block's destination-free markdown, not of its text, so
a formatting-only edit still counts as an edit. A block's `text` is the destination-free
markdown decoded to the text view; a code file's block is its code node's text with no
fence (`grepBlockText` in agent-edit). Sizes are therefore destination-free byte counts.
Code derivations, the Markdown engine and the model's room reads all use the binding's
single-block rule (`readCodeShape`), so extra stored blocks never appear in grep, a package
Save or an editor reload.

Stored text is never substituted for the Live room when serving document content, with one
exception: `grep` matches a document's stored text (the blocks' `text` joined with `\n`
in `block_order`, in one statement with the freshness check, and equal byte for byte to
the room-copy path's text) when the room is current and the reader's own draft has no fork of
the document. Bump `DOCUMENT_EXTRACTOR_VERSION` when what a block row holds changes.
Nothing else reads stored markdown: `ls -v` word counts come from `BlockText.wordCounts`
(current rooms only); everything else reads the room through the engine
(`domain/markdown-document.ts`), where a document with no stored rows reads as empty.

## Links and tree changes

Stored links and image sources carry stable `doc:` or `ahead:` identities;
Markdown does not. The scoped codec assigns or preserves those identities on
write and spells them from the current document tree on read. Moves and renames
therefore write no document bytes. Link extraction and revision hashing use
the same occurrence rules, and failed ahead-ref registration is repaired by
the derivation sweep.

Planned import binding uses stable `doc:<id>` targets before those documents are
visible. It carries its ahead refs to reveal, which registers them when the
imported tree becomes visible. Whole-document writes bind and register inside
the writing transaction, using the current `LinkView` and folder addresses.
Room saves register refs from the blocks they also save, in the holder's tree view;
the derivation sweep recovers missing registry rows on already stored documents.
A link typed to a draft-only file by path uses an ahead ref so that Discard can
leave it waiting rather than tied to the discarded identity. The ref carries the
known target ID through the room save; the registry then owns the binding.

A copy reads one document's frozen cut (`readEffectiveBlocks`): a Draft view reads the draft's
fork room (Live where the draft wrote nothing), with links spelled in the Draft tree. The cut holds
its projected blocks, the
revision that version reports, the holder its links spell from, its room version, and
where each `ahead:` ref in the cut settles now. `bindCopiedBlocks` turns those blocks into a
fresh `BoundWrite` for a new holder through `domain/copied-blocks.ts`: identities inside the
copied set (a settled ahead ref included) name the copy, a ref-less internal spelling is read
from the source holder and either remapped or written absolute, an unsettled ahead ref whose
address now holds a copied folder names that folder (an ahead ref settles only on documents),
and everything else keeps its target. It resolves no catalog and mints no ahead ref, so it is
safe inside the copy's transaction — the one whole-document door that binds there rather than
before it. The
model's `copy` tool runs the same `remapCopiedBlocks` over its own read's blocks, with the
settlements from the same cut.

A result's concurrent attribution reads only the changes after its stored observation frontier
through the rendered cut. There is no preflight or second recheck.

`document_links` is a hint from a certified cut of Live, never link authority. Its only reader
is ahead-ref registration; a link a draft wrote has no row until a press applies it. A reader that shows these rows to a person (backlinks) must filter them to a view first. Changing
the extractor bumps its version, and no second post-write writer exists.

## Inverses

An inverse is an ordinary immutable edit. It does not rewrite target rows, mark them
reversed, or use a reserved undo client. Card actions and model undo share immutable edit
origins, but keep their own authorization and stack policy.

Every model call obtains a private room copy through `readRoom`; no resident helper
or content cache survives between calls. Planning uses the model's
recorded frontier, while rendering uses the fresh room copy.

## Focused references

- [Document authority, schema, and connection admission](document-authority-and-schema.md)
- [Reversal](reversal.md)
- [Model edits as commands](model-edits.md)
- [The press: Apply and Discard](press.md)
- [WebSocket concurrency boundary](websocket-concurrency.md)
- [Deferred work](FUTURE.md) and [TODO](TODO.md)

## Producer shutdown

Ahead-reference registration's `shutdown` stops scheduling and joins its running work. Callers await collaboration disposal before destroying
warm documents or resetting fixture rows. The PostgreSQL collab harness
owns that ordering in `dispose`. `flush` remains assertion-time convergence, not shutdown.
