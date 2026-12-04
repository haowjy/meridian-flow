# Draft review runtime

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [review lifetime](../DraftReviewProvider.tsx)
- [review toolbar](../ReviewBar.tsx)
- [review widgets](../../../core/editor/extensions/review-changes/ReviewChangesExtension.ts)
- [change navigation](../ReviewStepper.tsx)
- [press and Undo](../usePressCommands.ts)
- [account command journal](../../../client/draft-commands/draft-command-owner.ts)
- [Changes list and notice](../../project/shell/sidebar/ChangesSource.tsx)
- [page notice](../PageNotice.tsx)

A document in Draft binds a fork even before that draft has edited it.
A draft-only chapter forks over empty Live; see the
[editor session contract](../../../core/editor/.context/CONTEXT.md).

## Review changes

Main's address is its review state. The side has no address and keeps the
same target and focused change in its slot. Open can push a review entry;
Close and Escape go Back only if the entry belongs to that review, otherwise
replace. Stepper and target changes replace, so Back doesn't visit every
change. An inner menu, dialog or field gets Escape before the review.

Review controls replace the formatting toolbar to preserve writing space.
Keep the review exit where the entry control was. A pane too narrow for the
split view offers Inline without closing a neighboring panel; layout is a
device preference, not an address. Keep old text in decorations so Undo and
the binding see only the draft. The step count and margin rows use the same
change groups. A draft-only document can be inspected per change but can
only be applied or discarded as a chapter.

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

Project in-flight and just-settled presses from the account’s durable command
journal, across tabs and reload. Keep affected rows hidden until the on-screen
lists successfully read after settlement; an older or failed read cannot put rows
back. Paragraph presses hide the change, not its document row. Counts use
that same projection. A notice in the sidebar’s Changes list belongs to its initiating Space and
counts Trash moves from replay, not click-time rows.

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
