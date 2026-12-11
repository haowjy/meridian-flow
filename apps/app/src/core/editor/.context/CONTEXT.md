# App editor runtime contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [room binding](../document-session.ts)
- [session ownership](../document-session-registry-implementation.ts)
- [unsent work holds](../document-session-teardown-owner.ts)
- [dropped typing notice](../../../client/account/account-lifetime.ts)
- [Undo ownership](../editor-history.ts)
- [extension ordering](../extensions/meridian-extensions.ts)

## Sessions and local copies

One account owns one session per room. A fork reads through Live and must be
rebuilt when the Live session is replaced and freed before the Live docs are
freed. A draft binds its fork from the first paint, even before it differs from
Live; a draft-created document forks over empty Live. A new local document starts
under its final id, and a room Join can retry until the create arrives.

Publish through the session: write the local copy before sending. Every remote
batch, including another tab's, enters through the composition guard, which
holds bytes until composition ends. [Local copies](../../local-copy/AGENTS.md)
are working storage, not backups. Naming forks under Live lets purge find all
copies of one document. List-driven deletion uses an exclusive Web Lock; a tab
holding the shared lock clears its own copy when it sees the purge. A permanent
room refusal uses IndexedDB versionchange instead, so an open tab cannot retain
a refused copy indefinitely.

