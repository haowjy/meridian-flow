# Collab contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [domain wiring](../composition.ts)
- [room writes](../adapters/drizzle-agent-room.ts)
- [draft ownership](../adapters/drizzle-work-drafts.ts)
- [edit history](../adapters/drizzle-document-edits.ts)
- [room durability](../rooms/postgres-document-rooms.ts)

Collab supplies rooms and persistence for the `@meridian/agent-edit` mutation core.
[Document authority and schema](document-authority-and-schema.md) covers the Markdown door.
[Model edits](model-edits.md), [press](press.md) and [reversal](reversal.md) cover commands.
[WebSocket concurrency](websocket-concurrency.md) covers typing and durability.

## Draft ownership and views

A model's destination comes from the file grant, not from the chat mode alone. Draft text
lives in a fork, over empty Live for a draft-only document. Scratch and uploads are Live.
A Work or a No Work lineage owns the draft. Use the same effective-draft read before and
after selecting, deleting or carrying a root draft; if it changes, enqueue
[a Work context refresh](../../runtime/.context/delivery.md) in the same transaction for
each affected chat. Moving a root chat carries an unshared draft, otherwise it selects
the destination's default.

Drafts can span editable attached Spaces and Personal Space. Stored pending counts cover
only the owning Space. Review and draft listing add readable attachments; detaching hides
pending changes without disposing of them. A write to an attachment notifies the owner after
commit without rewriting the Work.

## Transaction and lock contracts

Take the [write keys](../../../shared/.context/write-keys.md) together before the claim or
chat locks. Room saves, compaction, text commands and tree writes use the owner's key.
Typing imports without that key; a command's private copy merges stored and loaded state
while it plans. A fork save takes its document's key; draft purge must take the keys of
the lists holding its forks or tree projections. Late saves cannot revive purged content.

One command uses one connection, including read snapshots and ahead-ref registration.
Do not take a process lock or a second connection that can wait on the command: Postgres
cannot detect that deadlock. Flush a room before opening the command or after commit; its
save must run in its own transaction. Copy reads and stages outside its standalone command.
A card Undo reads Work receipts under the project key before locking chats in
[parent-first order](../../runtime/.context/spawn.md#lineage-cancellation).

A retry starts with fresh transaction participants, callbacks and locals. Reset anything
held outside the transaction (reply updates, evidence and tree receipt handles), and let
errors marked `restartsTransaction` reach the runner. Copy reuses staged objects and only
keeps those named by the committed attempt.

## History, revision and derivation

History compaction preserves the shared cutoff across Live and forks for any block whose
text a fork still owns: a late edit can depend on it. A tab update below the cutoff ends
the room; a model write with an unusable frontier plans from what it was shown, not an
unrelated later read.

Use one `cutRevision` on the rendered cut and its link scope. The room version covers
text and structure; the holder and link facts cover tree-only changes. Unverified recovery
returns no revision.

Capture content and location stamps **before** reading Live; certify under the owner's key
only if both still match. Every committed Live save bumps `content_seq`, even if the room
was read while that save was pending. Compaction does not. Stored block positions live
in the room's order array, so shifting a paragraph need not rewrite following blocks.
A formatting-only change still affects the hash; a new extractor or a move alone does
not advance the document's edit time. Bump `DOCUMENT_EXTRACTOR_VERSION` when certified
outputs change, including when a new output needs existing rooms to be swept. A sweep
must skip newer extractors during deploy overlap, because
certification cannot replace them.

Binaries have no text room and must not be derived: certifying an empty room would
zero their size. The storage check is on the document, not Live placement, because
a draft-only document has no Live row. Only `BlockText` authorizes use of derived text:
grep requires a fresh cut and no fork in the selected draft, otherwise it reads the room;
word counts omit stale rooms. Derivation and room-copy grep share the block projection so
their matches agree. Front matter stays searchable as raw YAML but does not count as
prose. Code text uses the same single-block binding as the editor and model.

## Comment index

`document_comments` shares the Live cut's watermark. The Markdown file is authority
for thread content, not ownership. Prefer `documents.metadata.writingComment.ownerDocumentId`
on recertification: it survives drafts and Trash. Keep an existing index binding
if there is no durable binding. YAML `about` is only an import hint for an unowned comment. Match it
against a unique live filename beside the nearest `.comments` ancestor in the same list;
duplicate names must not silently pick an owner. Remove the index row once a
certified cut no longer has a Live comment path.

## Links

Scope and occurrence rules are shared by serialization, link extraction and revision
hashing. Moves do not edit stored links. Bind writes in the selected tree and register
their ahead refs on the write connection; the derivation sweep can repair a missing
registration. A path to a draft-only file uses an ahead ref so Discard can leave it waiting.
`document_links` reflects a certified Live cut, not authority; do not surface backlinks
from it without a view check. A backlinks view must classify the resolved
source path: include notes under `.context/` and exclude comments under
`.comments/` without dropping their stored links. See [ContextFS binding](../../context/.context/CONTEXT.md#links-arrivals-and-addresses).

## Shutdown

Await ahead-ref and collaboration shutdown before freeing warm documents or resetting
fixture rows. `flush` is for assertion-time convergence, not producer shutdown.
