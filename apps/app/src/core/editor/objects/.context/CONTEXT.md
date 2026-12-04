# Object selection and input contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [input ownership](../ObjectPhysicsExtension.ts)
- [selection rules](../object-selection.ts)
- [registration](../object-types.ts)

Register physics in [object-types.ts](../object-types.ts). An inline drag needs
a schema-inline node and a drag handle; a block figure cannot land between
words. An object surface registers its engagement, but Enter stays consumed
even if no handler is mounted so the base keymap cannot split the object.

## Selection and pointer

The table plugin normalizes object selection to a full-table CellSelection;
a partial CellSelection remains a cell-grid operation. Keep the body
mousedown claim separate from click counting so clicking to select doesn't
break double-click to open. Project selection rings from editor state: node
view callbacks can lose them when the binding rereads the document.

## Arrow movement and Escape

Schema-aware Selection.near can put a caret in hidden diagram source.
Walk by object registration and stop inside the same isolating ancestor,
so leaving an object in a cell doesn't jump to another cell. Up and Down
follow rows rather than document order across cells. Keep editable fence
edges available through the [shared landing](../../landing/press.ts).
After pasting a closed block, keep the cursor between blocks rather than in
an adjacent table cell.

## Typing

Typing with an object or whole table selected writes **after** it, preserving
the object and cells. Partial-cell typing goes to the active cell instead.
Keypress and cancelable non-composing beforeinput share the text-input chain:
IME commits, dictation and mobile typing can arrive without a keypress.
Prepare the destination before ProseMirror's compositionstart handler: its
default can delete a selected block or empty table cells. beforeinput is
too late.

The [native projection](../../.context/CONTEXT.md#interaction-mechanics-and-recovery)
and the composition destination serve different purposes. The projection keeps
the browser ready to emit input; compositionstart moves actual editing into
following prose. A projected caret must be a valid editing position because
browser selection changes can read it back. A widget beside an opaque block or
gap cursor is an input target only and must ignore selection mutations.
The gap widget sits before the stock gap-cursor widget, or ProseMirror can
equate its native caret with the neighboring table cell. Neither projection
nor widget belongs in a read-only view.

Shift-extension is a range edit, not typing. Prepare a directed range before
ProseMirror defers native selection for a pointer drag; the later object press
is too late. For keyboard extension, let the table's grid keys go first.
Only declined keys reach the native route, and a CellSelection's model text
endpoints are not the corners of its grid rectangle. Don't intercept modified
PageUp/PageDown that the browser may use to switch tabs.
