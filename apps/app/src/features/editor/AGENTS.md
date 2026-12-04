# Editor surfaces

- Register an editor-only surface with EditorChromeHost; pass active so a
  hidden mount doesn't paint or own keys. Runtimes register ports; visible
  outcomes use the same chrome registry. No second toolbar or selection bubble.
- Keep geometry in editor-column.ts and caret placement in core/editor/landing.
- Read project scope through EditorScopeProvider; scope changes don't remount
  the editor or its Undo manager.
- Use [clipboard.ts](clipboard.ts) for rich/plain fallback and refusals.
- SessionEditor alone restores reading position for Live main and side.
  Review and paint-held mounts stand down; explicit destinations win.

[Host contracts](.context/CONTEXT.md) · [Draft review](../draft-review/AGENTS.md)
