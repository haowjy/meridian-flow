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

A row's `scope` is where the turn wrote it, not the current write mode. Its `block`
opens the first changed block; a draft row opens Review changes while the draft
still holds the file. A rename or placement change uses the current tree address.
A deleted item shows its last path and does not open it.

The header has one `UndoCell` for the reply. Undo takes back the reply's Live and
draft text, its tree changes, and its Work changes in one command. Text that the
writer applied from a draft stays in Live; its fork can show a pending inverse.
A binary copy with no edit receipt is not counted as a model edit.

`TurnReceiptChip.redo` names the reply Undo still in force. The card shows
“Undone” and “Redo” from that read, including after a reload. Redo calls the
same `PressEntry.undo()` used by editor Ctrl+Z and sidebar Undo in the originating
tab, or uses the command ID alone if the browser has no entry. Reload does not
restore editor or sidebar history. The control shows Undoing or Redoing while
the send is pending. A completed command refreshes the card. If any Space
was skipped, the shared press notice on that card says why.

The card is a record, not a draft control panel. Apply and Discard are still
in the composer strip, the sidebar's Changes and the document review page.
Undoing a reply is distinct from Undo of the writer's Apply or Discard.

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
