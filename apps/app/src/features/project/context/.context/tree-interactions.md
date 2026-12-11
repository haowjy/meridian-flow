# Tree interactions

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [tree rows](../ContextTreeRows.tsx)
- [inline names](../EntryNameField.tsx)
- [create targeting](../TreeCreationProvider.tsx)
- [move and Copy destinations](../EntryDestinationPicker.tsx)
- [drag ownership](../entry-drag/drag-session.ts)

## Shared nested rows

Every tree pane (Files, Attached spaces, and Scratch) mounts one `VirtualContextTree` / shared `VirtualList` primitive (`components/ui/virtual-list.tsx`) per scroll pane (`SidebarScroll` or `PickerResults`), flattening one or more `TreeSection`s (with optional collapsible headers and custom chrome blocks) into a single `FlatTreeRow[]` index space. `rangeExtractor` pins focused, renaming, creating, picker-open, and pinned custom rows so scrolling never unmounts them, and `scrollVirtualItemIntoView` prevents TanStack Virtual's last-item end-alignment from jumping past the tree into trailing siblings (such as Uploads below Scratch). `TreeDropScope` notifies targets per key and per sibling edge via an external store rather than React context state, and `TreeDropBackdrop` highlights folder and mount-root drops across contiguous flattened ranges without re-rendering descendant rows. Search filters visible ids with ancestor closure, not the replay. Move and
rename must see hidden siblings, and search disclosure must not overwrite
normal expansion. Scratch needs a resolved Work or lineage; don't fall back
to a project query. Earlier notes expands an owner tree; it isn't a mutable
folder. Use the actual owning Work's editability, not the shell's Work.

## Inline name form semantics

Share useInlineEdit. Focus after menu teardown, or Radix can swallow autofocus
and trigger blur before the writer can type. Compare and submit canonical names
from the row's filetype and extension, not an inference from the typed suffix.
A prose .md suffix can be a no-op, a bare rename can retain a visible extension,
and a source name stays literal. Equal sibling names make twins; don't warn or
pick a spare name.

## Dual-trigger caveat

Right-click and the action button share one RowMenu. A group action requires
every selected row's grant, and the action uses the same selection the menu
label counted. Portaled Escape bubbles to the list: it must close the menu
without clearing the selection. Dispatch after menu focus restoration so a
new inline field isn't blurred on mount and a new dialog doesn't restore
focus to a menu item that has gone.

## Creation targeting

Reveal every target ancestor before requesting the inline row. A disclosure
click cancels a pending inline create and still toggles. Place the naming row
where the create will append so Enter doesn't move it.

## Deleting

Delete in the view that supplied the row, not necessarily the sidebar version.
One gesture removes the selected outermost entries with their descendants with
no confirmation, because Trash is the undo for deletes
([Existence and Removal](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/existence-and-removal.md#the-trash)). Strike through a deleted sidebar row where it stood, and
return focus to the sidebar shortcut owner if the focused row goes. Delete
notices outside the tree don't offer Undo; see
[sidebar Undo and Trash](../../.context/tree-version-state-machine.md#rules).
Closed Work disables new actions; already-sent records still land if their
draft and source survive. A dropped stamp is feedback for a new settlement,
not a failure to show again on reload. A move or rename has no link-update
notice: references keep their id and list records have no move receipt.

## Move and Copy picker, and Scratch rows

Move and drop resolve identities against the current replay. Positional targets
name a sibling id or an end, never an index. Place the group in screen order
and use the complete sibling sequence, including rows hidden by search. Equal
paths in different sources aren't the same destination. Reordering can blur a
focused DOM row without unmounting it; settle focus on the placed selection,
not the picker's old trigger.

## Selecting and dragging rows

Selection keys have kind and id but no location, so a move retains selection.
Delete and Restore remove keys across lists (including descendants) because
Trash uses the same keys. Shift selection follows visible expanded tree order
(supplied via `registerSource` for the pane's virtualized tree, and DOM order otherwise), not
the collapsed tree beneath it. Don't silently drop selected rows lacking a grant or
that disappear during the gesture.

Browser drag data can be unreadable until drop. Read entryDragOf from the event;
pass the data on before dragend clears it. Clear native text and URL fallbacks:
a surface with no entry door must not paste a name or follow a URL. The
composer and editor resolve refs through the live reference catalog and insert
mentions, never take the tree's move route.

Route all successful placement through revealPlaced, so expansion and
selection go to the named source, including a tree that mounts on reveal.
Keep the current source if it lists the entry; explicit Open folder can
reveal a hidden Agents branch without exposing .meridian. A routed import
cannot select ids it doesn't have yet.

### Dropping across systems, and dropping references

A same-system tree-row drop moves immediately. A cross-system drop or a
non-row reference asks once for the whole selection because ownership or the
meaning of the dragged object can change. Across lists only Copy is available:
list history can't express one move. Adjudicate hover, the offered choices and
commit against the same policy and re-resolve live identities at commit.

A sibling edge claims its event even on a no-op, so the folder below it can't
take over. An open folder has no bottom edge because that border is its first
child; use the next sibling's top edge. Desktop file imports skip row edges:
import can target the folder, not an arbitrary position. Include the tree root
in the target to distinguish trees shown in the same list.

#### Reference sources

Use the shared reference adapter. The source supplies identity and the view
it names, never placement or permissions. An Editor link can drag as a ref
only once its text is selected; a drop back into that editor remains a text
move and only a drop elsewhere becomes a reference drop.

### Copy

Copy retains the view named by the source: Live reads Live, and a draft view
reads the draft with Live fallback. Copy can add a twin beside the original.
Mint destination ids before sending so the journal can project pending rows
in the destination. Use the [room acknowledgement contract](../../../../core/transport/.context/CONTEXT.md#acknowledgement)
so the copy doesn't omit the writer's unsent edits. An unanswered retry
uses the same command; its rows arrive from the replay.

## Trash rows dragged onto the tree

Restore and placement are one tree gesture. Restore cannot cross lists and
doesn't enter the sidebar Undo stack; to put it back, delete it again.
A drop onto Trash deletes, while Trash itself refuses a drag of its own rows.
