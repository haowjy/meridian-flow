# Dragging selected tree rows

Seed nested Manuscript and Knowledge folders, three sibling chapters and a Work with nested Scratch. In agent-browser, send modifier clicks as `MouseEvent('click', {bubbles: true, ctrlKey: true})` on the row's `data-entry-key` (in Work Files, on its inner button). Drive a native drag with several mouse moves; synthetic events don't test the lift.

Hover a collapsed area for about 600 ms, then a closed folder. Watch for stale highlight after leaving, moving unselected siblings, allowing a parent into its own subtree, and disagreement with another tab after the drop. Repeat between Scratch and Manuscript; verify the destination's ownership, not just its label.