Deleting a copy, dropping a session or signing out requires **saved**, not an
ack (see [transport](../../transport/.context/CONTEXT.md#received-and-saved)).
The saved mark only grows across tabs. Keep the unsaved map incremental: a
keystroke must not scan the chapter. A sibling tab can deliver abandoned typing
after a quiet period. When detached it checks the persisted saved mark before
rejoining; keep the quiet period longer than the server's save debounce so
normal typing in another tab doesn't keep reopening the socket.

### Live session teardown

Typing Undo belongs to the session, not its editor (AI-reply Undo lives on the
receipt). A released session stays connected
while deliverable edits remain unsaved, then may stay detached for Undo under a
bounded budget. The unsaved hold is capped by **connected** time, so a writer
can edit offline and still get delivery on reconnect. The registry owns the
socket decision; it reads deliverability from the session rather than defining
its own status list. See [session state machines](state-machines.md).

### Unsent typing dropped

Unknown rooms, stale schema, expired sign-in, Trash (which is not purge; see
[existence and removal][existence]) and dropped connections aren't proof that
local edits will never land. Permanent room refusal discards only that room's
refused incarnation and older copies; list purge discards the document's copies.
Deletions or formatting alone don't raise a dropped-words pill (wording in
[app rules](../../../../AGENTS.md)); a copy without a saved mark counts as marking
nothing.

[existence]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/existence-and-removal.md

### Undeliverable edits (a room admitted read-only, or ended below its history)

A read admission must not keep displaying edits absent from the server as
though saved. A replacement opens on the next copy incarnation; the former
session goes inert before the new one joins so dropped edits cannot leak back.
Advancing the copy pointer across tabs must converge on the same incarnation.
Keep old docs readable until their hosts leave. Rebuild the forks over new Live
without discarding the forks' own edits. A room ended below its history cutoff
uses the same replacement boundary.

## Mount and collaboration

Maintain parity between TipTap and the shared schema; see [editor rules](../AGENTS.md).
Construction changes go through the mount identity. Live options, including
editability, don't remount. A cold mount waits for local content or first sync
before painting, rather than flashing an empty chapter. A timeout can permit
degraded paint, never upload authorization.

- Out-of-editor writes capture selection cursors before mutating RoomDocs.
  Read binding metadata to distinguish its projection from a user transaction.
  Credit a turn only if a landing batch contains solely its writes for that
  block. Catch-up, other-tab copies and inherited draft commits applied to Live
  are not fresh Live writes. A decoration's fade keeps its original timestamp
  across redraws.
- Review's comparison text is decoration, never editable document content.
  Map decorations while typing and recompute from the fork after a pause; an
  expensive comparison on every keystroke stalls typing. Read the binding's
  kept block decorations after plugin apply, when its new state exists.
- Preserve block ids on retyping and on a cut that frees the id; a second copy
  needs a new id. Repair in filterTransaction: appendTransaction breaks Backspace
  undo of an input rule. The binding owns the empty-container placeholder id.
  Update that paragraph's DOM in place when its id changes; replacing it on
  the first composed keystroke commits raw IME keys.
- The frontmatter NodeView keeps ProseMirror's content DOM mounted but hidden
  so the binding still owns the YAML. Move a caret that lands in the hidden
  node back to the first body block; use the form's focus for keyboard entry.
  Notes and Agent definition Fields share the CST splice engine in
  `core/properties/yaml-write.ts` so an edit need not rewrite the other values.
  Count-only review observes changes without making the form read-only. If
  review removes the entire block, its widget mounts the same read-only
  Properties view as a surviving block; destroy the portal with the widget.
- Agent and Skill definitions are source files:
  Fields hides a prefix of the single raw code block without parsing the rest
  of the file as Markdown. Field writes preserve the mapped body selection and
  close an Undo step when crossing the field/body boundary. Keep ProseMirror's
  own code DOM so it can observe replacement. Native input that removes the
  entire prefix becomes body text; a partial edit to hidden bytes is redrawn.

## Presence

Extensions use the facade, never the mutable ephemeral store. Rejoin clears
remote entries and resends only this tab's presence, or peers and agent carets
that left while it was offline can reappear. A suspension removes the peer's
entry without dropping its desired fields; nested holders must not resume each
other's suspension.

## Anchors and holds

Resolve Loro-backed anchors at use time. A block hold names its id and type, so
a moved block stays held and a replacement isn't mistaken for it. An inline
atom without an id uses its surrounding seams. Where plugin apply runs before
the binding settles, carry the positional hold and resolve on read. DOM
elements provide current geometry, never target identity.

## Editor policy seams

- An IME composition is one Undo step, not a timeout between keystrokes.
  Undo takes back this writer's text and restores its structure values even if
  someone edited in between (collaborative history rules in [editor rules](../AGENTS.md)).
- A passage jump holds one exact mounted container, and ends if that target
  becomes hidden or is replaced. Search may fall back only to a unique text
  match; never highlight an arbitrary duplicate. A passage highlight isn't a
  selection; remote transactions don't dismiss it.
- Retype through extensions/block-type.ts: stock TipTap and ProseMirror
  conversions can drop the id and nesting. Lists and quotes are flat sibling
  blocks; nest external HTML for the clipboard and flatten it on import. Keep
  Markdown delimiter rules separate from auto-pair.
- Keep the shared math_display node. TipTap math nodes absent from the shared
  schema cannot round-trip.

## Interaction mechanics and recovery

The [ProseMirror patch](../../../../../../patches/prosemirror-view@1.42.9.patch)
adds selectionForDOM. Native placement and orientation comparisons use the
projection; commands, clipboard and rings use the model selection. Never
write a second native selection or call the private observer. Keep source,
ESM/CJS and both declarations aligned. Recheck native selection readers and
run the browser probes at dependency upgrades; replace the patch when upstream
offers the hook. See [object input](../objects/.context/CONTEXT.md#typing).

### Pointer, keyboard, and drop policy

- Keep one landing walk for presses without text and for drops. The prose DOM
  owns the pane's padding and past-the-end reserve, so those points reach the
  same authority as text. Hidden object
  bodies are never caret targets. A press, arrow or shortcut reaching the
  end uses the same destination; if it needs a line after a fence, the writer's
  gesture creates it with Undo, not a standing trailing-node plugin.
- Selection drags lift into the normal drag pipeline rather than place a drop
  themselves. ProseMirror counts presses before the drag takes over; the
  browser's native path refuses a third press. Use the press point for
  dragstart, and re-evaluate dragover at release; a fast move may have left
  the selection before lift. A peer edit that changes the selection cancels
  the drag. Keep modifier/native and cell-selection paths separate. The
  TipTap patch leaves move vs. copy to landing, not its paste-rule plugin.
- The caret, hint and drop consume one landing plan. Only claim supported
  payloads; a claimed but refused file must not fall through to opening in the
  browser. Listen to dragover in capture because node views and SVG can stop
  bubbling. A null relatedTarget crossing into SVG doesn't prove the pointer
  left; Safari and Firefox may conceal files until drop.
- A drop doesn't resize a table or spill out of a cell. Chips, pictures and
  whole words snap outside code spans; chips and pictures cannot land in
  fences, text can. Text inside a code span moves exactly as selected.
  Whole words dragged within one paragraph, a pill, or a new pill from a
  Files row snap to a word edge and take their spacing from one rule in
  `inline-snap.ts`, modelled on Word's and the Mac's smart cut and paste.
  A drag that splits a word, crosses paragraphs or takes a whole paragraph
  lands exactly as dropped. A space is added only inside a paragraph and only
  where both sides call for it, so dragged punctuation or Chinese brings its
  own spacing.
  The characters beside the drop decide, not a language setting: one
  chapter can mix Chinese and English, and the only setting is the UI's.
  A moved multi-block range leaves the unselected ends in their original
  blocks instead of joining them. Trim adjacent prose space, not code
  whitespace. Dragging a carried file uses a Loro anchor for its insertion
  point; a mapped positional offset can slide to the edge of a remote replace.
- An editor-owned key stays consumed on refusal as well as success. Escape
  that finds nothing to close arms the next Tab to leave the editor; keep
  that route available, rather than let a refused indent move focus.
  A leading prose tab round-trips through markup as an entity.
