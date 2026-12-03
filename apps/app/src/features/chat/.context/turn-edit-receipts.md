# Turn edit receipts

This page defines the chat contract for turn-edit records and reversal.

The per-turn receipt is a quiet, default-collapsed record for live and pending draft
document edits, moves and deletes. Its header counts documents and never names one;
document names belong to the expanded rows, which navigate. It always reads "Changed N
documents" (or "N folders"), whatever the drafted documents' outcome: the Changes bar, the
Undo cell and where a row opens already show it. A row opens the draft while the draft still
holds its file. Otherwise it follows the live document's address through the same door as the
other document names in chat. Opening there does not change the shell's Live/Draft choice;
that choice decides which room the editor paints. Rows carry no state word. The receipt's `drafts` map (one word per drafted document, text and tree halves
folded into the less settled one) is re-read when the files this chat's draft changes do
(`useDraftDock`) and when the writer edits an open document (`useRefreshTurnCardsOnEdit`,
debounced; only the cards whose lineage names that document), so the Undo goes within a moment
of the text it depends on changing.
Expanding shows one row per changed file in each view, with no per-action detail,
Before/After excerpts or word totals. The header counts those rows. A turn with
folder changes but no file rows lists the changed folders instead.

`AssistantTurn` combines server-owned facts: full turn lineage supplies the count
and the rows, and the durable receipt supplies whole-turn Undo authority. Both
direct and draft lineage may produce the same receipt. The receipt is a record of
what the reply wrote: it counts every document the reply wrote to, live or draft,
edited or created, as soon as the reply finishes. Apply and Discard never create
or change it, and Undo never erases its turn-owned record. Pending draft lineage
shows the same card before and after Apply; only its words change.

A document the reply created in a draft counts at once, and pending draft rows
name the edited files.

A row's `scope` is where the turn wrote it: `draft` (with the draft) for a Draft chat's write, in
its fork or in a document only the draft holds, read from the write's own receipt. Its `block` is
the first block the turn's first write there changed, where the row opens the document (Review
changes at the turn's edit, for a draft). The receipt's `restore` lists the drafts whose `Undo`
the card offers, one press each in that draft's lane; a draft whose history was cut below
the turn's start is left out, as is one whose changes were all discarded (server [press](../../../../../server/server/domains/collab/.context/press.md)).
Its `restored` names the restore in force in each draft (its press id), so every tab and a
reload show the same `Undone in draft` and `Redo`.

What the turn did in a draft, its text and its tree changes (renames, moves, deletes,
creates), is the turn's restore, labelled `Undo`. The live Undo (`reverse_turn`)
takes back the turn's live writes, live tree changes and Work receipts. When a Draft reply
also edited the Live account folders (`~/.mars/` or `~/.meridian/`), that Undo also restores the reply's pending draft changes, in
one command. Otherwise a reply that wrote in both shows both actions. A tree row taken by
either kind of draft restore reads `Undone` (`TurnDraftState`). “Restore” is the name in the code
and on the wire (`verdict: "restore"`); “Undo” is the label.

Each Undo uses the same cell (`UndoCell`). When the draft Undo is in force, the cell says
`Undone in draft`: Live may still hold the reply's words if they were applied earlier.
`Redo` takes back that Undo in the draft; it does not Apply anything to Live. The cell says
`Undoing…` or `Redoing…` while the corresponding command is out. Its width holds through every
state, including the status and `Redoing…` together.

The restore (`TurnRestoreSlot`) is a press like Apply and Discard (`usePressCommands.restoreTurn`):
each editor open on the turn's documents in that draft gets its Ctrl+Z step and the sidebar its
step. The card is its notice; partial results also report skipped Spaces. Its
state is the owner's, never the slot's (`DraftCommandOwner.restore`, by turn and draft): sent, or in
force with its one `PressEntry`, so collapsing the card or switching chats loses nothing, and a
second press of the same turn and draft is not sent while one is out or in force. The card's read
reconciles it (`syncRestore`): a press the read names that this tab doesn't hold (another tab's, or
one from before a reload) is taken on with the card's Redo alone, since its Ctrl+Z and sidebar steps
belonged to that tab; one the read says ended elsewhere ends here with its steps. A read from before
the entry last changed in this tab is out of date and ignored; a press or its Undo reads the card
again, dropping a read already out, so the next one is current. With one draft the slot sits in the
header; a turn that wrote in several drafts lists each draft's rows under its name, the slot beside
it. The chat's cards share one set of press commands and one read of the Work's drafts
(`TurnCardDraftsProvider`, in `TurnList`).

The receipt reads server lineage, never tool results. A binary copy (an upload
such as a PDF, copied at once with no write handle) leaves no journal row, so it
is not counted as an edit and offers no Undo. Undoing a text copy reverses it like any create (a tree entry
plus its initial text; see the collab `reversal.md`), and the receipt shows it as undone.

