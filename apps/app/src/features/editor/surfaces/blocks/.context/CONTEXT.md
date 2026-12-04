# Block movement contracts

Terms: [Flow glossary](../../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [movement surface](../BlockMovementSurface.tsx)
- [pointer drag](../block-gesture.ts)
- [drop targeting](../block-placement.ts)
- [keyboard movement](../block-keymap.ts)

Hold block identity across remote writes, not the child index. Pointer y is
intent; read the seam from the rendered document again at drop. A move of a
list item includes its descendants and keeps every moved block's id and text
doc. Its selection maps with it.

Use one gesture door for the handle and eligible object bodies. A flick may
release before a move event, so use the release point and shared press tracker.
A second finger's release doesn't end the first press. Leave inline objects
on the native text drag path: native HTML reparse can lose a block figure.

Keep the block handle's outer band disjoint from the table row grips' inner
band. Past-the-end prose is not a block target. Use the toolbar's block-type
fence in the menu so a block protected in one surface isn't editable in another.
