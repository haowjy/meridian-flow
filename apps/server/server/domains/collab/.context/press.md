# The press

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [`press`, `unpress` and `saveLoadedForks`](../adapters/drizzle-press.ts)
- [list admission](../adapters/drizzle-press-plan.ts)
- [tree Apply](../adapters/drizzle-apply-tree.ts)
- [`discardTreeRecords`](../adapters/drizzle-work-tree-discard.ts)
- [reply parts and Undo pointer](../adapters/drizzle-reply-receipts.ts)
- [Work disposal](../adapters/drizzle-work-disposal.ts)

A press can span several tree lists. Apply needs edit access to each list.
Discard needs edit access to the draft origin and read access to the target. Skip ineligible lists and report them. Flush fork rooms held in memory
**before** planning a review press: a first write can be acknowledged before the
fork has a pending row in the database. A room save cannot join the press
transaction. See [Tree Apply](apply.md) for record selection.

### When the draft or its Spaces change

A press acts on pending changes when it runs, not what the tab last showed. An edit
that lands before it can be included; one that lands after stays pending. Apply stamps
Live removals with the text actually removed. An inaccessible or missing list is left
alone; Undo does not wait for an unfinished press. An acknowledged command replay returns
the stored result; a different body under the same command ID conflicts.

## Reply Undo and Redo

Undo uses the reply’s recorded edits, regardless of the chat’s current write target.
A list with any Live edits to undo needs edit access; a list with only draft edits
follows Discard access. Applied draft tree records stay in Live. Undo of an applied
fork edit can put the inverse in the draft for review without altering Live.
Skip Live text Undo for documents the reply created or that are already in Trash.
Reversing their create or delete leaves the text intact.

Redo takes back what the Undo actually did, not what the original reply tried to do.
A Redo of text is a writer edit; it doesn't resurrect the original on the model's
Undo stack. Live tree Redo does. The turn stores the command ID of the reply Undo
that Redo can reverse. Store it with the receipts and clear it on Redo even if an
inaccessible Space is skipped. Redo must not overwrite Work changes made after Undo.

## Discard, and what goes to Trash

Discard of a draft-created item sends the whole item to Trash. Fold its draft
text into the retained Live rooms, descendants included, in the same transaction
so Restore gets their text. Keep the Trash delete IDs in the result so taking back
Discard can find those exact placements. Reply Undo uses the same rule. Permanently
removing a Work settles its drafts without making Trash entries.

Undo reverses a new document's text import only when it withdraws the Live placement
and reopens the pending create. Keep the text if the writer trashed the applied
document or restored the discarded one. Late draft writes can
[reopen a Discard](../../../../../../packages/document-model/.context/state-machines.md#discarded-changes).

## Undo and Redo

Apply Undo reverses the Live import but keeps the draft's text pending again. Take back
a Work press newest draft first. Repeating Apply or Discard after Undo takes a
new command ID; reply Redo must name the stored Undo command.
