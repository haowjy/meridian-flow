# features/agents state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

`.mars/` editors stay on Live even when a Work shows its draft. Package
status, not draft review, reports what still needs a Save.

## Package commands

All package actions share a lane per level owner and package folder. Save all
journals one command per package in one write. The
[command driver](../../../../../../packages/command-driver/.context/state-machines.md)
reuses the command identity for an unanswered request. A files read retires
projection, not the Undo receipt. Save and Revert project their selected
paths; the server alone edits shared rooms. Update's file result is not
predictable on the client, so it shows progress instead. File commands record
the active room's unacknowledged writes and wait for their acknowledgement, not
publication. Apply new typing after an earlier command's optimistic projection.

```mermaid
stateDiagram-v2
  [*] --> Sending: journal
  Sending --> Sending: unanswered, replay
  Sending --> Retry: definite failure
  Retry --> Sending: retry
  Sending --> Done: stored outcome
  Done --> Receipt: inverse in outcome
  Done --> [*]: no inverse, projection observed
  Receipt --> Undoing: journal Undo
  Undoing --> Undoing: unanswered, replay
  Undoing --> Receipt: definite failure, Retry
  Undoing --> Undone: inverse consumed
  Receipt --> [*]: dismiss
  Undone --> [*]: dismiss
  Retry --> [*]: dismiss
```

A receipt survives a reload or manager close; only an Undo or Dismiss
settles that offer. A superseded Save cannot be taken back through the
receipt. AI Save records the same outcome, with the command ID carried by
its chat card; the card shares the journal for Undo.

## One file

Publication and upstream comparison are independent. “Not saved” findings
keep the previous runnable revision rather than introducing a new file state.

```mermaid
stateDiagram-v2
  state Publication {
    [*] --> Unsaved: new or changed Live text
    Unsaved --> Clean: Save publishes this file
    Unsaved --> Unsaved: error keeps previous Save
    Clean --> Unsaved: edit or Undo Save moves only the pointer
    Unsaved --> Clean: Discard writes toward Save
    Clean --> Unsaved: Undo Discard restores the discarded edit
  }
  state Upstream {
    [*] --> Same: Import
    Same --> Edited: Live edit
    Edited --> Same: Take upstream's
    Same --> Edited: Undo Take upstream's
    Same --> Same: Update advances text and baseline
    Edited --> Edited: Update advances baseline, keeps the edit
    Same --> Absent: Update removes an untouched upstream deletion
    Absent --> Same: Undo Update restores Trash
  }
```

## Package navigation

On a phone, entering a package or Import replaces the installed list. Back
returns to that list without closing the manager. Leaving Import cancels only
the read-only check. The compact editor toolbar gives the package actions
their own row on phones.

## Agent import review

```mermaid
stateDiagram-v2
  [*] --> Source: open Import
  Source --> Inspecting: check URL or upload
  Inspecting --> Review: reviewed source and pin
  Inspecting --> Source: failure or Cancel
  Review --> Review: recheck for another destination or plugin
  Review --> Source: edit URL
  Review --> [*]: journal Import
```

Closing cancels inspection, not a journaled Import. Local review stages the ZIP
under the account and byte digest. The review chooses an existing copy when the
preferred level is empty; the level menu offers an explicit separate copy.
Updating an existing copy through Import uses the same Live-only write as Update.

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
