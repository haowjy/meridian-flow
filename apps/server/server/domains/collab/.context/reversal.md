# Collab — reversal contracts

Apply, Discard, reply Undo and the model's Undo and Revert share the stored
edit format and the document model's take-back rule. An inverse appends
another receipt; it does not rewrite the original. The writer's unified
command and its tree and Work effects are described in [the press](press.md).

## An AI edit is a Loro edit

A `document_edits` row names the write; each `document_edit_parts` part
names its origin room and carries its Loro edit and any targets it took
back. Reverse the newest edit first, using `undoInRooms`: remove what
survives of the write and put back what it deleted, instead of restoring
a room to its old version. Later typing stays. A part whose required
history the room no longer holds cannot go back.

The model's Undo pops its own effective stack. Revert targets a named
edit and records its inverse as another edit. `effectiveActionIndex`
uses inverse targets to keep a model write that a writer already took
back off the model stack. Press parts are not model writes. See
[model edits](model-edits.md) for the model's result and attribution.

## Commands and policy

The model enters the edit admission seam for the affected documents.
A reply card targets the turn's receipts, not the chat's current write
mode or the writer's selected document. It sends one `undo-reply` press.
Card Redo sends `unpress` for that press, not a new model write.

## Tree changes

Pending tree records are discarded; Live records are taken back in the
tree list. Creation is a whole item: its text stays with it in Trash.
Reply Redo takes back the recorded Live inverses and reopens the draft
records discarded by the reply Undo.

The model's `undo` reads the same fate (`runTreeUndo`):
`taken` answers `reversed` and records the empty reversal, a receipt that stayed answers
`cant_undo_changed`, the card's skip, or `purged` when what it touched is gone (the card's `purged` too). A reply that touched both the active Space
and the Personal Space locks both lists; nothing moves between them, so each receipt goes back in
its own list. A reply that only changed the tree has a card: its documents are listed from the
turn's tree receipts too (`readTurnTreeTargets`), its folders as well (`readTurnFolderTargets`:
a folder has no document, so the item carries the node id with `folder: true` and no door), and
the receipt chip counts the tree steps. Every row's words come from the turn's write receipts:
its line (moved, copied, deleted, a folder's too) from each node's `before_at` and `after_at`, a
folder's name where the change left it (a clash's " (2)" included), the rows in the file tree's
order (by section, then rank and id at each level of the view that shows the row: `placesOf`; a
folder row at its address there now), and the same
words after the card's Undo (a change leaves the card only when the newest reversal in its chain
is the model's own undo). A drafted change says each half: `drafts` the text, from the turn's
parts, and `trees` the tree, from `draftedFates` in `@meridian/project-tree` over the receipt's
records (it follows a restored Discard's copies, and a record a later change landed over reads
`replaced`); per node, pending, else applied, else undone (a turn restore or combined Undo took it),
else discarded. The card's label and row word read both. Its edit grants are the documents' own, a live restore its own grant.
A turn's text on a document the same turn deleted is not a card target while the document is in
Trash: the card's Undo restores the document, and a second Undo takes the text. The model's tree call
keeps a receipt (`tree_edit_receipts`: the record ids, the Work's draft) and one
`tree_edit_receipt_nodes` row for every node it changed, each with a write ordinal reserved on
that node's counter (`agent_edit_wid_counters`), the sequence the node's text edits take. The
`e<N>` the model is given is the ordinal on the receipt's subject.

A node has one history per chat: this agent's own tree receipts and text edits (the writer's typing never drops an edit from it: an Undo always runs), ordered by that ordinal,
with what was undone left out (`TreeHistory.historyOf`: the receipts that took a step and were
not reversed, and the ordinals the text engine's
own stack gives, `modelStack`). Model `undo` takes the newest `count` of them across both kinds,
and `revert` the receipt
the handle names. Tree records go back through the package's `takeBackAll`, which finds the live
copy of an applied or restored change by `carries`, and takes back only what the receipt did:
what others put in a folder it made stands and keeps it standing. The records an Undo makes name
what they take back (`undoes`), including Undo receipts. A model `move` between the active Space and the Personal Space
is a copy into the other list: its receipt is the copy's `create`, and its Undo deletes the copy.
A model `undo` that takes tree and text steps together is one command (the tree receipts
first, then the text engine's), so a refusal of the text half takes the tree half back with it.
The receipts carry the command's id (`tree_edit_receipts.command_id`), as the text receipts do,
and Undo counts by it: the steps of one command (a create with content is a node and its text)
are one step, taken together; `revert` names a handle and takes that receipt only.

Every text inverse (model undo and revert, and the card) is one ordered
stream of text steps (`domain/inverse-stream.ts`): each selected original edit is one step,
with its action and its place on the history axis, taken back on the text the steps
before it leave (`takeOut` in the planner, one copy per room). A model count-N Undo records N separate
actions. The commit runs the steps in planned order (the card merges documents newest first).
A document removed at capture plans no live text (`document_deleted`). The commit holds the document and tree owners' write keys.
