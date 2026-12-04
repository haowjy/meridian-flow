# Table chrome contracts

## Start here

- [table controls](../TableChrome.tsx)
- [geometry](../table-anchors.ts)
- [table actions](../table-commands.ts)

A held cell target is identity, not a cached CellSelection. Materialize it
for evaluation or dispatch against the current doc. The last context rung
checks the cells actually in the rectangle, not from..to, so link, object
and grip claims still have priority. Merged spans prevent reorder, not all
table commands. The header cannot move.

Keep the hover zone large enough to reach a grip. The add-row tab sits
inside the border because the gap between blocks is smaller than the tab.
Check changes to either size together. Row grips label a hovered row; they
don't animate from the previous row. The manuscript pane clips this chrome,
so it doesn't need viewport clamping. Spanned or multi-block cells require
the markup codec's escalated table representation.
