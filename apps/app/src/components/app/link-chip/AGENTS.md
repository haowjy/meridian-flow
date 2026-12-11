# components/app/link-chip — shared link appearance

## Start here

- [shared family icons](family-icons.ts)
- [shared appearance](link-chip.css)
- [chip policy](../../../core/editor/links/link-chip.ts)

The single internal/external link treatment ([link chips][link-chips]). Link
meaning, classification, resolution and follow policy belong to
[`core/editor/links`](../../../core/editor/links/AGENTS.md).

- Surfaces spread `linkChipAttributes()` and don't invent or restyle chips. The
  fill is an ink overlay, so no surface sets its own chip tone. The one exception is
  an editor, which mixes that overlay onto its surface colour so a highlight behind a pill
  shows around it, not through it.
- Chips that render a picture thumbnail or file-type badge in the icon slot instead of the
  `::before` mask set `data-link-chip-media=""` and use `LinkChipMedia` (and optional
  `LinkChipRetryButton` / `LinkChipRemoveButton`).
- In an editor a pill sits in a `data-link-chip-slot` element as tall as the text. The
  editor paints its own selection with a CSS highlight (`SelectionHighlightExtension`),
  which hugs the text like a comment highlight and leaves inline atoms out; their slots
  paint the selection instead, so every inline atom in such an editor (the composer's
  skills and uploads too) renders in a slot. The browser's selection would fill the whole line.

[link-chips]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/links.md
