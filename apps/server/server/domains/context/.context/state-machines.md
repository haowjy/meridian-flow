# A document's content, from shown to released

What a document's text and bytes are held for, as the tree's rows and the drafts say it. Retention
(`tree` domain, `drizzle-document-trash.ts`) and a Work's purge are the only paths that release content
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

- **The text room takes text until `released`.** A document `in_trash` keeps its Live room and
  takes writes (the room's access check reads through Trash like a restore), so text typed
  offline into a document someone else deleted is saved into it and a Restore brings it back.
  The room ends (`RoomError` `document-deleted`) at the purge, once the content is released
  (`drizzle-document-purge-disposal.ts`), and a Join after that is refused `document-deleted`. A
  Join for a document the server does not know yet is refused non-terminally (`document-unknown`):
  the browser retries, with backoff, until its create is admitted. A fork whose draft is gone for
  good (purged) gets the same answer, since nothing tells it from a draft not created yet. A
  document that lives where the account can reach neither it nor the draft asked for is refused
  `permission-denied` (terminal for this room instance): do not retry it
  as if a create were still on its way.
- **Held** is not a state: it blocks release from either `in_trash` or `in_no_view`. A document is held while any
  kept view shows it (a `draft_tree_nodes` row), an unsettled record for a kept Work names it
  in the list, or a draft not yet purged has a pending fork of it
  (`tree/retention-holds.ts`, `document_forks.pending`). A kept Work is one that can still come back: open, archived, or
  deleted and restorable; only a purged draft (Delete draft past its window, or a Work purged
  for good) stops being kept. Ask before the purge: a purge removes the rows the question reads.
- **`in_no_view_since`** is written by the rows' sync (`tree/adapters/tree-list-rows.ts`): null while
  any view has a row for the document, the time it left the last view otherwise.
- **Draft purge settles the draft's pending records before deleting it.** The list
  replays those settlements in the same transaction.
