# Races in dragging selected text

Seed wrapped paragraphs, nested bullets, a table and a link. Drive real mouse paths over text and the inter-line gap: scripted drag events don't exercise selection hoisting. Use raw CDP `Input.dispatchMouseEvent` for click counts and button combinations.

- Press and release 250 px away with no intervening move; also release within 30 ms of the first move. Text lands at the release point, not a stale caret.
- Hold the pointer still for 6 s: the drop caret persists. Hold within 32 px of the pane's bottom: it autoscrolls.
- Drag a block handle with left, press right (`buttons: 3`), then release left (`buttons: 2`). It drops on left release; right release doesn't move it again.
- Drag from a table cell into prose and back, and move a partial multi-block selection into a quote and into a gap. Check untouched text and structure, then undo once. An editor-to-composer drag copies; the source must stay.
