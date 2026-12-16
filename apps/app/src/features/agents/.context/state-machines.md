# features/agents state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

`.mars/` editors stay on Live even when a Work shows its draft. Package
status, not draft review, reports what still needs a Save.

## Package commands

Save, Discard, Take upstream's, Update, Import and their
inverses run on the [command driver](../../../../../../packages/command-driver/.context/state-machines.md).
The lane is the level owner and package folder, shared by every surface.
Save all journals one command per package in a single write. A missing answer
is not a failure: the driver retries with the same identity after a reload.
A definite refusal removes that command's projection and leaves Retry on
the surface that submitted it.

Until a successful command's files read catches up, the files query projects
each active command in journal order: Save hides changes, except files with
Errors; Revert hides just the affected paths; Undo Save consumes its offer.
Update has no predictable file result, so it displays progress only. Undo
offers for Save and Update come from the files query when nothing is pending.
Import and Revert keep their outcomes and inverses' outcomes in the account
journal until dismissed together. Observation retires the optimistic overlay,
not the receipt. A fresh files read started after settlement never projects
old receipts, even on the first load of the journal. A per-file action can remove the row that submitted it; its
receipt lives in the package toolbar or manager frame instead.
Only the server changes room text: an optimistic write of that text by a
browser would merge a second copy into the shared room.

## Agent import review

```mermaid
stateDiagram-v2
  [*] --> source: open Import
  source --> inspecting: paste, check, choose or drop
  inspecting --> review: server returns preview and pin
  inspecting --> source: no answer, refusal or Cancel
  review --> review: recheck destination or plugin
  review --> source: edit the URL
  review --> pending: journal Import
  pending --> receipt: command done; files read retires the projection
  pending --> refused: command never landed
  refused --> pending: Retry the same reviewed source
  receipt --> undoing: Undo import
  undoing --> undone: files and Save reversed, later edits kept
  undoing --> undoing: unanswered, replay same command
  undoing --> receipt: definite failure, Retry
  undoing --> laterSave: later Save already in use
  receipt --> [*]: dismiss
  undone --> [*]: dismiss
  laterSave --> [*]: dismiss
```

Closing cancels the read-only check, not a journaled Import. Local review
stages the inspected ZIP under the account and its byte digest. Import journals
the digest, not the archive. The package row is a projection of the journal,
not a document address. The receipt's Undo can take back the import itself,
not just the version it published.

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
all text.
