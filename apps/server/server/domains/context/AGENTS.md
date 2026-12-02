# domains/context — context filesystem

Agent-readable and writable content behind mount addresses: routing, tree
views, arrivals and the storage seam. File access stays with
[file policy](../file-policy/.context/CONTEXT.md). Address and mount contracts: [context contracts](.context/CONTEXT.md).

- `scratchOwnerFor(thread, work)` is the one owner rule for bare Scratch, in
  resolution and in file policy. `skills://` is model-only, not a context mount.
- Routes and tools ask file policy before calling this domain. Storage
  transactions declare the destination's write keys; `confirmScopedEdits` rechecks edit grants.
- Capabilities are declared in `ports/context-adapter.ts`. Uploads authority stays
  separate from `UploadIntake`; uploads are flat while Scratch accepts nested
  intake paths.
- Text creation and writes resolve filetype and use the collab document engine;
  never seed a document with an assumed Markdown schema.
- A move writes no document content. Stable links re-spell on read. The tree-list
  store binds waiting links against the paths replay produces in each view.
- A Copy (`copy/`) reads, plans names and binds refs before taking any lock, then
  writes into the destination's list. A standalone Copy has its own command; a
  model move across lists writes the prepared Copy inside the move's command.
  Copy follows source and destination folder IDs, even in Trash. It leaves out a
  gone source and keeps a Copy into a closed Work (`returned` with `kept`).
  Source rooms are read once; the browser waits for its edits before it sends Copy.
  Extraction prepares under the source write key so its copy and Trash entry cover the same subtree.
- ContextFS reads the replay through a tree view; the browser reads each list directly. Every write of the
  tree (ContextFS, copy, source upload, the model's tree tools) is records made in
  `treeListStore.submit`; the browser has no tree routes. Chat attachment intake inserts its
  document directly and writes no tree node.
- Lineage hiding is reversible authority loss, not document deletion. Folder
  deletes validate the supplied folder identity before recursive mutation.

- The project tree's list (`@meridian/project-tree`) is stored by the `tree` domain's `adapters/drizzle-tree-list-store.ts`
  (port `ports/tree-list-store.ts`): one function admits a client's update or the server's
  records and writes `tree_nodes` / `draft_tree_nodes` in the same transaction. Nothing else
  writes those rows. Read [the tree list store](../tree/.context/tree-list-store.md) before touching it.

See also [tree](../tree/AGENTS.md), [upload intake](uploads/.context/CONTEXT.md),
[collab](../collab/AGENTS.md) and [FUTURE](.context/FUTURE.md).
