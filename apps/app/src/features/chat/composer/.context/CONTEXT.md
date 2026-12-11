# Composer — contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [editor boundary](../Composer.tsx)
- [durable message shape](../../../../client/chat-submissions/composer-document.ts)
- [composer copy](../placeholders.ts)
- [pane drop](../../use-chat-pane-drop.ts)

- A reference's destination is `spellDocumentHref(null, uri)`, not the raw URI, so
  `#` or `%` in a name stays part of the address. A copied occurrence doesn't own
  the source draft's upload lifecycle.
- Manuscript marks carry targets, not attachment identity. Preserve their full
  recorded address when copying into chat, where a relative href has no holder.
- Submission keys belong to the editor kernel below suggestion keys. Send copies a
  skill atom's `/<slug>` into the message as a skill occurrence block.
- Unregistered verbs send as text; server refusal stays on its row.
- A per-tab record keeps unsent text and ready reference atoms through reload;
  in-flight bytes are not draft state. A submission snapshot carries the draft's
  revision and exact selection, so an older response clears or restores only the
  draft it accepted.
- Apply an initial draft snapshot once. Restored document and folder atoms stay even when
  their source isn't loaded or their target was deleted, so a writer's draft never loses
  chips silently; a missing target renders dashed in the composer and shows as unavailable
  in its chip's menu for the writer to change or remove. Confirmed uploads retain ownership;
  in-memory bytes don't persist.
- A reference atom follows the project's list (`useLiveReferences`): a rename or move
  anywhere respells its name and address at once, outside Undo, so the chip shows the
  current name and admission, which drops a reference whose address is stale, admits it.
  An atom that owns an upload keeps its intake's spelling.
- An upload chip isn't part of the message, so Send (button and Enter) waits while one
  sends and refuses while one has failed or stopped; the chip says to retry or remove it.
  Unmounting discards the Composer's uploads: its holder dies with it and a restored draft
  strips upload chips, so a landed file could never be shown. A finish already sent lands
  unseen in the chat's uploads (the uploads `.context` limit).
- Send records the exact structured fingerprint before clearing unchanged words.
  If local recording fails, the live draft stays and Send again is the retry.
- Stop-and-send lives in the queue, not the composer.
- Failures are `FailureCard`s from the chat's `chatCards`, drawn in one card
  stack above attached strips, never between a strip and the box.
- A host's `takeover` (an open ask, expanded or minimized) replaces the composer
  box while the editor stays mounted and hidden (`hidden`) so the draft,
  `composerRef` callers, and undo state stay intact. No Stop while an ask is
  open. If focus is already inside `[data-composer]` when a question arrives,
  the takeover holds off and shows `askStrip` (`Answer`) above the visible
  composer so the writer's keys never drop and they don't race against a popup.
- A context row drop resolves through the same live trees as `@` and
  inserts the same `composerReference` atom. The shared editor drop extension
  owns word snapping, spacing, one-step Undo, and the drop caret.
- A desktop file dropped anywhere on the chat pane (`ChatSurface`, via
  `useChatPaneDrop`) attaches through `attachFiles`, the paperclip's one door into
  the chat's Uploads. A dropped folder is a failed chip: the intake takes files only.
  An internal Flow entry (`MERIDIAN_ENTRIES_MIME`) dropped on the chat pane outside
  the composer editor inserts the same `composerReference` atom at the caret via
  `insertEntries`; over the composer editor, `LandingExtension` keeps inline caret placement.
  A skill row dragged from the Agents tab (`MERIDIAN_SKILL_MIME`) inserts the same
  `composerSkill` atom as typing `/<slug>`.
