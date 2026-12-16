# Collab contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

[Document authority and schema](document-authority-and-schema.md) covers the Markdown door.
[Model edits](model-edits.md), [press](press.md) and [reversal](reversal.md) cover commands.
[WebSocket concurrency](websocket-concurrency.md) covers typing and durability.

## Draft ownership and views

A model's destination comes from the file grant, not from the chat mode alone. Draft text
lives in a fork, over empty Live for a draft-only document. Scratch and uploads are Live.
A draft belongs to a Work or is No Work. No Work reach and liveness come from
all chats naming it ([audience](../../threads/.context/CONTEXT.md#creation-and-derivation)).
Purge keeps a No Work draft if a surviving chat still names it. Pending counts
are keyed by draft, not by its naming chats. Moving a chat leaves named Work drafts behind
and uses the destination draft. When the mover is the sole chat naming a No Work draft,
moving into a named Work carries that draft into the destination Work (even with no pending
edits) so its edits stay reachable instead of being stranded; the chat stays on the carried
draft unless another draft is requested.

Drafts can span editable attached Spaces and Personal Space. Stored pending counts cover
only the owning Space. Review and draft listing add readable attachments; detaching hides
pending changes without disposing of them. Space draft listing (`GET /api/projects/:id/drafts`)
excludes No Work drafts because placement only targets named-Work drafts. A write to an
attachment notifies the owner after commit without rewriting the Work.

A chat always names a live draft. Deleting a named-Work draft repoints its chats to the Work's
fallback draft and records the draft's `deleted_at`, the fallback and the moved chat ids in
the delete command's outcome. Undo passes that delete command id as `undoes` on restore: in
one transaction it restores the draft only while `deleted_at` still matches and moves back
only recorded chats still naming that fallback, so a stale Undo (already restored, deleted
again, purged, or undone from another tab) settles as done with `draft: null` and changes
nothing. A plain restore without `undoes` brings the draft back and moves no chat. Both
delete and restore publish the moved chat rows and a draft hint so other tabs refresh even
when deleting or restoring an empty draft changes no count.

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

A rendered cut and its link scope must share one `cutRevision`: the room version
covers text and structure, and the holder and link facts cover tree-only
changes. Unverified recovery returns no revision.

Capture content and location stamps **before** reading Live; certify under the owner's key
only if both still match. Every committed Live save bumps `content_seq`, even if the room
was read while that save was pending. Compaction does not.
A formatting-only change still affects the hash; a new extractor or a move alone does
not advance the document's edit time. Bump `DOCUMENT_EXTRACTOR_VERSION` when certified
outputs change, including when a new output needs existing rooms to be swept. A sweep
must skip newer extractors during deploy overlap, because
certification cannot replace them.

Binaries have no text room and must not be derived: certifying an empty room would
zero their size. The storage check is on the document, not Live placement, because
a draft-only document has no Live row.

Only `BlockText` authorizes use of derived data, under one freshness rule:
**content-fresh** (a cut exists, `cut_content_seq` matches `content_seq`, and
`extractor_version` is current), plus no `document_forks` row in the selected Draft.
Nothing `BlockText` serves (`grepTexts`, `wordCounts`, `properties`, `listProperties`, `chapterLinkSummaries`) depends on where
the document sits, so folder moves do not invalidate it. `staleForSweep` still checks
`cut_location_version`, so the sweep refreshes the link addresses stored in
`document_links`. Derived rows are a certified Live copy, never authority: callers still
enforce view visibility and `FileAccess`.

A stored `doc:` or `ahead:` ref keeps its `document_links` row even when its href no longer
resolves from the document's current place; only the row's address goes null. That keeps a
comment on its chapter after a move, and while it is trashed in Live but kept in a Draft.
Ahead registration still needs an address and a source outside Trash.

Derivation and the grep that reads a room directly (when `BlockText` leaves a document out)
share the block projection, so their matches agree. Front matter stays searchable as raw YAML
but does not count as prose. Code text uses the same single-block binding as the editor and
model.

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
