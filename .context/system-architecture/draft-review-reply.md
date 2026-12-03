# Undo a model reply

The reply card has three ways to take back a turn: restore one draft, reverse Live edits, or reverse both when a Draft reply also edited account folders. The control says Undo in all three cases, but only a per-draft restore can be redone.

- View: Request paths

```mermaid
flowchart LR
  reply-card["Reply card<br/><small>offers Undo from receipt state</small>"]:::client
  restore["Restore press<br/><small>undoes one draft with Redo</small>"]:::module
  reverse-turn["reverse_turn<br/><small>reverses Live edits without Redo</small>"]:::module
  combined["Combined reply Undo<br/><small>adds a draft restore to Live Undo</small>"]:::module
  live-inverse["Live reversal<br/><small>takes back Live receipts</small>"]:::module
  draft-inverse["Draft reversal<br/><small>takes back draft receipts</small>"]:::module
  work-inverse["Work reversal<br/><small>takes back Work changes</small>"]:::module
  reply-receipts["Reply receipts<br/><small>locate the turn's edits</small>"]:::store
  reply-card -->|"1. requests Live or mixed Undo"| reverse-turn
  reverse-turn -.->|"2. calls the Live inverse"| live-inverse
  reverse-turn -.->|"3. calls back into press"| combined
  combined -->|"4. restores each affected draft"| draft-inverse
  reverse-turn -.->|"5. runs the Work callback"| work-inverse
  reply-card -->|"Undo in one draft"| restore
  restore -->|"restores one draft"| draft-inverse
  draft-inverse -->|"reads edits, records undo parts"| reply-receipts
  live-inverse -->|"reads edits, records inverse receipts"| reply-receipts
  %% at reply-card 0 0
  %% at reverse-turn 0 165
  %% at restore 310 0
  %% at combined 310 165
  %% at work-inverse 0 340
  %% at live-inverse 310 340
  %% at draft-inverse 615 165
  %% at reply-receipts 615 340
```

## reply-card

Shows which documents the turn changed and which Undo is available.

`TurnEditsReceipt` sends Live Undo through `useReverseTurnMutation` with local pending state. For draft restores `TurnRestoreSlot` uses the shared press history. When a Draft reply edited account folders and the card offers `reverse_turn`, it suppresses the separate draft Undo offers.

- Kind: client
- Paths: `apps/app/src/features/chat/TurnEditsReceipt.tsx`, `apps/app/src/features/chat/TurnRestore.tsx`, `apps/app/src/client/query/useReverseMutation.ts`

## restore

Runs `press` with verdict `restore` for one turn in one draft.

It takes back the turn's text in that draft and discards the turn's pending tree changes on readable lists. Live stays as it is. A fork edit already applied to Live can become a pending inverse in the fork; a draft-created document that was already applied is left alone. A creation still pending can go to Trash.

The receipt names the restore press still in force, even after reload. Card Redo sends `unpress` for that restore: it reverses the restore's own text parts and restores its discarded tree records. Ctrl+Z and sidebar Undo can do the same in the original tab.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press.ts`, `apps/server/server/domains/collab/adapters/drizzle-turn-restore.ts`
- Machines: [A turn's restore on its card](../../apps/app/src/features/draft-review/.context/state-machines.md#a-turns-restore-on-its-card)

## reverse-turn

Runs a turn reversal, not a press.

The route uses `reverseTurnCard`, which calls `reverseThreadContext` with a Work-reversal callback. The service settles the Live reversal, checks whether to include the draft reversal, and runs the Work callback. It persists a `reverse_turn` outcome. There is no `unpress` or Redo for it; to get the edits back, ask the model to write them again.

- Kind: module
- Paths: `apps/server/server/routes/api/threads/[threadId]/context/reverse.post.ts`, `apps/server/server/domains/collab/domain/turn-reversal-service.ts`

## combined

Reuses draft restore inside the `reverse_turn` command.

If the turn touched account folders, `reverseTurnDrafts` restores its edits in the drafts it touched. This runs after the Live inverse unless that inverse was denied. It uses the same draft reversal as the restore press but records no separate restore press to unpress. The same Undo label therefore leads to a reversible press, a Live-only reversal or a mixed reversal.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press.ts`

## live-inverse

Plans the eligible Live text and tree receipts, then takes them back.

The plan uses recorded origins, not the chat's current destination. Text inversion removes what remains of the edit and restores what it deleted while preserving later typing. Expired parts can no longer go back. Tree Undo reverses receipts with `takeBackAll`; a creation is taken back as a whole, not by separately reversing its text.

- Kind: module
- Paths: `apps/server/server/domains/collab/domain/turn-inverse-service.ts`, `apps/server/server/domains/collab/adapters/drizzle-turn-inverse.ts`, `apps/server/server/domains/collab/adapters/drizzle-turn-tree-inverse.ts`, `packages/agent-edit/src/undo-in-rooms.ts`
- Docs: [reversal](../../apps/server/server/domains/collab/.context/reversal.md)

## draft-inverse

Uses the turn's parts in each draft and discards the turn's pending tree records.

`restorePlan` finds parts not already taken back. `takeBack` uses `undoInRooms` in the fork or the Live room of a document only the draft holds. It writes an inverse receipt naming the original parts. If the tree reversal removes a pending creation, its text does not need a separate reversal.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press.ts`, `apps/server/server/domains/collab/adapters/drizzle-turn-restore.ts`, `packages/agent-edit/src/undo-in-rooms.ts`

## work-inverse

Checks the Work state against the reply's receipt before reversing it.

A Work already back where it started counts as taken back; a Work still where the turn left it can be reversed; a Work that changed since then stays as is. The Work result is combined with the document and tree outcomes.

- Kind: module
- Paths: `apps/server/server/lib/work-receipt-reversal.ts`

## reply-receipts

Identify what the model wrote, where it wrote it and what later Undos took back.

`document_edits` and `document_edit_parts` hold the Loro edit, its delta and its origin; `tree_edit_receipts` identify the turn's tree records. The model's own Undo uses the same receipts but selects from its chat's edit stack for one document, newest command first. Model Revert targets a named edit instead. Apply and Discard use [different press records](draft-review-press.md#press-records).

- Kind: store
- Paths: `packages/database/src/schema/document-edits.ts`
- Docs: [model edits](../../apps/server/server/domains/collab/.context/model-edits.md)
