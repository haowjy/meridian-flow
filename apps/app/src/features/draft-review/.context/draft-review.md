# Draft review runtime

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

A document in Draft binds a fork even before that draft has edited it.
A draft-only chapter forks over empty Live; see the
[editor session contract](../../../core/editor/.context/CONTEXT.md) and
[Draft Review](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/draft-review.md).

## Review changes

A draft page with changes reviews against Live without an address; the
clean view lives in the page's `ReviewSurface`; it and the focused change
reset when the document or draft changes. Main's address can also carry
`?review=live` and the focused change; the side keeps the same in its slot,
as it has no address. Open can push a review entry; Close and Escape go Back
only if the entry belongs to that review, otherwise replace. Stepper moves
replace, so Back doesn't visit every change. An inner menu, dialog or field
gets Escape before the review.

Keep the Loro sync plugin before Review Changes in ProseMirror state order
(TipTap reverses extensions at equal priority). `loroSyncPlugin` reports
`writtenTextBlocks` for local text-only writes so Review Changes updates
affected rows incrementally and falls back to reading the just-written fork
for splits, joins, restores, or linked-group changes. Text alone cannot
change piece links, but typing a linked block back to its Live text can
split a review row. Config-only updates (focus, layout, hidden rows,
permissions) redraw decorations without recomputing rows. The surface uses
row membership and kinds for navigation, not word diffs: read current rows
and words from plugin state, not the last published list.

The formatting toolbar stays intact in Review mode: `[⊞] [Draft ⌄] [Changes N]` keeps the side-by-side toggle to the left of `Draft ⌄` so `Draft ⌄` and `Changes N` stay anchored horizontally when toggling clean view, while review always compares the active Draft against Live. Opening any Draft with pending changes shows diffs by default; clicking `Changes N` toggles clean view (`ReviewSurface.cleanKey`) on or off without navigating. Stepper and whole-file actions float in a bottom-center review dock (`EditorSurfaceFrame`) aligned with the resting chat composer. Layout is a device preference, not an address. 

Never insert a review node inside an editable textblock. Inline non-editable nodes break caret movement, Backspace, selection and IME composition. Inline deletions must be CSS-generated content on the draft, not document text or widget children. A deletion follows the preceding draft grapheme, or precedes the first one at the start of a block; only an empty block carries it on the block itself, whose `::before` list markers own. Replacements put the draft first so typing never pushes it behind a deleted word. Removed blocks, type/attribute changes, notes, and frontmatter still use block-level widgets. Side-by-side serializes the reference column through `DOMSerializer` with `nestingAttrs` for lists/quotes, paired with a static `LIVE` / `DRAFT` `ReviewSideHeader` in `EditorSurfaceFrame`'s subheader slot. Each change has one `Discard`/`Apply` pill beside its first block. The stepper follows the selection head in a changed block; moving into unchanged prose leaves the current change alone. Keep old text in decorations so Undo and Loro see only the draft. A draft-only document can be inspected per change but applied or discarded only as a chapter.

Widget clicks and mousedown are delegated to `props.handleDOMEvents`, reading
current plugin state rather than closing over `config` or `row`. The inline
action pill (`.meridian-review-anchor`) is keyed only on its row id and
button visibility—never on paragraph words—so typing does not rebuild it.

Close when a press settles the document’s last change. If a read comes
back empty, wait for the draft’s pending-document list too. A fork can look
empty during sync. Stepping past either end crosses to the adjacent changed
chapter, landing on the preceding chapter's last change when stepping back.

## Compare with a text

Compare reuses the review widgets against a base with no shared history:
`parseBase` reads the text with the server's package codec (`mdxCodec`), and
`matchBase` gives each base block the ID of the document block it pairs with,
equal blocks first, then same-kind blocks between them. Every full rebuild
pairs again, so a block typed back to the base stops showing. Nothing records
splits, joins or moves: a split reads as an edit plus an added block. A base
parsed any other way would show unchanged text as restyled.

## Presses

Apply or Discard captures required room versions at submission, then waits
for acknowledgement, including local copies from before reload.
See [transport acknowledgement](../../../core/transport/.context/CONTEXT.md#acknowledgement).
Hold a lane for each named draft, including a Work-wide press and its Undo,
so a draft press can't run out of order. A Work press names the drafts the
writer saw; it doesn't send a snapshot of pending rows. The server settles
what's pending on the selected lists when it runs.

Project in-flight and just-settled presses from the account's durable command
journal, across tabs and reload. Keep affected rows hidden until a successful read after settlement (an older or
failed read cannot put rows back); paragraph presses hide the change, not its
document row, and counts use that same projection. A sidebar Changes notice
belongs to its initiating Space and counts Trash moves from replay, not
click-time rows.

## A Work's drafts

The sidebar and page can share draft rows but have different owners: a page
pick pins its own document. A chat's write target belongs to its lineage.
Creating a draft and pointing a chat at it share an ordered command lane
so the pointer can't arrive first. A Work-wide press considers every list
with changes in the named drafts, not only Trees currently cached or open.

## Account command lifetime

Command state outlives its editor, chat and Work surfaces. A press is an
editor Undo step for each open editor in scope; record it on press, not
after its answer. Notice Undo and editor Undo share the press, but dismissing
a notice doesn't remove the editor step. The notice is tab-local and not
restored after reload. Page notices follow a document and draft across panes;
they end when no visible host shows it, not when one component unmounts.
They never move the toolbar or manuscript. Opening the URL of a deleted or discarded document can show why it
was removed but doesn’t add another Undo.

Undo uses lists still eligible for that press and doesn’t reconstruct room history
older than the compaction cutoff. A partial result on a reply uses the card's existing Undo or Redo
surface. If an Apply's Undo withdraws an open chapter from Live, follow
the draft that now holds it in the same pane. See
[press states](state-machines.md) and [turn receipts](../../chat/.context/turn-edit-receipts.md).
