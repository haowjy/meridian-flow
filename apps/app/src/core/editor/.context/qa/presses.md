# Clicks outside the text

Seed a 1440×900 editor with a wrapped three-line paragraph, nearby paragraphs, a nested list, a task list, a table with a multi-paragraph cell, and a rendered diagram. Use real clicks; judge caret affinity from screenshots, not the DOM.

Check margins on either side of a wrapped line (caret stays on that line), the gap between paragraphs (nearest line at the pointer's column), clipped table padding (last visible cell), and margins beside a diagram (neighbouring prose, not hidden source).

Repeat below documents ending in a fence, rendered diagram, table, figure, and horizontal rule. Fence and diagram get one undoable typing line; the other endings get a gap cursor. Compare with Ctrl/Cmd+End, ArrowDown and text inserted without a keypress. A diagram at the end of a table cell is not a document ending.
