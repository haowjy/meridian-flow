# Chrome kernel contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [extension boundary](../ChromeKernelExtension.ts)
- [context priority](../context-claims.ts)
- [Escape ordering](../esc-chain.ts)
- [key routing](../keymap.ts)
- [surface registration](../editor-chrome.ts)

## Context and layers

Measured chrome is anchored in the manuscript's content space, not the viewport.
Crossing into the viewport is an explicit one-way transition; chrome isn't a
fixed-position overlay that tracks the content.

The deepest layer answers layer-scoped keys, then the chain falls outward by
scope. It doesn't hand a key inward to a layer being covered.

## Escape and backstop

ProseMirror invokes `escStep` through `handleKeyDown`, Radix via
`onEscapeKeyDown`, and the document backstop handles portals, moved focus and
pointer-owned gestures. The backstop omits caret steps because focus is outside
the prose. A surface declaring self-dismissal has to register its layer or it
survives Escape. Radix content has to carry `useChromeLayer`'s `onEscapeKeyDown`,
or one Escape closes a dialog and the non-Radix layer inside it.

Closing a layer removes it from the Escape dismissal traversal before calling
`close`, so a dismissal that never lands costs one Escape rather than all of them.

Suggestion retreat is keyed by a stable owner ID. A pending owner is honored
before React registration so a first Escape can't outrun the menu.

The backstop can't read `event.defaultPrevented` to decide whether Escape was
handled: ProseMirror prevents key 27 while dispatching, whether or not the chain
found a step. Read the resulting kernel state instead.

## Keymap routes and collisions

The native route runs only after ProseMirror declines. It prepares the model
selection for browser default without consuming the key. Layers cannot register
there. Prose and chrome routes overlap for collision checks. Use explicit
scopes and predicates for fall-through; keep Undo above the kernel.

## Right-click menus

The [context-claim handlers](../context-claims.ts) choose which menu owns a
right-click. The formatting handler moves the caret to the pointer synchronously,
because Turn into reads the selection. The router is a capture-phase document
listener because
React node views swallow `contextmenu` before ProseMirror handlers run. Chrome
portalled out of the editor has to spread `editorChromeAttributes(chrome)` or its
right-clicks reach the browser.

A table can't hold a `NodeSelection`; a whole-table `CellSelection` is how a
selected table is spelled, and `table` key scope goes quiet while `object` scope
takes over.
