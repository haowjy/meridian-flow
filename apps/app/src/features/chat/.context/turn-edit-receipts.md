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

Apply and Discard are draft controls, not receipt actions: the receipt records
what the reply wrote (with one whole-reply Undo), while Apply and Discard manage
pending draft changes.

## Reveal staging

A reveal target names a thread or a turn (optionally a `toolCallId`), never a
partial path. Each reveal stage reports `landed` or `unavailable` from its own
settled data, and no component copies the pending request into state. A row
inside a closed process fold is never opened for reveal (scroll and flash the
fold header instead), and landing releases follow-scroll. An unavailable turn
leaves the writer in the thread; a stage deadline is only a backstop for a
surface that never mounts.

## A reply the run ended early

A stopped reply keeps streamed text and ends with one plain line naming calls
that never ran. A call with no result reads "Didn't run" only if it never ran
(server-stored not-run code or incomplete streamed input); a sent call claims
only "Stopped" because a connection call or script may have run
([recovery](../../../../../server/server/domains/runtime/.context/recovery.md)).
Edits that landed keep their receipt. A crashed reply keeps its failure card and
adds the "Didn't run" line when calls never ran.

The dock's Apply and Discard stay locked while a round runs. A mid-round Discard of a
document the reply created would send the model "File not found"; the lock lifts when the
server settles an agent write to a discarded draft with `returned`.
