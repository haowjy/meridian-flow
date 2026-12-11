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
  in-flight bytes are not draft state. Stored drafts are validated once at storage
  read (`parseRestorableComposerDraft`), and upload ownership is derived from the
  document (`ownedUploadsOf`) rather than stored. A submission snapshot carries the
  draft's revision and exact selection, so an older response clears or restores only
  the draft it accepted.
- Apply an initial draft snapshot once. Restored document and folder atoms stay even when
  their source isn't loaded or their target was deleted, so a writer's draft never loses
  chips silently; `useComposerLinkRuntime` resolves them through the shared catalog plus
  server link resolver (`resolveDocumentLinks`), so a missing target renders dashed and
  shows as unavailable in its chip's menu for the writer to change or remove. Confirmed
  uploads retain ownership; in-memory bytes don't persist.
- A reference atom follows the project's list (`useLiveReferences`): a rename updates its
  label when it still matches the previous default name, outside Undo. Server admission
  re-addresses every reference by ID and derives image parts for admitted picture files,
  so `href` is never rewritten by the client.
- An upload is a `reference` atom from the moment it is reserved (`ref: "doc:<intakeId>"`,
  tracked in `uploads` under that ID). Send never waits on uploads: it goes ahead while
  uploads are in flight or have failed, and server admission drops what didn't arrive.
  Unmounting discards the Composer's in-flight uploads: its holder dies with it.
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
- Every drop (context entries, desktop files, skills) goes through the editor's
  landing doors (`LandingExtension`). The composer uses the chip lane of `fileDropDoor`
  with a chat `FileDropHost`; the paperclip calls the same `dropFiles` entry point.
  A dropped folder shows a short refusal hint and inserts nothing. Drops on the chat pane
  outside the composer editor (`useChatPaneDrop`) forward every payload through `dropAtCaret`;
  over the composer editor, `LandingExtension` handles inline caret placement directly.
