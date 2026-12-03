# domains/tree

The project tree on the server: the list store that writes its rows, the readers that compose
them, and the retention job. Its readers and ports sit below `file-policy`, `collab` and
`context`, which import it through `index.ts`; it imports none of them (a type-only import of
`file-policy` is allowed). The store: [tree-list-store.md](tree-list-store.md).

## Where the tree lives

Each Space has one Loro list. Account home folders (`~/.mars/`, `~/.meridian/`)
and each Scratch owner have separate Live-only lists; Your files is a Space,
not the account list. Each list is stored as a `document_snapshots` row
(`tree:<list id>`). Its rows are derived from the
list in the admitting transaction and written by nothing else:

- `tree_nodes`: one row per node of the live replay (folder, document or mount), with its name,
  place, rank, location version and, for a node in Trash, the `delete` record that took it
  (`trash_record`) and when the server admitted it (`trashed_at`). A purged node has no row.
- `draft_tree_nodes`: what a draft shows differently from live on its list (a node that differs, a
  live node the Work lacks, a node only the Work has).
- `documents`: a document's content facts (storage, size, metadata, `content_purged_at`) and
  its owner project. Its name, place and type are `tree_nodes`'.

`tree-relations.ts` turns them into the two relations every reader composes. A Work's view is
`tree_nodes` rows it has no row for, then its own rows; walk a path in it one level at a time
(the measurements are in the store page).

## Addresses

To resolve a path, find its
source and source-relative path with `sourcePathOf`, then walk the tree in the requested view.
To print a placed node, pass its source, owner handle and replayed path to `sourceAddress`.
A draft can change the placement without changing where the document's content lives.

## Trash and unviewed content

A document in Trash still has a `tree_nodes` row with `trash_record`. The Trash
view can open its text read-only, and Restore makes it visible again. A press
that discards a drafted create can put it here; the press's Undo instead puts
that create back in the draft.

An unviewed document has neither a `tree_nodes` nor a `draft_tree_nodes` row.
For example, a Work purge can remove the only view of a drafted create
without sending it to Trash. `documents.in_no_view_since` records when the last
row disappeared; replay clears the stamp if a row comes back.

## Retention (`drizzle-document-trash.ts`)

One window (`deletionPurgeCutoff`) for both kinds.

- **Trash**: for each entry whose nodes have all been in Trash that long, one submission
  appends a `purge` record naming the delete and the nodes it covers, the ones whose content it
  releases (`writer.purge(SYSTEM_ACTOR, { id, node }, nodes)`). The
  whole subtree goes in that submission: a folder purged while a child's row stands fails the
  deferred foreign key. It waits (nothing appended) while a node outside the entry stands inside
  it, a Work has a pending record on one of its nodes, or a Work has a reviewable change on one of
  its documents (`pending-documents.ts`, checked under the project or account write key).
  **Delete all** uses the same purge without waiting for the window. The request names the nodes
  and their delete records at confirmation. A restored or re-trashed node no longer matches.
  Trash covers the open Space, the viewer's Personal Space and the viewer's account list.
  Opening the Personal Space does not show its entries twice. Purging a mount removes the
  attachment, not any documents in its target Space. A folder blocked by a
  separately deleted child can go once that entry does. An unexpected failure on one entry is
  reported without stopping the other entries.
- **A document in no view** past the window: no record exists to append. The job takes the
  lists that could reshow it, rechecks, and releases it.
- **A Work's purge** ends the nodes of the Work's sources the same way, in one submission with the
  Work's transaction: it deletes what stands, then appends a `purge` record per Trash entry the
  sources hold (`projects/adapters/drizzle-work-purge.ts`), then releases the documents.
- **Release** (`release-document-content.ts`, the one way a document ends): the room snapshots, forks, derived rows and edit receipts go; the
  `documents` row stays, marked `content_purged_at`, so a bound link can still follow an extraction’s successor. The
  documents' loaded rooms end and storage objects are deleted after the commit. A purged document
  holds no content: every snapshot write (`writeRows` in the collab rooms) runs under the
  owner's write key and writes nothing once `content_purged_at` is set, so a save, socket batch or
  AI commit that was waiting on the purge cannot bring the rows back.

## Import

An import writes each document's first state as `document_snapshots` rows under the id its create
will have (rows with no `documents` row yet) and keeps what else a batch worked out on its entry
(`import_entries.ahead`). Its last step makes every node a `create` record in one submission
(`context/adapters/drizzle-import-reveal.ts`). See `domains/import`.
