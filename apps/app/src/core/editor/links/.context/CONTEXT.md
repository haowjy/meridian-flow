# Link system contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [reference assignment](../link-assignment.ts)
- [stored links](../link-storage.ts)
- [link gestures](../link-navigation.ts)
- [editor binding](../LinkSurfaceExtension.ts)
- [paste boundary](../WikilinkPasteExtension.ts)

## Gestures

Cancel native navigation on click and auxclick: middle click must not let a
raw internal href reach the browser's own resolver. In an editable editor, a
plain click on an external link places the caret like any other text (and a
touch tap also pins its preview card so mobile writers can open it without
hover; touch is read from the press's `pointerdown`, not the click, because iOS
Safari reports a tap's click as `"mouse"`). Following an external link in
editable mode requires Cmd/Ctrl+click, middle-click, the link menu/preview, or
Alt+Enter. Internal reference chips (`[data-link-chip]`) are atomic and follow
on plain click in both editable and read-only views; read-only views also keep
plain click-to-open on external URLs (in a new tab). A chip with an action of
its own keeps it on plain click everywhere: an abandoned upload pins its card,
a failed upload retries. Following keeps the
old selection; a modifier that asks for selection or a press that travelled
stays with the caret instead. Use the link classifier with TipTap: an internal
href must never become a link mark (it parses as a `reference` node), and
autolink mistakes chapter-213.md for an external site.

## Assigning refs

Keep a chose-by-id destination by identity, not spelling. A missing index is
safe for fresh links: an ahead ref for an occupied address binds server-side.
A typed reference to a draft-only file stays ahead until the target is Live.
Resolve a held link by anchor **and** current attributes; a peer retargeting
the link ends the surface rather than redirecting the action.

## Folder links

Follow by folder id through the [workspace destination](../../../../features/project/.context/pane-state-machine.md#folder-links),
not a private editor menu.

## Chips for stored files

The upload store owns chip liveness across editor mounts. While the ref is
uploading locally or announced via presence, every reader prefers that evidence
over the server's answer. When no local or peer sender is present, the link
resolver distinguishes active server intakes (`uploading`, rechecked on
`UPLOAD_HEARTBEAT_MS`) from expired or swept uploads (`abandoned`, dashed chip
with click/hover card to upload a replacement in place) and deleted/purged
documents (`gone`). Read stored-file size from the resolver, not the local
tree. Mark chip placement preventAutolink without uiEvent: "drop", or TipTap's
paste rules can turn names such as notes.zip into websites.
