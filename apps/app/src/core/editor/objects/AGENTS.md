# core/editor/objects — registration-driven object physics

## Start here

- [input ownership](ObjectPhysicsExtension.ts)
- [selection rules](object-selection.ts)
- [registration](object-types.ts)

Register object physics in EDITOR_OBJECT_TYPES, not type checks scattered
across surfaces. A table's full-cell selection is its object selection;
partial selection belongs to the cell grid.

- Register engagement by id; Enter and double-click use one door.
- Register key scope with Chrome. Don't add a priority listener.
- Keep rendered bodies opaque to selection and arrow movement; inline drag
  uses the native path. Derive selection rings from state, not view callbacks.
- Revalidate a binding-restored selection before a key can replace what now
  occupies its position. Destructive commands target the registered object,
  not a selected table's cells.

[Object input contracts](.context/CONTEXT.md) · [Chrome](../chrome/AGENTS.md) ·
[Diagrams](../diagrams/AGENTS.md) · [Images](../images/AGENTS.md)
