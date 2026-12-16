# features/agents state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

`.mars/` editors stay on Live even when a Work shows its draft. Package
status, not draft review, reports what still needs a Save.

## Package Save word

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

Undo offers come from the files query, never tab memory, so they survive reload
and AI Saves. Save and Undo publish the same agent-files hint as document edits,
including text-free changes.

- **Undo merges the previous text into the files**, so `undone` waits for the files to be read
  again and then holds while the package is as Undo left it and reads Unsaved; one that reads Saved
  shows nothing, the state says it. Only pending requests and failures awaiting retry are kept by `saveId`; completed results come from package status.
- **A word holds for the raw file cut and save it describes**: after a Save or Undo, the word
  holds until the files query catches up. The raw edit digest ends it on new typing, even when
  the set of changed paths stays the same.
- **Retry sends the Save again with nothing to match it by.** That is safe: a Save of files
  that already are the saved version answers `unchanged`. A second Undo of one `saveId` answers
  `undone: false` with `already-undone`, distinct from `later-save`.

## Agent import

```mermaid
stateDiagram-v2
  [*] --> source: open Import
  source --> inspecting: paste, check, choose or drop
  inspecting --> review: server returns preview and pin
  inspecting --> source: no answer, refusal or Cancel
  review --> review: recheck the destination or plugin
  review --> source: edit the URL
  review --> pending: Import opens the pending package
  pending --> receipt: server returns package and Save
  pending --> unanswered: no usable answer
  pending --> refused: server couldn't import
  unanswered --> pending: Retry the same operation
  refused --> pending: Retry the same pin
  receipt --> undoing: Undo import
  undoing --> undone: files and Save reversed, later edits kept
  undoing --> receipt: no usable answer or later Save
```

Closing cancels a read-only check, not delivery. Keep the last successful
review while rechecking the destination or plugin. On Import, swap the
review for a pending package without introducing an address for files the
server hasn't written. Keep the pending pane until active package reads
refresh; a receipt must not sit above a stale empty package. It settles
in place unless the writer already selected a different package.

Import and receipt Undo replay by scoped operation ID. The receipt stays when
opening a file so a writer can edit before coming back to Undo. The pending
job, upload bytes, and recent receipt are tab memory only; reload doesn't
recover them. The package-actions command-driver work replaces this tracker
once it can replay an upload by staged digest and settle after preparing files.

## Definition view (Properties / Raw)

No remote edit ever switches views.

```mermaid
stateDiagram-v2
  [*] --> Pending: text is empty or Mars loading
  Pending --> Fields: first text, readable, prefers fields
  Pending --> Source: first text, prefers raw
  Pending --> SourceOnOpen: first text, unreadable, prefers fields
  Fields --> Source: toggle Raw
  Source --> Fields: toggle Raw (while readable)
  Fields --> FieldsHeld: text stops being readable
  FieldsHeld --> Fields: readable again
  FieldsHeld --> Source: Show Raw, or toggle
  SourceOnOpen --> Fields: toggle Raw (while readable)
  SourceOnOpen --> Fields: Add settings
```

While `Pending` with the fields preference, paint is held (`usePaintPending`) in
reading presentation and the fold refreshes synchronously when Mars finishes
loading — Raw is never used as a loading state. Held fields stay read-only, not
disabled, so a focused field doesn't blur. For YAML-only errors, keep the last
mapped body start to avoid a jump; a missing or unclosed fence instead exposes
all text. Draft review forces Raw so frontmatter change marks remain visible.

## Package Update

Closing the details dialog never cancels an in-flight update or undo.

```mermaid
stateDiagram-v2
  [*] --> updating: Update
  updating --> upToDate: server answers up-to-date
  updating --> updated: server writes new upstream files (agent reads refresh in background)
  updated --> [*]: Dismiss or project change / unmount
  upToDate --> [*]: project change / unmount
  failed --> [*]: project change / unmount
  undone --> [*]: project change / unmount
  updating --> failed: fetch or network error
  upToDate --> updating: Update
  failed --> updating: Update (Retry)
  failed --> undoing: Retry Undo update
  updated --> updating: Update
  updated --> undoing: Undo update
  [*] --> undoing: Undo update (when status.import.undoable after reload)
  undoing --> undone: server restores previous version (agent reads refresh in background)
  undoing --> failed: baseline unavailable or network error
  undone --> updating: Update
```

- **Undo availability follows the tracker while active, then the files query (`status.import.undoable`)**,
  so `updated` offers Undo at once, `updating`/`undoing`/`undone` hide it even before agent reads
  refresh, and the offer survives reloads. Only the in-flight request and last result live in memory.
- **Undoing an update that moved shared dependencies** clears any stale `updated` result on the
  other folders the server reports undone, and invalidates agent reads so every package refreshes.
