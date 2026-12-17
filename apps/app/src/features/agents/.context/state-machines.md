# features/agents state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

`.mars/` editors stay on Live even when a Work shows its draft. Package
status, not draft review, reports what still needs a Save.

## Package commands

All package actions share a lane per level owner and package folder. Save all
journals one command per package in one write. The
[command driver](../../../../../../packages/command-driver/.context/state-machines.md)
reuses the command identity for an unanswered request. A files read retires
projection, not the Undo receipt. Save and Discard project their selected
paths against the last Save; Import projects its reviewed packages, dependencies,
and items until the post-settle files read completes; the server alone edits shared rooms. Update
and Take upstream's wait for the files read: only the server knows what
the version plan wrote or kept. File commands record
the active room's unacknowledged writes and wait for their acknowledgement, not
publication. Apply new typing after an earlier command's optimistic projection.

```mermaid
stateDiagram-v2
  [*] --> Sending: journal
  Sending --> Sending: unanswered, replay
  Sending --> Retry: definite failure
  Retry --> Sending: retry
  Sending --> Done: stored outcome
  Done --> Receipt: show result on its source surface
  Receipt --> Sending: journal Undo on the same lane
  Receipt --> [*]: dismiss or superseded
  Retry --> [*]: dismiss or superseded
```

Settlement retires earlier terminal records on the package lane in the same
journal transaction. A retired record may still project over a stale read in
another tab, but cannot supply a receipt. A receipt lives on its originating
surface: the exact file, the sidebar footer, the package page, the manager
for Import and Update, or the AI's chat card. Use the same action notice as
draft commands. Reloading or closing a surface does not dismiss its receipt.

Only the package's latest settled action can offer Undo. The server's package
head makes a Save from chat and a write from another browser supersede the
same offer as a local command; the publication pointer is not an Undo stack.
An Undo result says what it changed, or that it did nothing. Results without
an Undo offer age out after observation; failures can be retried. A chat card
gets its offer from the package head and never retains a settled Undo in the journal.

## One file

Publication and upstream comparison are independent. “Not saved” findings
keep the previous runnable revision rather than introducing a new file state.

```mermaid
stateDiagram-v2
  state Publication {
    [*] --> Unsaved: new or changed Live text
    Unsaved --> Clean: Save publishes this file
    Clean --> Clean: Update writes and publishes this file
    Unsaved --> Unsaved: Update keeps the writer’s edit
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

At the phone sheet breakpoint, regardless of pointer type, entering a package or Import replaces the installed list. Back returns to the source page from Import review, and to the installed list from there, without closing the manager. On desktop, Import review also drills in from the source page with Back. Leaving Import cancels only the read-only check. File actions use the editor subheader, separate from the formatting toolbar. The result uses the editor's floating action notice dock: typing can bring back Save and Discard without moving the prose or hiding the latest Undo.

## Agent import review

```mermaid
stateDiagram-v2
  [*] --> Source: open Import
  Source --> Inspecting: check URL or upload
  Inspecting --> Review: reviewed source revision
  Inspecting --> Source: failure or Cancel
  Review --> Review: recheck for another destination or plugin
  Review --> Source: Back (keeps URL)
  Review --> [*]: journal Import
```

Closing cancels inspection, not a journaled Import. Local review stages the ZIP
under the account and byte digest. The review chooses an existing copy when the
preferred level is empty; the level menu offers an explicit separate copy.
Updating an existing copy through Import writes and publishes the same scoped paths as Update.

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
