# Collaborative editor core

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [room binding](document-session.ts)
- [session ownership](document-session-registry-implementation.ts)
- [unsent work holds](document-session-teardown-owner.ts)
- [Undo ownership](editor-history.ts)
- [extension ordering](extensions/meridian-extensions.ts)

- Assemble collaborative extensions through createEditorExtensions, and
  non-collaborative profiles (standalone documents, chat and comment composers)
  through config.ts over createProseCoreExtensions. Node, mark and attribute
  changes must agree with @meridian/prosemirror-schema and the server Markdown
  adapter; the mirror test checks only names. `.meridian-editor-pane` owns
  `container-type: size`; `.meridian-editor` owns shared content rules across
  all editors.
- Construction facts belong in EditorMountIdentity. Apply editability
  and editorProps live instead of rebuilding the mount.
- Hold remote-editable identity with Loro cursors, EditorAnchor or NodeHold;
  resolve and validate at use time. A raw position or DOM node can name
  a different block after a peer edit.
- DocumentSession alone owns and frees RoomDocs. An editor binds Live or its
  fork, never both. Free forks before the Live docs they read through.
- Undo uses collaborative history. Nonhistorical local RoomDocs writes
  use UNTRACKED_ORIGIN, or the next Ctrl+Z can stop at that write.
- Only local-presence.ts writes the mutable EphemeralStore. Publish resolved
  design-token RGB hex for cursor colors.
- Reading memory uses account-stamped Loro cursors and dimensionless
  viewport offsets. Only a new mount restores without focus; claim explicit
  jumps through reading-position-navigation.ts so they take precedence.
- Use landing/ for drops and presses without text. Don't add a second
  dropcursor. Editor-owned keys stay consumed on refusal.
- Register with the shared chrome, object and suggestion seams rather than
  binding independent key or pointer listeners.

[Runtime contracts](.context/CONTEXT.md) · [Session states](.context/state-machines.md)

[Chrome](chrome/AGENTS.md), [objects](objects/AGENTS.md), [images](images/AGENTS.md),
[links](links/AGENTS.md), [diagrams](diagrams/AGENTS.md), [blocks](blocks/AGENTS.md),
[viewer](viewer/AGENTS.md), [@](extensions/at-reference/AGENTS.md),
[auto-pair](extensions/auto-pair/AGENTS.md), [slash](extensions/slash/AGENTS.md),
[completion](../completion/AGENTS.md).
