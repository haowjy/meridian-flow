# domains/tree

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [Trash retention](drizzle-document-trash.ts)
- [tree facts](tree-relations.ts)
- [list authority](adapters/drizzle-tree-list-store.ts)
- [content disposal](release-document-content.ts)

The server side of the project tree: list storage, readers and retention.
Read the [local contract](.context/CONTEXT.md) and [list store assumptions](.context/tree-list-store.md).

- Only the list store's replay writes placement rows. Send changes as records through
  `TreeListStore.submit` under the project or account write keys. Readers compose
  `visibleDocuments(view)` and `visibleFolders(view)`.
- `name` is the filename exactly as written, extension included: a chapter is `report.md`, and a
  plain file may be `report`. Use `segment` for address walks and `splitExtension` when you need
  name parts. Only typed addresses fall back to `name.md` (`addressLeaves`); programs match exactly. Keep per-level path probes;
  [a recursive join can scan the whole view](.context/tree-list-store.md#reading-a-works-tree-in-sql).
- Your files is a Personal Space, not the account list. The account list owns `~/.mars/`
  and `~/.meridian/`. Get content ownership from `source-owner.ts`, not placement.
- Domains above tree use its public exports. Model-facing tree commands, import and export
  belong in `context`, not here.
