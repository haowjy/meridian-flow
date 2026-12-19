# domains/tree

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

The [list store](tree-list-store.md) owns the tree's durable record and its SQL views. Readers compose
[`tree-relations.ts`](../tree-relations.ts) with a `TreeView`: a draft's rows replace their Live counterparts, including
when the draft removes a node. Placement and a stored file's bytes (`storage_url`, MIME type,
size, preview) come from the view, because a Work's draft can replace them; text content and
ownership come from the document. Only a document no tree holds (a chat upload) keeps its bytes
on its `documents` row. Tree files stored before the bytes moved to the view rows still carry a
stale copy there; never read it for a tree file (a later migration clears it).

## Trash and unviewed content

Trash still places a node. Its document keeps its room; Restore brings back the text with it.
A document in no view has neither a Live nor a draft row. Work purge can leave a draft-created
document in no view without sending it to Trash. The [content lifecycle](../../context/.context/state-machines.md)
shows when either kind can be released.

Space and account `.mars/packages/` placements use the same delete, Undo, and
retention records as ordinary files. Writer-facing Trash reads, Restore and
Delete forever exclude those paths. A deleted package file has no Trash
preview; a fresh import does not touch the removed identity.

A chapter's Live delete takes its comments, even outside the deleted subtree.
Derive the chapter before writing the new placements; after that, the tree list's
delete entry is the authority for the Trash batch. Restore and purge use that recorded
membership, not current links. Shared notes never join the batch through a link.

## Retention ([`drizzle-document-trash.ts`](../drizzle-document-trash.ts))

- Purge checks pending records and reviewable text under the owner's write key **before**
  removing the rows those checks read. Purge a subtree in one submission: the deferred same-list
  foreign key will fail at commit if a child's row still names a removed parent. A separately
  deleted child can hold its folder until the child's own entry goes.
- **Delete all** uses the deletes named at confirmation, so it does not purge a node restored
  or re-trashed since. Trash covers the current Space, Personal Space and account list without
  counting Personal twice. Purging a mount removes the attachment, not the target's documents.
- A document in no view has no record to append; recheck under the keys of lists that could
  place it again. Work disposal releases its own sources; it does not offer Restore from Trash.
- Only `releaseDocumentContent` ends content. Keep the document identity so links can follow an
  extraction's successor. The purge and snapshot writers share the owner's key and the writers
  check `content_purged_at`: a queued save cannot resurrect released text. End loaded rooms and
  delete storage objects after commit. A file's objects are every one its `create` and `replace`
  records name (`storedKeysOf`), discarded and dropped ones included: replaced bytes stay
  restorable by Undo until the node is purged.

## Import

An import can stage room rows before the document identity exists. Its reveal admits the
creates in one submission; see [import reveal](../../context/.context/CONTEXT.md#import-reveal).
