# Document identity bar

## Start here

- [identity bar](../DocumentIdentityBar.tsx)
- [crumb navigation](../IdentityChips.tsx)
- [placement editing](../IdentityPlacementField.tsx)

Use the toolbar row's state slot for identity chips and the same geometry
for rest and edit; never add a row below the toolbar. Review controls take
the formatting toolbar's place rather than stacking another bar above the
manuscript; formatting shortcuts still work. Page notices float without
moving prose.

Rename and move homed files in lists, not from the identity chip: a path browses,
while list rows avoid duplicate controls and give a failed rename a place to
retry ([The File Tree](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/file-tree.md#the-path-navigates-lists-rename-and-move)).
Naming an Unfiled document isn't homing it. Placement uses a destination folder
identity and the writer's final name, even if the replay produces a twin;
a same-name explicit save can clear provisional presentation. A cross-list
move isn't one placement, because a list is the unit of history.

Read content for a suggestion only while the provisional field is open;
idle chrome must not subscribe to typing. Prevent pointerdown on the field's
confirm/cancel buttons so blur can't revert before click. The device-only
status belongs beside the action, not in its place: offline is precisely when
the writer may want to file the document, and the list can queue the edit.
