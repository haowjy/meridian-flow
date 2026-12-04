# The press

`press` applies or discards a review scope, or takes back one model reply.
`unpress` takes back a press. Both routes are scoped to a Space:
`POST /api/projects/:id/press` and `/press/undo`.

## What a press does

Apply and Discard take one change, document, draft or Work. A named list limits the
press to that Space. An unnamed change or document uses the document's own list;
a broad press considers the lists with pending changes in the named drafts. A Work
press names its drafts so the browser can queue it behind earlier presses on any
of them.

Apply, Discard, reply Undo and `unpress` each select their candidates. One
`admit` filters the lists and collects their write keys. Apply needs edit
access; Discard needs edit access to the draft's origin and a readable target
list. Ineligible lists
are skipped and reported in the result. Before planning a review press, the
server saves its loaded forks: an acknowledged room write may still be waiting
for its debounced save and otherwise have no pending row.

`applyBlocks` imports the chosen fork changes into Live and clears their fork
overrides. `discardBlocks` clears the overrides without writing Live, except that a
draft-created document going to Trash has its fork imported into Live first, so Trash
keeps its text. Both return
the edits they made separately for each room. `document_edits` holds the command
and `document_edit_parts` holds each room's edit and origin. Apply's fork part
also names the text to keep in the fork when the Live import is reversed.
`markFork` refreshes the fork's pending flag even if only Live was written.
See [discarded changes](../../../../../../packages/document-model/.context/state-machines.md#discarded-changes)
for how a late draft write can reopen a Discard.

Apply copies pending tree records into Live. Discard settles pending tree
records in the draft. Tree effects use the command name, with a draft suffix
when the command acts in several drafts. The tree list already records what
each command did; there is no second Apply index.

### When the draft or its Spaces change

A press acts on the pending changes when it runs, not on what the tab last
listed. A model edit just before an Apply can be included. One arriving after
it stays pending. Apply stamps Live removals with the text they actually remove.

The server does not replan if a list, permission or draft changes between
planning and writing. A missing or inaccessible list is left alone. Undo
does not wait for a press still in flight. Replaying an acknowledged command
returns its stored outcome; a different body under the same command ID conflicts.

## Reply Undo and Redo

The card sends `undo-reply` with the chat and turn, not a draft or the current
write mode. It takes back the reply's standing parts in Live and every draft
it wrote, along with its tree and Work changes. Tree records still pending are
discarded; Live records are taken back by `takeBackAll`. For a pending create headed to
Trash, the press lands the whole fork rather than undoing only what the reply wrote. The card and the
press select the same Live text parts: a document the reply created or a
document already in Trash contributes none. The tree step can still take
back a creation as a whole, with the text intact in Trash. A list with any
Live part needs edit access; a list with only draft parts needs the same
access as Discard. The card names skipped Spaces even if nothing changed.
Already-applied draft tree records stay in Live. An applied fork edit
can become a pending inverse in the fork without changing the manuscript.

Text Undo commits the inverse and records the exact parts it targeted. The
model's Undo and Revert see those targets and do not take back the same
original write twice. Card Redo calls `unpress`; it takes back the Undo's
own text and Live tree receipts, reopens its pending records, and redoes
the Work changes the Undo made. The text Redo is a writer's edit tagged to
the reply so the card can take it back again; it does not put the original
write back on the model's stack: `effectiveActionIndex` still counts the
writer's Undo target. Live tree Redo does put a tree step back on the model's
stack.

`turns.reply_undo_command_id` names the effective reply Undo for the card,
including replies that changed only tree records or Works. It is a pointer,
not an edit ledger. Undo sets it in the same transaction as the receipts;
Redo clears it. A reload reads it without inspecting command-result JSON.
When the press expires, the command foreign key clears the pointer.

Normal operation is one Undo followed by one Redo. If a room is compacted,
a draft purged, a mount detached, or a new write lands during planning, some
of the operation can no longer run or may not have been selected. A second
tab may display a stale offer until its next read. No retry tries to recover
the old selection. Redo does not replay Work changes against a new Work
history; it is for the state immediately after Undo. If a Space loses edit
access between Undo and Redo, Redo skips that Space but clears the pointer;
the card does not keep a Redo for the skipped parts.

## Discard, and what goes to Trash

Discard of a draft-created document or folder puts the whole item and its
text in Trash. The tree's discard returns the documents it sent to Trash,
including descendants. The press then imports those forks with `applyBlocks`
in the same transaction. Reply Undo uses the same rule.

Undo of either Apply or Discard only reverses a new document's text import
when it withdraws the Live placement and reopens the pending create. If
the writer trashed the applied document or restored the discarded one,
Undo keeps the imported text. A Work purge discards without creating Trash entries.

## Undo and Redo

`unpress` reads the command's still-standing parts from `document_edits` and
uses `undoInRooms` / `undoEdits` for every verdict. It takes back a Work press
newest draft first. For Apply it reverses Live first, then forwards that
inverse into the fork while retaining the draft's text as pending again.
Discard of ordinary edits has only a fork part. A create sent to Trash has
paired import receipts, like Apply. The tree reads what the same command did:
discarded records reopen; a Live copy is taken back. For reply Redo the
original Undo's Live inverses are themselves Live records to take back.

An Apply or Discard's Undo is session-only; the result notice where it was
pressed and the editor's Ctrl+Z share the same entry. The sidebar's Ctrl+Z holds only
the writer's own tree edits. Editor Redo presses again. The card offers Redo from
the stored reply pointer, even after reload. See the [browser state machine](../../../../../app/src/features/draft-review/.context/state-machines.md).
