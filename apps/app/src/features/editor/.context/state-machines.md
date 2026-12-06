# Editor feature state machines

## Start here

- [session binding](../SessionEditor.tsx)
- [layout and paint](../EditorSurfaceFrame.tsx)
- [chrome scope](../EditorChromeHost.tsx)
- [surface policy](../editor-scope.tsx)
- [connection feedback](../SyncStatus.tsx)

## Sync pill outage phase

The pill follows [document session](../../../core/editor/.context/state-machines.md) snapshots.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> awaiting: offline
  awaiting --> confirmed: the server has the local changes
  confirmed --> idle: 3 seconds pass, or the writer edits again
  confirmed --> awaiting: the connection drops again
  awaiting --> idle: the unsent edits can't be delivered
  confirmed --> idle: the unsent edits can't be delivered
```

Advance the snapshot and phase together. A healthy session stays quiet;
confirmation answers whether offline edits reached the server, not whether
normal typing worked. Ask the session whether a wait can end in delivery.
When its answer is no, report dropped words through the
[session contract](../../../core/editor/.context/CONTEXT.md#unsent-typing-dropped),
not an offline notice that can't settle.

## Comment margin fold

Owned by [`useCommentMarginState`](../comments/useCommentMarginState.ts) and reflected as
`data-comments-margin` on the editor scroll pane.

```mermaid
stateDiagram-v2
  [*] --> none
  none --> open: open passage comments appear, choice is open or auto and pane >= 800px
  none --> folded: open passage comments appear, choice is folded or auto and pane < 800px
  open --> folded: toolbar toggle (persists folded), or auto and pane < 800px
  folded --> open: toolbar toggle, marker click, or new comment on passage (persists open), or auto and pane >= 800px
  open --> none: last open passage comment resolved or deleted
  folded --> none: last open passage comment resolved or deleted
```

Writer fold and unfold actions persist per device (`localStorage`). Until the writer makes
an explicit choice, the margin follows the pane width (`800px` fits lead + minimum prose +
open margin). Placing the caret or clicking prose while folded never unfolds the margin.
