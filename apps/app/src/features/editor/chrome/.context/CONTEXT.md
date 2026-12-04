# Chrome primitives

## Start here

- [popover ownership](../EditorPopover.tsx)
- [dialog ownership](../EditorDialog.tsx)
- [pointer placement](../pointer-anchor.ts)
- [overlay layers](../chrome-layers.tsx)
- [keyboard menu](../SuggestionMenu.tsx)

The [kernel](../../../../core/editor/chrome/.context/CONTEXT.md) owns Escape.
Hidden editors may stay mounted; inactive surfaces must not own keys.
Non-modal menus don't steal focus back from a form opened by their item.
Hand-rolled roots must carry the same layer scope and dismissal contract.

## Anchoring

Attach corners to node views, measure ProseMirror-owned elements over the
pane. An attached row must wait until TipTap's NodeViewWrapper is first:
TipTap otherwise throws when the node view moves. Observe and then check,
because the wrapper can appear in the same commit. A box is geometry, not
identity; use NodeHold for the latter. Pointer and Radix point anchors remain
viewport-relative. If adding editor zoom, normalize the coordinate conversion:
CSS zoom scales bounding rects but not client borders and scroll offsets.

Suggestion rows opened during typing keep focus in prose; cancel their
mousedown. An edge fade belongs to the element that scrolls.
