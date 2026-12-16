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
The active file toolbar projects local room edits before that query hears the
server. At room acknowledgement, hand status back to the package read after
it refreshes; room receipt and durability are not publication. File Save and
Revert capture
unacknowledged room writes in their command record. Delivery waits for that
cut, so an immediate action includes the typing the writer just saw.

Only the server changes room text: an optimistic write of that text by a
browser would merge a second copy into the shared room.

## Package navigation

The phone opens the installed list unless the caller chose a package or
Import. Entering either replaces the list; Back returns to the list without
closing the manager. Leaving Import cancels the read-only check, not a
journaled Import. Desktop keeps the same list beside its detail. Receipts
take their own space above the scroll body, never over it.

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

## Definition Properties

Properties has three availability states after Mars loads. None changes the
body's presentation or opens Raw.

```mermaid
stateDiagram-v2
  [*] --> Missing: no frontmatter node
  [*] --> Readable: frontmatter reads
  [*] --> Unreadable: frontmatter does not read
  Missing --> Readable: Add settings
  Readable --> Unreadable: YAML stops reading
  Unreadable --> Readable: repair reads
  Readable --> Missing: node removed
  Unreadable --> Missing: node removed
```

An unreadable node retains any previously shown fields read-only. Repair writes
to that node; an unclosed fence is body content, not a node. Raw is a separate
read-only disclosure of the current document.