Tree receipts identify the files a turn moved, copied or deleted. The current tree in
that view supplies each file’s address and whether it is still there. A copy names the new
file, not its source. A file that is gone shows its last path with “(deleted)” and is not
a door: that address can belong to another file now. Owners are named by the Work name or chat title,
not by handle. The live Undo calls the turn-scoped reverse endpoint. It has no Redo: to put those changes
back, the writer asks the model to write them again. The card has one slot in its
header with a fixed width: Undo (`control: "undo"`) while a press would take something back,
"Undoing…" while it runs, "Undone" once the card's Undo ran and nothing is left for it
(`undone`), else empty, so a change of state moves nothing under the pointer. A press sends one
command and says nothing: no sentence for
a held owner (a closed, archived or Trashed Work or chat): the Undo is simply absent until the
owner reopens. Only a press that failed, or never got an answer, shows a message: the floating
pill toast (`notifyFailure` with `brief`). An old tab that still sends `direction: "redo"` to
`POST /api/threads/:threadId/context/reverse` gets HTTP 200 with status `expired`.

A reply's write rows say where its writes are now: pending in the
Work's document drafts, or live. Draft and live writes remain one atomic command. The card takes back
only this reply's own changes, applied ones included, and sends nothing else: the server takes back each of the
reply's writes in the room it was written in (Live or the draft's fork), whatever was written
since: it deletes what still stands of the write's characters
and puts back what it deleted, so the writer's words stay. The card never takes back a whole
Apply; a Changes row's Undo and Ctrl+Z do. Undo is offered while the turn's writes stand: not
taken back, and still in the history (a write older than the history cutoff can't go back, and
the answer is `partial` or `expired`). The receipt immediately shows Undoing while the command runs;
the Live room publishes the edit after durable commit and a failure shows as a brief pill.
The rule is the one Undo rule (`takeBack`), the one a press's Undo uses
(server [reversal](../../../../../server/server/domains/collab/.context/reversal.md)). The word "Undone" counts only the writer's own Undo, text and
tree alike: an undo the model made in the reply is part of what the reply did, so the card
offers Undo for what still stands. A Discard takes the draft's pending changes out as one
appended update in the same room; it is not receipt Undo, and the draft stays open. Only a purge
of its Work retires a draft's identity. Dependency and archived-Work guards still apply.

The card is a record, not a draft control panel. Draft Review/Apply/Discard
remain in the composer-attached `DraftDock`, the sidebar's Changes and the document's Review changes.

Work mutation rows consume the shared structured receipt contract. The server
supplies operation, identity, before/after facts, and a typed inverse; this
surface maps those facts through the active Lingui catalog. Idempotent receipts
do not claim a change. The chip's `state` covers the Work part too: a reply that made a Work
offers Undo while that Work still stands as the reply left it, whatever its documents did.

## Reveal staging

A reveal target names a thread or a turn — never a partial path.
It is handed down one stage at a time, and the surface holding a stage reports
`landed` or `unavailable` once its own data settles:

| Stage | Owner | Lands | Reports unavailable when |
|---|---|---|---|
| thread | project shell (`useConversationRevealRouting`) | points the current screen's chat surface at the thread | never — a shell cannot fail to aim a surface |
| turn | transcript (`useTurnRevealLanding`) | centers the turn's row, waiting for a parked viewport to be measured | settled history holds no such turn |

A turn target may also name a `toolCallId`, as a Changes row's chat link does.
After the turn lands, the transcript scrolls to that tool's row and flashes it
(`block-reveal-flash`). A row inside a closed process fold is never opened for
the reveal: the fold's header takes the scroll and the flash, and the turn stays
the landing when neither is found. The landing also releases follow so a
transcript that has just mounted does not pin back to the live edge.

An unavailable stage ends the request where its parent left the writer: a
turn that never arrives still leaves them in the thread. Nothing copies the pending request into
component state — display without the lifecycle is what let a request outlive
everything that could complete it. A stage deadline in the controller is only a
backstop for the case no surface can report: a stage whose surface never mounts.

## A reply the run ended early

A stopped reply keeps the words streamed before Stop and ends with one plain line
(`TurnStoppedLine`): "Stopped." and, when calls never ran, "Stopped. Didn't run: create
Scene C." A call the run ended before it settled carries a result code, and its row reads as done, not
failed, titled by what it was going to do (`EndedCallTitle`, for every tool). The code says what
is known. `TOOL_NOT_RUN_CODE` (the server stores it for a document command; `viewAssistantTurn`
gives it to a call whose input never finished streaming) means it never ran: "Didn't run: …".
`TOOL_STOPPED_CODE` (only `viewAssistantTurn` makes it) is a call that was sent and has no result.
A connection call or a script may have run, so the row reads "Stopped: …" and claims nothing more.
`viewAssistantTurn` reads every unanswered call of an `error` or `cancelled` turn one of these
ways. The model's own record of such a call is the request-time stub,
which lists what a connection call sent ([recovery](../../../../../server/server/domains/runtime/.context/recovery.md)).
Edits that landed stay landed and keep their receipt. A crashed reply keeps its failure card
and adds the "Didn't run" line when calls never ran.

The dock's Apply and Discard stay locked while a round runs. A mid-round Discard of a
document the reply created would send the model "File not found"; the lock lifts when the
server settles an agent write to a discarded draft with `returned`.
