# Project document lifecycle

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [removal](../context/ProjectContextRemovalController.tsx)
- [editor ownership](../context/DocumentHost.tsx)
- [local recovery copies](../../../core/local-copy/local-room-copy.ts)

## Views close on what can come back; copies go on what cannot

[Tree standing](../context/.context/CONTEXT.md#tree-ownership) drives removal
without polling. A delete, discarded review, or source that can be restored
can close its view without deleting the copy. A Trash document still accepts
text until purge: offline typing comes back with Restore. A dropped
connection, expired sign-in or read-only list is not a deletion signal.

Only permanent loss permits deleting the copy: list purge, final room
refusal, or ended account lifetime. An [open copy](../../../core/editor/.context/CONTEXT.md)
in another tab has its own hold; that tab clears the copy after it reads the
purge. Account sign-out waits for deliverable edits to be **saved** and for
other tabs to release their storage; it must not report success with the
account's copies still present.
