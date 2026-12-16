# Context tree contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tree owner](../ContextTreePanel.tsx)
- [recursive rows](../ContextTreeRows.tsx)
- [presented editor](../DocumentHost.tsx)
- [path chrome](../DocumentIdentityBar.tsx)
- [removal admission](../ProjectContextRemovalController.tsx)

## Link navigation versus editor admission

An addressed document's Work (including No Work) wins over the opening chat's.
A project-scoped file retains the Editor context. A No Work Scratch document's
lineage is part of its authority. Its tree must not project bare Scratch URIs
while the lineage handle resolves, including when Trash removes the chat from
the active list. Unresolved ownership cannot register a removal host. An available answer from a stable-id lookup is consumed by its destination;
cancelling the open discards it.

## Tree ownership

The lists and their replay own placement, names and membership for trees, tabs,
pickers, references, Recents and Trash. Don't cache placement in another catalog.
A tree record is applied locally first; later dropped settlements surface on its
row. Only a readable list can prove absence. Use the
[sidebar version](../../.context/tree-version-state-machine.md) when choosing
which list view to modify.

Equal names don't conflict. A later twin has a suffixed path, so open or focus
what a write produced by id or its replayed path, not the typed name. A folder
walk uses findFolder at every level; findPath can pick a leaf twin instead.

Hide dot entries in the files sidebar, not in the tree that resolves links or
grants mounted access. Unfiled, Assets (`.meridian/assets` and `.meridian/originals`),
and revealed Agent folders are explicit browsing roots; their own dot descendants
still stay hidden. Writer search always includes
`.context/` notes, never comments, and does not change the files sidebar.

Trash is a replay of deletes in force; the server supplies author, time and
retention rather than membership. A folder is restored with what its delete
took. A mount Restore refreshes Attached Spaces **after** acknowledgement so
the mount query cannot cache pre-restore state. Trash previews use the deleted
document's read, not an editable path; a trashed upload has no Download.
Read-only viewers also read by stable document id so a rename or move can't
swap the bytes.

## Visible Editor ownership

Main follows its address, not tabs or an installed selection. Removal targets
on-screen hosts, not the kept editor. See
[presentation and removals](presented-documents-and-editor-lifecycle.md).

## Document path browsing

Acquire the project menu only when a resting crumb opens; first paint already
has the intended trail and highlight. A drill-in menu keeps ids, not labels
or paths, and re-reads the trail so a deleted folder leaves it at the deepest
remaining folder. An unsent composer folder chip uses this menu. Sent chips
and Editor links use the [workspace folder destination](../../.context/pane-state-machine.md#folder-links).

## External-file drops and pending imports

Each tree has one drop scope for rows and desktop files. Import uses the same
canonical folder target but not a sibling edge: it can't place an arbitrary
position for a batch. Pending roots are feedback, not nodes: no id, URI or
name reservation until replay reveals the real rows.

See [identity chrome](document-identity-bar.md),
[tree interactions](tree-interactions.md) and the
[server context domain](../../../../../../../apps/server/server/domains/context/AGENTS.md).
