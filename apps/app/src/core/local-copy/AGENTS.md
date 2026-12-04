# Local room copies

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [durable device copies](local-copy-store.ts)
- [room copy lifecycle](local-room-copy.ts)
- [copy identity](copy-names.ts)

Use LocalRoomCopy for a new room kind. The session supplies the copied docs;
it doesn't independently open the store or broadcast channel. Scope separates
tabs with different copy owners under one name. Keep naming centralized in
copy-names.ts and, for document incarnations, editor/local-document-copies.ts.

Release without compaction when the copy is about to be deleted. Ordinary
compaction must not clear another tab's newer log. Replacing a list swaps data
and owner atomically; if another tab already installed that owner, keep its
edits. Reject append from a stale owner in the store transaction itself.
