# Server: press and unpress

Apply and Discard use one command, `press`. The server selects the target lists, runs the text and tree halves, and stores the result. `unpress` takes back that command. The reply's [Undo](draft-review-reply.md#reply-press) is a third press verdict.

- View: Request path

```mermaid
flowchart LR
  review["Browser<br/><small>sends a scoped decision</small>"]:::context
  press-command["press / unpress<br/><small>runs and records one command</small>"]:::module
  list-selection["admit<br/><small>filters candidates and gathers write keys</small>"]:::module
  skipped["Skipped Spaces<br/><small>stay unchanged</small>"]:::context
  text-half["Text half<br/><small>replays changes between text rooms</small>"]:::package
  tree-half["Tree half<br/><small>settles pending tree records</small>"]:::package
  documents["Document rooms<br/><small>store Live and fork text</small>"]:::context
  tree-lists["Space tree lists<br/><small>store draft and Live records</small>"]:::context
  press-records["Press records<br/><small>say what can be taken back</small>"]:::store
  review -->|"1. posts scope and verdict"| press-command
  press-command -->|"2. selects eligible lists"| list-selection
  press-command -->|"3. applies or discards records"| tree-half
  press-command -->|"4. applies or discards blocks"| text-half
  press-command -->|"5. saves what changed"| press-records
  press-command -->|"6. returns result"| review
  list-selection -->|"reports why"| skipped
  text-half -->|"produces room updates"| documents
  tree-half -->|"produces tree records"| tree-lists
  %% at review 0 180
  %% at press-command 290 180
  %% at list-selection 290 0
  %% at skipped 590 0
  %% at text-half 590 180
  %% at documents 590 340
  %% at tree-half 290 375
  %% at tree-lists 590 510
  %% at press-records 0 375
```

## review

Sends the scope and an optional Space list ID, without review versions.

Change scope normally takes only text. Apply also takes new files that the applied text links to, within the admitted Space lists. Document scope can include tree records; draft and Work scopes take both halves.

- Kind: context
- See: [usePressCommands](draft-review-app.md#controller)

## press-command

Runs the two halves and records the command's answer.

Flush loaded forks before deciding so the save debounce cannot hide acknowledged typing. Commit effects and result together; publish after commit.

- Kind: module
- Paths: `apps/server/server/routes/api/projects/[projectId]/press`, `apps/server/server/lib/draft-review-route.ts`, `apps/server/server/domains/collab/adapters/drizzle-press.ts`
- Docs: [press](../../apps/server/server/domains/collab/.context/press.md)

## list-selection

Each action picks its candidate lists and the access it needs. `admit`
keeps the eligible lists and gathers their write keys.

A list ID limits scope. Apply and Live inverse need edit access; Discard and draft inverse need list read plus edit access to the draft origin.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press-plan.ts`, `apps/server/server/domains/collab/adapters/drizzle-draft-list-scopes.ts`

## skipped

Leaves any lists ineligible for this action alone.

Detaching hides pending changes until reattachment. Partial Undo still ends the browser history step.

- Kind: context
- See: [notices](draft-review-app.md#notices)

## text-half

Uses `applyBlocks`, `discardBlocks` and `undoEdits` on copies of the rooms.

Import a pending create’s text in the transaction that trashes it. Reverse the import only when withdrawing its Live placement. Changes not present in Live or the Discard record can reopen after Discard. A broad Apply can include an unseen document and stamps a removal with the Live text it removes.

- Kind: package
- Paths: `packages/document-model`
- Machines: [draft paragraph text](../../packages/document-model/.context/state-machines.md), [discarded changes](../../packages/document-model/.context/state-machines.md#discarded-changes)

## tree-half

Copies pending records into Live or marks them discarded.

Restoring a discarded creation from Trash brings it into Live, unlike Undo Discard. Records arriving after Apply remain pending.

- Kind: package
- Paths: `packages/project-tree`, `apps/server/server/domains/collab/adapters/drizzle-apply-tree.ts`
- Docs: [tree list store](../../apps/server/server/domains/tree/.context/tree-list-store.md)

## documents

Keep the text halves of Live and draft separate.

Refresh the fork pending flag even when Apply touches only Live.

- Kind: context
- See: [Live](draft-review.md#live)

## tree-lists

Keep each Space's tree records in one Loro list.

- Kind: context
- See: [tree](server-documents.md#tree)

## press-records

Store per-room text receipts by command; the tree list stores its own records.

- Kind: store
- Paths: `packages/database/src/schema/document-edits.ts`
