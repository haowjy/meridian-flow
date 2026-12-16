# Composer — contracts

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [editor boundary](../Composer.tsx)
- [durable message shape](../../../../client/chat-submissions/composer-document.ts)
- [composer copy](../placeholders.ts)
- [pane drop](../../use-chat-pane-drop.ts)

- **One Markdown across composer, model, chat, and documents.** What the writer sees in the
  composer, what the model receives in its prompt and reads in `thread_history`, what chat
  renders back, and what the document editor saves are the same Markdown (`@meridian/markup`),
  in both directions. Composer blocks join with `@meridian/markup`'s supplied gaps (`\n\n`
  between paragraphs), blank-line break runs (whitespace-only lines count as blank) split into
  paragraphs rather than emitting `&#xA;`, trailing whitespace on a line is dropped rather than
  spelled `&#x20;`,
  and `Shift+Enter` in the collapsed composer splits blocks and continues lists so lists and
  blank lines serialize cleanly without added escapes. Pipe-table rows typed line by line
  (a header row, then a delimiter row) send as one GFM pipe table. The composer shares the document editor's
  `MeridianTable` and `MeridianImage` nodes (`createProseCoreExtensions`): pasted tables save in
  the same GFM pipe-table form documents use (staying HTML `<table>` when a cell needs multi-line
  or block content, spans, or no header row); pasted `![alt](url)` pointing at a project file
  becomes a `reference` chip (not a new upload) while external image URLs stay `image` nodes
  saved as `![alt](url)`; raw HTML, HTML comments, and footnotes stay literal text with no added
  escapes and never render as live HTML. First trip canonicalizes equivalent
  spellings (`* item` → `- item`, HTML `<table>` → pipe table when it fits); from the second trip on, paste →
  send → echo → copy → paste comes back the same. Reason: escape noise wastes
  tokens, models copy escapes into chapters, and differing block or escaping rules between
  composer, chat, and documents break round-trips. The bar is the owner's, and it is
  reasonable, not byte-exact: no junk escapes and nothing a writer typed is lost. Invisible
  differences (a dropped trailing space, an equivalent spelling) are fine and not worth code.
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
  read, and whether a draft references chat uploads is derived from its document rather
  than stored. A submission snapshot carries the draft's revision and exact selection,
  so an older response clears or restores only the draft it accepted.
- Apply an initial draft snapshot once. Restored document and folder atoms stay even
  when their source isn't loaded or their target was deleted, so a writer's draft never
  loses chips silently; missing targets render dashed and show as unavailable in the
  chip's menu for the writer to change or remove. Once a chat upload finishes, its
  document stays owned by that chat across reload; in-memory bytes don't persist.
- A reference atom's label tracks renames while it still matches the previous default
  name, outside Undo. Server admission re-addresses every reference by ID and derives
  image parts for admitted picture files, so the client never rewrites `href`.
- An upload is a `reference` atom from the moment it is reserved (`ref: "doc:<intakeId>"`).
  Its upload-store holder is the `ComposerSessionDraft` key (`draft.key`), which owns one
  `uploads.watch` over all draft slots (`current`, `activeEdit`, `parked`) and registers a
  server upload-status check while a composer is mounted. An upload stays alive as long as
  any draft slot references it—including when the composer unmounts while switching chats
  or closing a pane—and stops through the store's normal grace path once no slot references
  it (pill removed, edit canceled, or Send recorded and the sent slot cleared). Send never
  waits on uploads: server admission marks any unadmitted reference `unavailable: true` so
  the sent pill shows "Image wasn't sent" / "File wasn't sent" / "No longer available" and
  the writer can re-attach. After a page reload, the status check polls the server so an
  unfinished upload pill and its attachment tile show uploading or failed rather than ready.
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
  landing doors, and the paperclip calls the same files entry point. A dropped folder
  shows a short refusal hint and inserts nothing. Drops on the chat pane outside the
  composer forward through `dropAtCaret`; over the composer, inline caret placement
  applies directly.
