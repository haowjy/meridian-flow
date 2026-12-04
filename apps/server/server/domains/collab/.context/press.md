# The press

A press settles review changes or takes back a reply. It can span lists. Apply needs edit
access to each list; Discard needs edit access to the draft origin and read access to the
target. Skip ineligible lists and report them. Flush loaded forks **before** planning a
review press: a first write can be acked but not yet have a pending fork row. A save
cannot join the press transaction. See [Tree Apply](apply.md) for record selection.

### When the draft or its Spaces change

A press acts on pending changes when it runs, not what the tab last showed. An edit
that lands before it can be included; one that lands after stays pending. Apply stamps
Live removals with the text actually removed. An inaccessible or missing list is left
alone; Undo does not wait for an unfinished press. An acknowledged command replay returns
the stored result; a different body under the same command ID conflicts.

## Reply Undo and Redo

Undo targets the chat's turn receipts across the rooms and lists it wrote, not the
chat's current mode. A list with a Live part needs edit access; one with draft parts
only follows Discard access. Applied draft tree records stay in Live. An applied fork
edit can become a pending inverse without altering Live. A document the reply created
or one already in Trash contributes no Live text part: taking its create or delete
back leaves its text intact.

Redo takes back what the Undo actually did, not what the original reply tried to do.
A Redo of text is a writer edit; it doesn't resurrect the original on the model's
Undo stack. Live tree Redo does. The reply Undo pointer commits with the receipts;
it is not a ledger. Redo clears it even if an inaccessible Space is skipped. Do not
replay Work changes against a new Work history; Redo is for the state after Undo.

## Discard, and what goes to Trash

Discard of a draft-created item sends the whole item to Trash. Import the forks of
all its documents, descendants included, in the same transaction so Restore gets
their text. Reply Undo uses the same rule. Work purge does not make Trash entries.

Undo reverses a new document's text import only when it withdraws the Live placement
and reopens the pending create. Keep the text if the writer trashed the applied
document or restored the discarded one. Late draft writes can
[reopen a Discard](../../../../../../packages/document-model/.context/state-machines.md#discarded-changes).

## Undo and Redo

Apply Undo reverses the Live import but keeps the draft's text pending again. Take back
a Work press newest draft first. Apply and Discard Undo are session-only; the result
notice and editor Ctrl+Z share the entry. Sidebar Ctrl+Z is for the writer's tree edits.
Editor Redo presses again; reply card Redo follows the persisted pointer even after reload.
See the [browser state machine](../../../../../app/src/features/draft-review/.context/state-machines.md).
