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
  prose, which mixes that overlay onto the page colour so a highlight behind a pill
  shows around it, not through it.
- In an editor a pill sits in a `data-link-chip-slot` element as tall as a text
  highlight, and the editor paints its own selection (`SelectionHighlightExtension`, which lands on the slot), so
  every highlight (selection, comment) is one band that hugs the text and shows at the
  pill's sides. The browser's selection would fill the whole line.
- Don't make Editor hover depend on a role on the `<a>`.
- Core names families and doesn't import icons.

[link-chips]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/links.md
