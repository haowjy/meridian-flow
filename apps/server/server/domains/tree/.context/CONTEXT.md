# domains/tree

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Trash retention](../drizzle-document-trash.ts)
- [tree facts](../tree-relations.ts)
- [list authority](../adapters/drizzle-tree-list-store.ts)
- [content disposal](../release-document-content.ts)

The [list store](tree-list-store.md) owns the tree's durable record and its SQL views. Readers compose
[`tree-relations.ts`](../tree-relations.ts) with a `TreeView`: a draft's rows replace their Live counterparts, including
when the draft removes a node. Placement comes from the view; content facts and ownership come
from the document.

## Trash and unviewed content

Trash still places a node. Its document keeps its room; Restore brings back the text with it.
A document in no view has neither a Live nor a draft row. Work purge can leave a draft-created
document in no view without sending it to Trash. The [content lifecycle](../../context/.context/state-machines.md)
shows when either kind can be released.

A chapter's Live delete takes its owned comments, even outside the deleted subtree.
The list records that membership under the original delete ID so Restore and purge keep
the batch when the Live comment index drops its rows. Ownership survives in
`documents.metadata.writingComment.ownerDocumentId`; a shared `.context/` note is never
part of the ownership cascade.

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
  delete storage objects after commit.

## Import

An import can stage room rows before the document identity exists. Its reveal admits the
creates in one submission; see [import reveal](../../context/.context/CONTEXT.md#import-reveal).
