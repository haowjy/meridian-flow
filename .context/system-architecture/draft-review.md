# Drafts: Apply, Discard, Undo

How a Work's draft changes move into Live or are discarded and undone, alongside reply Undo; see [Apply and Discard](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/apply-and-discard.md) and [Undo](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/collaboration/undo.md).

- View: Request path

```mermaid
flowchart LR
  model["AI<br/><small>writes in Draft mode</small>"]:::context
  draft["Draft<br/><small>holds edits for review</small>"]:::store
  writer["Writer<br/><small>reviews and decides</small>"]:::person
  review["Review controls<br/><small>send Apply, Discard or Undo</small>"]:::group
  press["Press command<br/><small>settles a review decision</small>"]:::group
  live["Live<br/><small>holds the manuscript</small>"]:::store
  undo["Undo receipts<br/><small>record what changed</small>"]:::store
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

A write is one command by the model; Apply is a later command by the writer. Account folders stay Live.

- Kind: context
- See: [A message becomes an edit](flows/message-becomes-edit.md)

## draft

Holds a Work's pending text and tree changes, or a root chat's under No Work.

A draft-created document has a fork over empty Live. Its tree record determines visibility. Each eligible Space holds its own part of the draft tree.

- Kind: store
- Paths: `packages/database/src/schema/drafts.ts`, `packages/database/src/schema/loro.ts`, `apps/server/server/domains/collab/adapters/drizzle-agent-room.ts`, `apps/server/server/domains/collab/domain/work-draft-review-service.ts`, `packages/agent-edit/src/view/draft-changes.ts`
- Machines: [draft paragraph text](../../packages/document-model/.context/state-machines.md), [discarded changes](../../packages/document-model/.context/state-machines.md#discarded-changes)

## writer

Reviews what changed before deciding what belongs in Live.

- Kind: person

## review

Sends presses from the composer, sidebar Changes, mounted Space Changes or the document.

Review surfaces share one account-wide history, so the notice and editor can undo the same press.

- Kind: group
- Opens: [Browser review and Undo](draft-review-app.md)

## press

Applies or discards the selected changes, then takes its own decision back on Undo.

A press acts on pending changes at execution, not at review. Discard imports a pending create’s text when it sends the document to Trash. See [One press and its Undo](flows/press-and-undo.md).

- Kind: group
- Opens: [Server: press and unpress](draft-review-press.md)

## live

Holds the text and tree the writer sees in Live.

- Kind: store
- Paths: `packages/database/src/schema/loro.ts`
- Docs: [collab](server-documents.md#collab), [tree](server-documents.md#tree)

## undo

Stores the records the server needs to reverse an action.

The server reads receipts; the browser remembers the command, not a copy of the text.

- Kind: store
- Paths: `packages/database/src/schema/loro.ts`, `packages/database/src/schema/collab.ts`, `packages/database/src/schema/document-edits.ts`
- Docs: [press records](draft-review-press.md#press-records), [reply receipts](draft-review-reply.md#reply-receipts)

## reply

Uses the reply's receipts to undo what the model wrote.

- Kind: group
- Opens: [Undo a model reply](draft-review-reply.md)
