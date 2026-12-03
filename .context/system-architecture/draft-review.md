# Drafts: Apply, Discard, Undo

In Draft mode, the model works on a copy of the manuscript. The writer can put those changes into Live, discard them, or take back that decision. Undo on a model reply is a different action: it targets what that reply wrote, not the writer's Apply or Discard.

- View: Request path

```mermaid
flowchart LR
  model["AI<br/><small>writes in Draft mode</small>"]:::context
  draft["Draft<br/><small>holds edits for review</small>"]:::store
  writer["Writer<br/><small>reviews and decides</small>"]:::person
  review["Review controls<br/><small>send Apply, Discard or Undo</small>"]:::group
  press["Press command<br/><small>settles a review decision</small>"]:::group
  live["Live<br/><small>holds the manuscript</small>"]:::store
  undo["Undo ledgers<br/><small>record what changed</small>"]:::store
  reply["Reply card<br/><small>takes back a model reply</small>"]:::group
  model -->|"1. writes edits"| draft
  draft -->|"2. shows pending changes"| writer
  writer -->|"3. chooses Apply or Discard"| review
  review -->|"4. sends press"| press
  press -->|"5. Apply changes Live"| live
  press -->|"6. saves the Undo record"| undo
  review -->|"7. Undo sends unpress"| press
  press -->|"Discard clears changes"| draft
  writer -->|"can undo the reply instead"| reply
  %% at model 0 0
  %% at draft 305 0
  %% at writer 600 0
  %% at review 600 165
  %% at press 305 165
  %% at live 0 165
  %% at undo 305 330
  %% at reply 600 330
```

## model

Writes text and tree changes under the chat's write grant.

The write mode and destination grant choose where the edit goes. A model write commits in its tool call’s command and records its edit and origin; Apply is a later command by the writer. Account folders stay Live even in Draft mode.

- Kind: context
- See: [A message becomes an edit](flows/message-becomes-edit.md)

## draft

Holds a Work's pending text and tree changes, or a root chat's under No Work.

For an existing document, draft text lives in a Loro fork room named `fork:<draft>:<document>`. A document that exists only in the draft stores its text in its own Live room; the draft tree record determines where it is visible. `document_forks` tracks which fork rooms have pending changes. The draft can span Spaces: each Space holds its part of the draft's create, move, rename and delete records in its own tree list. Changes compares the fork with Live and reads those pending tree records.

- Kind: store
- Paths: `packages/database/src/schema/drafts.ts`, `packages/database/src/schema/loro.ts`, `apps/server/server/domains/collab/adapters/drizzle-agent-room.ts`, `apps/server/server/domains/collab/domain/work-draft-review-service.ts`, `packages/agent-edit/src/view/draft-changes.ts`
- Machines: [draft paragraph text](../../packages/document-model/.context/state-machines.md), [discarded changes](../../packages/document-model/.context/state-machines.md#discarded-changes)

## writer

Reviews what changed before deciding what belongs in Live.

In the editor the writer can compare a change against Live. A decision can target one change, a document, a draft or the Work's drafts. See [Draft with the model](journeys/draft-with-the-model.md) for the screens.

- Kind: person

## review

Sends presses from the composer, sidebar Changes, mounted Space Changes or the document.

Each of these four surfaces has a `usePressCommands` controller. They share one account-wide history owner. Undo of the same press can start in the editor, in the sidebar or on a notice.

- Kind: group
- Opens: [Browser review and Undo](draft-review-app.md)

## press

Applies or discards the selected changes, then takes its own decision back on Undo.

Apply brings pending text and tree changes within the scope into Live when the press runs. Discard clears selected changes from review; draft-created items can go to Trash. The server returns what changed and any Spaces it skipped. Follow [One press and its Undo](flows/press-and-undo.md) for the calls.

- Kind: group
- Opens: [Server: press and unpress](draft-review-press.md)

## live

Holds the text and tree the writer sees in Live.

Live text rooms are stored in `document_snapshots`. The Live tree is a view of the Space's Loro tree list, separate from the text rooms. Both sync to tabs over the Loro socket.

- Kind: store
- Paths: `packages/database/src/schema/loro.ts`
- Docs: [collab](server-documents.md#collab), [tree](server-documents.md#tree)

## undo

Stores the records the server needs to reverse an action.

Undo uses two different text ledgers. Apply and Discard use `press_changes`; draft reply restore, Live turn reversal and model Undo use `document_edits` and its parts. Tree Undo also reads tree records and receipts. The browser remembers which command to take back, not a copy of the text.

- Kind: store
- Paths: `packages/database/src/schema/loro.ts`, `packages/database/src/schema/collab.ts`, `packages/database/src/schema/document-edits.ts`
- Docs: [press records](draft-review-press.md#press-records), [reply receipts](draft-review-reply.md#reply-receipts)

## reply

Uses the reply's receipts to undo what the model wrote.

Per-draft Undo is a restore press and offers Redo. Live Undo sends `reverse_turn`. The same Live command can also reverse the draft part of a reply that edited the account folders. Neither form of `reverse_turn` has Redo.

- Kind: group
- Opens: [Undo a model reply](draft-review-reply.md)
