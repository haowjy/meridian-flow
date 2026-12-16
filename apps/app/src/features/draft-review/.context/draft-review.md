# Draft review runtime

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

A document in Draft binds a fork even before that draft has edited it.
A draft-only chapter forks over empty Live; see the
[editor session contract](../../../core/editor/.context/CONTEXT.md) and
[Draft Review](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/draft-review.md).

## Review changes

Main's address is its review state. The side has no address and keeps the
same target and focused change in its slot. Open can push a review entry;
Close and Escape go Back only if the entry belongs to that review, otherwise
replace. Stepper and target changes replace, so Back doesn't visit every
change. An inner menu, dialog or field gets Escape before the review.

The formatting toolbar stays intact in Review mode: `[<target> ⌄ ←]` expands directly left of the version chip while the version chip, `Review N` / `Done` toggle, and comments/references toggles stay anchored at the same horizontal position. Stepper, inline/side-by-side toggle, and whole-file actions float in a bottom-center review dock (`EditorSurfaceFrame`'s bottom overlay stack) so transient notices stack cleanly above it. A pane too narrow for split view offers Inline without closing a neighboring
panel; layout and side-by-side column order (`meridian:review-side-swapped`) are device preferences, not addresses. Inline mode draws deleted word runs as non-editable `Decoration.widget` spans at the exact draft character offset inside edited textblocks whose type and attributes are unchanged, falling back to block-level reference widgets for removed blocks, any type or attribute change (heading level, list, quote, alignment), notes, and frontmatter. Side-by-side serializes the reference column through ProseMirror `DOMSerializer` so headings, marks, and links match the draft column 1:1; list and quote drawing comes from the reference's own sibling runs (`nestingAttrs`), as the editor draws them, with a sticky header that swaps column order via CSS Grid. Keep old text in
decorations so Undo and the binding see only the draft; step count and margin
rows use the same change groups. A draft-only document can be inspected per
change but applied or discarded only as a chapter.

ProseMirror reuses a widget's click handlers along with its DOM. Its key
must include the comparison target and actions as well as drawn content,
or a widget reused against another draft can still press Live. **Take** copies a paragraph from another draft into the current draft. It uses
the source block and draft IDs ([`takenBlockId`](../../../core/editor/extensions/review-changes/review-rows.ts)),
not text equality: a
repeat Take shouldn't duplicate a block and applying both drafts shouldn't
merge their text into the same block. Comparing with another file is read-only.

Close when a press settles the document’s last change. If a read comes
back empty, wait for the draft’s pending-document list too. A fork can look empty during sync. Step across chapters only
against Live, landing on the preceding chapter's last change when stepping
back across its boundary.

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
