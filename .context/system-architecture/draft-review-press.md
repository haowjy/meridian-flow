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
  press-command -->|"3. applies or discards blocks"| text-half
  press-command -->|"4. applies or discards records"| tree-half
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

The server receives a `change`, `document`, `draft` or `work` scope. A change takes text only, a document can include its tree records, and draft and Work scopes take both halves. Work names the drafts to press, ordered by draft ID at the server.

- Kind: context
- See: [usePressCommands](draft-review-app.md#controller)

## press-command

Runs the two halves and records the command's answer.

The adapter flushes loaded forks on eligible lists before Apply or Discard so a recent acknowledged edit isn't missed during the save debounce. It uses one plan for the command, computed before taking the write keys. The command commits its effects and result together; a resend with the same command ID and request can get the stored answer. Room updates go out after commit.

Undo posts the original press ID to `/press/undo`. The server plans the Undo from the original result and current access, then uses the original command's records to reverse the effect. Editor Redo repeats the original press. Card Redo takes back the reply Undo.

- Kind: module
- Paths: `apps/server/server/routes/api/projects/[projectId]/press`, `apps/server/server/lib/draft-review-route.ts`, `apps/server/server/domains/collab/adapters/drizzle-press.ts`
- Docs: [press](../../apps/server/server/domains/collab/.context/press.md)

## list-selection

Each action picks its candidate lists and the access it needs. `admit`
keeps the eligible lists and gathers their write keys.

A supplied `listId` limits the action to one list. A draft or Work action without one considers all Space lists holding the drafts, including Your files; a document or change without one still uses the document's owning Space. Apply and taking back Live writes need edit access; Discard and taking back draft writes need a readable list and edit access to the draft’s origin.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press-plan.ts`, `apps/server/server/domains/collab/adapters/drizzle-draft-list-scopes.ts`

## skipped

Leaves any lists ineligible for this action alone.

`skippedLists` distinguishes read-only and unavailable Spaces. The command can still change usable lists. Detaching a Space hides its pending changes until reattachment. A partial Undo still ends the browser's press history step.

- Kind: context
- See: [notices](draft-review-app.md#notices)

## text-half

Uses `applyBlocks`, `discardBlocks` and `undoEdits` on copies of the rooms.

Apply brings selected fork changes into Live; Discard clears ordinary overrides. Both Discard and reply Undo import a pending create’s text in the same transaction that sends it to Trash. Undo only reverses the import if it also withdraws the placement from Live. Other text changes undo without throwing away later typing. A late draft write absent from both the Discard record and Live can reopen a discarded change without an Undo.

A broad press selects pending forks when it runs. A newly edited document can be included even if it did not appear in review. Apply stamps a removal with the Live text it actually removes.

- Kind: package
- Paths: `packages/document-model`
- Machines: [draft paragraph text](../../packages/document-model/.context/state-machines.md), [discarded changes](../../packages/document-model/.context/state-machines.md#discarded-changes)

## tree-half

Copies pending records into Live or marks them discarded.

Discard can send draft-created documents and folders to Trash. `undoApply` takes back the Live records from Apply; `restoreDiscard` returns discarded records to review. Restoring a discarded creation from Trash is different: it brings the item into Live. Taking back the Discard reverses the text import only if the tree withdraws that Live placement.

Apply takes pending records in scope when it runs, with the same rule for every selected Space. Records that arrive after it runs stay pending.

- Kind: package
- Paths: `packages/project-tree`, `apps/server/server/domains/collab/adapters/drizzle-apply-tree.ts`
- Docs: [tree list store](../../apps/server/server/domains/tree/.context/tree-list-store.md)

## documents

Keep the text halves of Live and draft separate.

The press commits the room updates and maintains the fork's pending flag. An Apply can change Live without another fork save, so the press explicitly updates that flag.

- Kind: context
- See: [Live](draft-review.md#live)

## tree-lists

Keep each Space's tree records in one Loro list.

The list store under the tree domain saves and publishes the appended records. Clients replay a Live or draft view from the same list.

- Kind: context
- See: [tree](server-documents.md#tree)

## press-records

Store per-room text receipts by command; the tree list stores its own records.

Apply, Discard and reply Undo write `document_edits` and `document_edit_parts`.
`unpress` reads the command's standing parts. Tree settlement is read from
the tree list or the command's tree receipts for Live reply reversal.

- Kind: store
- Paths: `packages/database/src/schema/document-edits.ts`
