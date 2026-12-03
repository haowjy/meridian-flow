# Server: press and unpress

Apply and Discard use one command, `press`. The server selects the target lists, runs the text and tree halves, and stores the result. `unpress` takes back that command. The reply's draft Undo is a third press verdict, [restore](draft-review-reply.md#restore).

- View: Request path

```mermaid
flowchart LR
  review["Browser<br/><small>sends a scoped decision</small>"]:::context
  press-command["press / unpress<br/><small>runs and records one command</small>"]:::module
  list-selection["List selection<br/><small>finds writable or readable Spaces</small>"]:::module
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

Sends the scope and the versions the browser has seen.

The server receives a `change`, `document`, `draft` or `work` scope. A change takes text only, a document can include its tree records, and draft and Work scopes take both halves. Work names the drafts to press, ordered by draft ID at the server.

- Kind: context
- See: [usePressCommands](draft-review-app.md#controller)

## press-command

Runs the two halves and records the command's answer.

The adapter flushes loaded forks on eligible lists before Apply or Discard so a recent acknowledged edit isn't missed during the save debounce. It rechecks the list selection under the write keys. The command commits its effects and result together; a resend with the same command ID and request can get the stored answer. Room updates go out after commit.

Undo posts the original press ID to `/press/undo`. The server rechecks access and uses the original command and its records to reverse the effect. Redo is another press, not a server command of its own.

- Kind: module
- Paths: `apps/server/server/routes/api/projects/[projectId]/press`, `apps/server/server/lib/draft-review-route.ts`, `apps/server/server/domains/collab/adapters/drizzle-press.ts`
- Docs: [press](../../apps/server/server/domains/collab/.context/press.md)

## list-selection

Finds the Space lists this action can reach.

A supplied `listId` limits the action to one list. A draft or Work action without one considers all Space lists holding the drafts, including Your files; a document or change without one still uses the document's owning Space. Apply needs edit access; Discard and restore need read access. Undo uses the original verdict's access rule.

- Kind: module
- Paths: `apps/server/server/domains/collab/adapters/drizzle-press.ts`, `apps/server/server/domains/collab/adapters/drizzle-draft-list-scopes.ts`

## skipped

Leaves any lists ineligible for this action alone.

`skippedLists` distinguishes read-only and unavailable Spaces. The command can still change usable lists. Detaching a Space hides its pending changes until reattachment. A partial Undo still ends the browser's press history step.

- Kind: context
- See: [notices](draft-review-app.md#notices)

## text-half

Uses `applyBlocks`, `discardBlocks` and `undoPress` on copies of the rooms.

Apply brings selected fork changes into Live; Discard clears the overrides. Undo of Apply restores the Live side without throwing away later typing; Undo of Discard restores the prior draft structure and text keys. A late draft write absent from both the Discard record and Live can reopen a discarded change without an Undo.

A broad press selects pending forks at press time. There is no fork version in the request, so a newly edited document can be included without having appeared in review. `liveVersions` only checks the Live text that a removal would take out; it does not bound the press to the changes the writer saw.

- Kind: package
- Paths: `packages/document-model`
- Machines: [draft paragraph text](../../packages/document-model/.context/state-machines.md), [discarded changes](../../packages/document-model/.context/state-machines.md#discarded-changes)

## tree-half

Copies pending records into Live or marks them discarded.

Discard can send draft-created documents and folders to Trash. `undoApply` takes back the Live records from Apply; `restoreDiscard` returns discarded records to review. Restoring a discarded creation from Trash is different: it brings the item into Live.

An Apply request carries just one tree cut, `saw`. It caps records only on the list it names; other lists can land records added since the writer looked. The client picks the cut from the first cached draft listing it finds, using the selected list's cut when provided.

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

Store the text changes and index the tree Apply records by command.

`press_changes` stores each Apply or Discard's `PressedChange` by press, draft and document. `apply_command_trees` indexes Apply by press and draft; the actual tree records are in each list. Discard leaves its markers in the tree list. Restore bypasses this text ledger: Undo of a restore reads the restore's own `document_edits` with `kind = "undo"`.

- Kind: store
- Paths: `packages/database/src/schema/loro.ts`, `packages/database/src/schema/collab.ts`, `packages/database/src/schema/document-edits.ts`
