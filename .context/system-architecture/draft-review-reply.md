# Undo a model reply

The same card action takes back edits the reply made in Live, in drafts or in both.
Redo takes back that Undo.

- View: Request paths

```mermaid
flowchart LR
  reply-card["Reply card<br/><small>shows one Undo or Redo</small>"]:::client
  reply-press["press / unpress<br/><small>takes back a reply or its Undo</small>"]:::module
  reply-receipts["Reply receipts<br/><small>name text and tree effects</small>"]:::store
  reply-state["Turn receipt<br/><small>names the Undo still in force</small>"]:::store
  work-inverse["Work receipts<br/><small>reverse Work changes</small>"]:::module
  reply-card -->|"1. sends undo-reply or unpress"| reply-press
  reply-press -->|"2. takes back standing room edits and tree records"| reply-receipts
  reply-press -.->|"3. reverses Work effects"| work-inverse
  reply-press -->|"4. sets or clears command ID"| reply-state
  reply-state -->|"5. refreshes the control"| reply-card
  reply-press -->|"reports skipped Spaces"| reply-card
  %% at reply-card 0 0
  %% at reply-press 300 0
  %% at reply-receipts 610 0
  %% at reply-state 0 195
  %% at work-inverse 610 195
```

## reply-card

Shows the documents the reply edited, with one Undo control for the reply.

`TurnEditsReceipt` uses the same press history as Apply and Discard.
Redone edits return to the rooms the reply actually wrote. The server
receipt lets the card offer Redo after reload, without restoring the
tab's editor or sidebar history. The card renders the shared press
notice for skipped Spaces.

- Kind: client
- Paths: `apps/app/src/features/chat/TurnEditsReceipt.tsx`, `apps/app/src/features/draft-review/usePressCommands.ts`
- Machines: [A reply's Undo and Redo](../../apps/app/src/features/draft-review/.context/state-machines.md#a-replys-undo-and-redo)

## reply-press

Runs `press` with verdict `undo-reply` over the turn's recorded origins.

The text inverse takes back standing edits. Documents created by the reply
or already in Trash contribute no Live text parts. A list carrying Live
parts needs edit access; a draft-only list uses Discard access. The tree discards pending
records and takes back Live records. Before trashing a pending create, the press imports
its fork instead of undoing the reply’s text inside it. Work receipts take back Work changes
in the same command. Card Redo sends `unpress` for that command.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press.ts`, `apps/server/server/domains/collab/adapters/drizzle-reply-receipts.ts`
- Docs: [The press](../../apps/server/server/domains/collab/.context/press.md)

## reply-receipts

Hold per-room edits and the targets every inverse took back.

Apply, Discard, model Undo and reply Undo use the same text ledger.
Tree receipts name records in each list. The model's own Undo selects
from its edit stack; card Undo selects by the turn.

- Kind: store
- Paths: `packages/database/src/schema/document-edits.ts`
- Docs: [Reversal](../../apps/server/server/domains/collab/.context/reversal.md)

## reply-state

Identifies the Undo command Redo can take back.

The press sets the turn's command pointer with its edits, then `unpress`
clears it. Without the pointer, the chip uses the reply's receipts to
offer Undo where there is still something to take back.

- Kind: store
- Paths: `packages/database/src/schema/agent-threads.ts`, `apps/server/server/domains/collab/adapters/drizzle-reply-chip.ts`

## work-inverse

Takes back the reply's Work changes that still stand.

Redo replays only the Work steps the Undo took back.

- Kind: module
- Paths: `apps/server/server/lib/work-receipt-reversal.ts`
