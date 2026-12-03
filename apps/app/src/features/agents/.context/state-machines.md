# features/agents state machines

## Package Save word

What the writer's last Save or Undo of one Agent package says where the package's state shows
(`package-save.ts`). The package's own state is the server's and is not drawn here: the word
only stands in front of it while it holds.

```mermaid
stateDiagram-v2
  [*] --> saving: Save
  saving --> [*]: no package outcome
  saving --> answered: server names files saved and not saved
  saving --> unreached: no usable answer
  unreached --> saving: Retry
  answered --> saving: Save remaining changes
  answered --> undone: Undo succeeds
  undone --> saving: Save
  answered --> [*]: raw files or latest save change
  undone --> [*]: raw files or latest save change
  unreached --> [*]: raw files or latest save change
```

An answer reflects the server's decision, including a Save that published nothing. The pending
word does not predict what will save. A second press while a request is pending shares that
answer. Files with Errors remain Unsaved, and Save stays available.

## Save Undo

```mermaid
stateDiagram-v2
  [*] --> offered: files query names an undoable Save
  offered --> offered: typing or a hand revert
  offered --> pending: Undo from any surface
  pending --> undone: previous version restored
  pending --> superseded: a later Save is in use
  offered --> undone: another tab undoes the Save
  pending --> failed: no usable answer
  failed --> pending: Retry Undo
  offered --> [*]: later Save replaces toolbar and sidebar offer
```

The files query owns the offer, including after reload and AI Saves. The latest row names its
Undo target, so receipts show Undone or a later Save without offering a stale action.
Save and Undo publish the same agent-files hint as document edits, including text-free changes.

- **Undo merges the previous text into the files**, so `undone` waits for the files to be read
  again and then holds while the package is as Undo left it and reads Unsaved; one that reads Saved
  shows nothing, the state says it. Only pending requests and failures awaiting retry are kept by `saveId`. Completed results
  come from package status, not tab memory.
- **A word holds for the raw file cut and save it describes**: after a Save or Undo, the word
  holds until the files query catches up. The raw edit digest ends it on new typing, even when
  the set of changed paths stays the same.
- **Retry sends the Save again with nothing to match it by.** That is safe: a Save of files
  that already are the saved version answers `unchanged`. A second Undo of one `saveId` answers
  `undone: false` with `already-undone`, distinct from `later-save`.
- Words live in memory, per package, shared by every surface that shows it (the user level's
  across projects); a reload forgets them and the state shows alone.

## Agent import

The import dialog's phases (`agent-import-store.ts`), kept per project outside the dialog's mount
so closing while an import is in flight does not cancel it.

```mermaid
stateDiagram-v2
  [*] --> paste: open
  paste --> inspecting: paste URL or submit
  inspecting --> review: server returns items and pin
  inspecting --> paste: fetch error, network error, or Cancel
  review --> review: check a new collection or destination (busy inspect)
  review --> review: check succeeds, fails, or writer switches back
  review --> paste: Change address
  review --> review: Import (busy import)
  review --> result: server writes and saves packages
  review --> review: import fails (Retry via Import)
  paste --> [*]: close
  inspecting --> [*]: close (aborts inspect)
  review --> [*]: close
  result --> [*]: close or Open
```

- **Closing during `review.busy = { kind: "import" }` hides the dialog without aborting the request.**
  On success, the store still invalidates agent reads and goes to `result`. Reopening shows the
  in-flight import or its result; closing from `result` resets to `paste`.
- **Inspect is read-only and abortable.** The first lookup uses `inspecting`. A collection or
  destination change leaves the last successful review on screen and puts the requested collection
  and destination in `review.busy`. Closing, canceling the first lookup, or switching back to the
  reviewed destination aborts the request. Import waits for the check to finish. A failed check
  leaves the last review in place with an error. A destination change keeps the collection and
  checked items that are still available.
- **Retry after an unreached import is safe**: the server merges into one package per name in a
  level rather than creating a duplicate folder.

## Definition view (Fields / Source)

The view state of an open Agent or skill definition file (`definition/definition-view.ts`). One
writer preference (`fields` or `source`, default `fields`) pairs with whether Mars reads the text
now and whether it read when text first arrived. No remote edit ever switches views.

```mermaid
stateDiagram-v2
  [*] --> Pending: text is empty
  Pending --> Fields: first text, readable, prefers fields
  Pending --> Source: first text, prefers source
  Pending --> SourceOnOpen: first text, unreadable, prefers fields
  Fields --> Source: toggle
  Source --> Fields: toggle (while readable)
  Fields --> FieldsHeld: text stops being readable
  FieldsHeld --> Fields: readable again
  FieldsHeld --> Source: Show Markdown, or toggle
  SourceOnOpen --> Fields: toggle (while readable)
  SourceOnOpen --> Fields: Add settings
```

- **Pending** holds the fields' skeleton while a new file waits for its template (`writeFirstAgentText`).
- **FieldsHeld** keeps the last readable values read-only (never `disabled`, which would blur a focused
  input) with an inline notice and **Show Markdown**. While errors are only `yaml.*`, the fold stays at
  its last mapped body start so the body doesn't jump; if a fence is missing or unclosed, the full
  text shows below the held fields.
- **SourceOnOpen** shows raw Markdown with the notice (and **Add settings** on `frontmatter.missing`);
  the `Markdown` toggle can switch back to fields once the text reads.
- Draft review forces raw Markdown and locks the `Markdown` toggle button so live diff marks in the
  frontmatter stay visible.

## Package Update

What the writer's last Update or Undo update of one imported package is doing or returned
(`package-update.ts`), kept per package outside `PackageDetailsDialog`'s mount so closing while
an update or undo is in flight does not drop the request or its result.

```mermaid
stateDiagram-v2
  [*] --> updating: Update
  updating --> upToDate: server answers up-to-date
  updating --> updated: server writes new upstream files and agent reads refresh
  updated --> [*]: files, upstream commit or Save changes
  updating --> failed: fetch or network error
  upToDate --> updating: Update
  failed --> updating: Update (Retry)
  updated --> updating: Update
  updated --> undoing: Undo update
  [*] --> undoing: Undo update (when status.import.undoable after reload)
  undoing --> undone: server restores previous version (invalidates agent reads)
  undoing --> undoFailed: baseline unavailable or network error
  undone --> updating: Update
  undoFailed --> undoing: Retry Undo update
  undoFailed --> updating: Update
```

- **Undo availability comes from the files query (`status.import.undoable`)**, so the offer
  survives reloads. Only the in-flight request and last result live in memory.
- **Undoing an update that moved shared dependencies** clears any stale `updated` result on the
  other folders the server reports undone, and invalidates agent reads so every package refreshes.
