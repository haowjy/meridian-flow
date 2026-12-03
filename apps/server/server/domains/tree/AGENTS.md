# domains/tree

The project tree's server side: its list store, readers and retention. Contract:
[local contract](.context/CONTEXT.md). The writer of the tree's rows:
[the list store](.context/tree-list-store.md). A domain below `file-policy`, `collab` and
`context`: it imports none of them by value, and they reach it only through `index.ts`.
What the model's tree commands, import and export read stays in `context/tree/`.

- Nothing here writes `tree_nodes`, `draft_tree_nodes` or a document's name or place: the
  store's replay does, in the transaction that admits the records. A change to the tree is a
  record made with `TreeListStore.submit`.
- Readers take a `TreeView` and compose `visibleDocuments(view)` and `visibleFolders(view)`
  (`tree-relations.ts`). Nothing filters a hidden or tombstoned row, because there is none.
- The runner takes the project or account write key before a tree mutation. The same key
  covers the list, its projected rows and the content it places.
- A node's `name` is its filename as shown, extension included. Never build a filename with
  `renderFilename(name, extension)`; the stem and extension of a name come from
  `parseDocumentFilename` where a caller needs them (export).
- Your files belongs to a Personal Space like any other project list. Only `~/.mars/` and
  `~/.meridian/` belong to the account list. A document has exactly one owner
  (`documents.project_id` or `user_id`; `ownerOfDocument`). List owners and direct request
  ownership (`ownedByRequest`) come from `source-owner.ts`. A document's list, folder, name and
  type come from the view that places it (`loadDocumentPlacement`).
- Path walks go one level at a time with `LATERAL ... OFFSET 0` probes (`nodesAt` in
  `tree-view.ts`); a folder chain is `loadFolderChains(db, ids, view)`.
- A document in no view (in Trash, or its drafted create was discarded) is readable by the server
  only. Retention releases its content after the window (`drizzle-document-trash.ts`).
