# domains/context — context filesystem

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [context operations](adapters/context-fs/context-fs.ts)
- [copy traversal](adapters/context-fs/copy-tree.ts)
- [tree writes](adapters/context-fs/tree-writes.ts)
- [link scope](adapters/document-link-scope.ts)
- [import visibility](adapters/drizzle-import-reveal.ts)

Read the [address, view and write contracts](.context/CONTEXT.md) before changing a mount.

- Access belongs to [file policy](../file-policy/.context/CONTEXT.md). Name write keys at the
  runner and let the write seam recheck grants. Bare Scratch uses `scratchOwnerFor` in both
  policy and resolution; `skills://` is not a ContextFS mount.
- Use the [tree list store](../tree/.context/tree-list-store.md) for every placement write.
  Moving within a list writes no document bytes; across lists the action is Copy.
- Use [collab](../collab/AGENTS.md) for schema-aware text. Upload authority is separate from
  [intake](uploads/.context/CONTEXT.md); chat uploads are flat and write no tree node.
- Prepare standalone Copy sources before opening the command transaction. Extraction
  prepares under the source key instead, so its Copy and Trash entry cover the same subtree.

Changing Agent files or document search? Run `pnpm test:probes agent-level-files grep-scale copy-sources` with local Postgres and an owned mock stack.
