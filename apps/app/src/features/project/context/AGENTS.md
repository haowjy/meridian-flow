# Context file tree

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tree owner](ContextTreePanel.tsx)
- [recursive rows](ContextTreeRows.tsx)
- [presented editor](DocumentHost.tsx)
- [path chrome](DocumentIdentityBar.tsx)
- [removal admission](ProjectContextRemovalController.tsx)

- Use the list replay for names, paths and placement. Tree writes append
  through TreeActions, without a second request or retry. A dropped record
  gets feedback on its row. Waiting and denied aren't empty.
- Move and drop use one planner and moveRows. A move stays in one list, and
  position names a sibling id or an end, not a rank. Copy uses the command
  driver and waits for the submitting tab's edits.
- Use the shared reference drag adapter and tree-drop scope. A refusal gives
  a reason at the pointer, not a red fill or a failure notice.
- Inline create and rename share useInlineEdit and EntryNameField. Classify
  creates by destination and renames by the row's type and extension. Agents
  locations use literal source names and the Agent template.
- Use the removal coordinator to close a document's tab as well as its view.
  Own delete and draft-only Discard start with beginOwnRemoval so main goes
  back once. A delete goes through useDeleteContextEntries so its source
  controls the version. Show the shared delete notice with Undo in the surface
  that ran the delete; older deletes can still be restored from Trash.

[Tree contracts](.context/CONTEXT.md) · [Interactions](.context/tree-interactions.md) ·
[Identity bar](.context/document-identity-bar.md) ·
[Presented documents](.context/presented-documents-and-editor-lifecycle.md) ·
[Suggestions](file-suggestions/AGENTS.md)
