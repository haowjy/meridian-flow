# @meridian/project-tree

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [record vocabulary](src/record.ts)
- [standing and names](src/replay.ts)
- [`admit`](src/admission.ts)
- [`applyDraft` and `restoreDiscard`](src/apply.ts)
- [`undoReports` and `takeBackAll`](src/undo.ts)
- [`writable` and `readStored`](src/validate.ts)
- [named replay cases](src/casebook.test.ts)

Shared replay, writes and settlement for the project tree. This package knows
no database or access rules.

- Do not edit or delete a record. Append its settlement. Admission keeps a
  client's update as sent; replay, not the server, decides whether a record
  can take effect. Read decoded values through `readStored`.
- `name` is a label, not necessarily a path segment. Use `segmentOf` /
  `childAtSegment` for addresses. The replay's readings of `normalEntryName`,
  `classifyFiletype` and `schemaType` are frozen: changing outcomes for stored
  records takes a list migration. A name is stored as written, extension included
  (a chapter is `report.md`); replay normalizes a document's name like a folder's.
  Dropping the old document branch changed no stored outcome, because every stored
  document name was already a fixed point of it.
- Use one fresh server peer per copy. Actors and their spellings are stored
  data. A document create states its filetype. A list's virtual `ROOT` is not
  a node; no record reaches another list.
- Change replay rules and their casebook evidence together. See
  [tree contracts](.context/CONTEXT.md) for hidden requirements around admission,
  Undo and Trash.
