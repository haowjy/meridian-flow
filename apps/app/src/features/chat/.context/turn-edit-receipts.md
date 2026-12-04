# Turn edit receipts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [receipt rows and Undo](../TurnEditsReceipt.tsx)
- [receipt reveal](../AssistantTurn.tsx)
- [reply press](../../draft-review/usePressCommands.ts)

Receipt lineage counts the documents the turn wrote, live or draft, not just
the ones applied later. Undo needs the durable receipt, not a count, the current
chat mode, or a document session. Apply, Discard and Undo don't rewrite the
historical record. A binary copy with no edit receipt doesn't count.

One row per file names the scope where the turn wrote and opens the first changed
block at its current address. Open Review while the draft holds the file; otherwise
follow the live document without switching the shell's Live/Draft choice. A
deleted item shows its last path and doesn't navigate. Changes to a dependent
open document or draft must refresh Undo availability on its anchored card.

One turn Undo reverses Live and draft text, tree and Work writes. Text already
applied to Live stays there; the fork may show a pending inverse. Redo comes from
the durable Undo ID, including after reload; reload doesn't reconstruct editor
history. Show a skipped Space on the card with the shared press notice.

Apply and Discard are draft controls, not receipt actions. Their Undo is distinct
from the AI's turn Undo.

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
