# Editor feature state machines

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

## Right margin and view mode

Owned by [`useCommentMarginState`](../comments/useCommentMarginState.ts). The active
`viewMode` (`writing` / `review` / `clean`) gates which margin surfaces are visible, and
`rightColumnOpen` sets `data-comments-margin="open"` on the editor scroll pane (omitted
when closed so prose stays on pure centered paper).

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> comments: passage comments open (preference open or auto at >= 800px), toolbar toggle, or new passage comment
  closed --> references: toolbar toggle in writing mode when references > 0
  comments --> references: toolbar toggle in writing mode when references > 0
  references --> comments: toolbar toggle when passage comments exist, or new passage comment
  comments --> closed: toolbar toggle (persists folded), clean prose mode, or last open passage comment resolved/deleted
  references --> closed: toolbar toggle (persists folded), review or clean prose mode, or last reference unlinked
```

Writer fold and unfold actions persist per device (`localStorage`). Until the writer makes
an explicit choice, the margin follows the pane width (`800px` fits lead + minimum prose +
open margin); narrower panes always start closed and track unfold locally. `review` hides
internal references and the References toggle; `clean` hides both comments and references
(including their toolbar toggles, margin panels, and the chapter comments section). Placing
the caret or clicking prose while closed never unfolds the margin.

## AI check finding card

Owned by [`ProseCheckExtension`](../prose-check/ProseCheckExtension.ts) (pinned card in plugin state, cleared on paragraph edit or unflagged sync) and [`FindingCardHost`](../prose-check/FindingCard.tsx) (hover hint and popovers). An underlined
phrase is the only AI check mark in the prose; its card carries the paragraph's score.

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> hover: kernel hover lane settles on an underline
  hover --> hover: lane settles on another underline
  hover --> closed: lane settles on nothing
  closed --> pinned: click on an underline, or Alt+Enter with the caret in one
  closed --> pinned: bubble row jump
  hover --> pinned: click on an underline
  pinned --> closed: Escape, pointer outside, Close, Ask AI, or Ignore
  hover --> closed: Ask AI or Ignore
  hover --> closed: the paragraph is edited, ignored elsewhere, scores under 50%, or marks are hidden
  pinned --> closed: the paragraph is edited, ignored elsewhere, scores under 50%, or marks are hidden
```

Hover timing is the [chrome kernel's](../../../core/editor/chrome/.context/CONTEXT.md) hover intent, the same
one link hints use: no private timers. The hover card is a hint in the manuscript overlay,
marked as editor chrome so resting on it keeps the hover answer, and it never takes focus,
so typing goes on in the prose. It is not a layer: opening a layer closes the writer's other
open menus and forms, and passing over prose must not. The lane's `holds` keeps it while the
pointer crosses the box between the underline and the card. A pinned card is an
`EditorPopover` layer that takes focus, as anything the writer opened on purpose does.
