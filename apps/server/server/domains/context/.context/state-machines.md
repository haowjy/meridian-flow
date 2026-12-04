# A document's content, from shown to released

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Trash retention](../../tree/drizzle-document-trash.ts)
- [release](../../tree/release-document-content.ts)
- [room disposal](../../collab/adapters/drizzle-document-purge-disposal.ts)

What a document's text and bytes are held for, as the tree's rows and the drafts say it. Retention
(`tree` domain, [`drizzle-document-trash.ts`](../../tree/drizzle-document-trash.ts)) and a Work's purge are the only paths that release content
(`releaseDocumentContent`): they move a document to `released`, which nothing undoes.

```mermaid
stateDiagram-v2
  [*] --> shown: a create in live, or a Work's drafted create
  shown --> in_trash: a delete in force (live)
  in_trash --> shown: Restore, or Undo of the delete
  shown --> in_trash: Discard of a drafted create that goes to Live Trash
  in_trash --> shown: Undo of Discard makes the create pending again
  shown --> in_no_view: last view is lost (for example, Work purge)
  in_trash --> released: the entry's 30 days pass and nothing holds it, or Trash is emptied
  in_no_view --> released: 30 days since `in_no_view_since` and nothing holds it
```

- **The text room takes writes until release.** Offline typing into a trashed document
  still merges and comes back with Restore. A purge ends the room; joining after purge
  is terminal. A missing create, or a fork for an unknown draft, is retryable. A denied
  placement is not.
- **Held** blocks release; it is not another state. A kept draft's projection, unsettled
  tree record or pending fork can hold content. Open, archived and still-restorable drafts
  count. Check holds before removing the rows they read.
- Projection and `in_no_view_since` commit together. Draft purge settles the draft's
  pending tree records before deleting it.
