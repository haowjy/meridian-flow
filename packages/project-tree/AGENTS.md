# @meridian/project-tree

Shared replay, writes and settlement for the project tree. This package knows
no database or access rules.

- Do not edit or delete a record. Append its settlement. Admission keeps a
  client's update as sent; replay, not the server, decides whether a record
  can take effect. Read decoded values through `readStored`.
- `name` is a label, not necessarily a path segment. Use `segmentOf` /
  `childAtSegment` for addresses. The replay's readings of `normalEntryName`,
  `classifyFiletype` and `schemaType` are frozen: changing outcomes for stored
  records takes a list migration.
- Use one fresh server peer per copy. Actors and their spellings are stored
  data. A document create states its filetype. A list's virtual `ROOT` is not
  a node; no record reaches another list.
- Change replay rules and their casebook evidence together. See
  [tree contracts](.context/CONTEXT.md) for hidden requirements around admission,
  Undo and Trash.
