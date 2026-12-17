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
and Use original wait for the files read: only the server knows what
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

The delivery journal is shared by tabs; the Undo offer is not. A tab tags
the commands it submits and remembers its latest undoable result per package
in the tab's query cache while its receipt is showing. A newer settled action replaces it, and dismissing
the receipt ends the offer without uncovering an older one. A receipt stays on its source surface;
closing the manager keeps the receipt and offer; reloading or opening another tab does not.

Manager Delete projects removal and journals a package command. The file tree
still uses its own Undo. Both routes reconcile the same tree delete entry, which
restores the folder, its unneeded dependencies, and their publications together. The AI's chat
card instead keeps the original command identity on the turn and reads whether
that inverse remains available. Undo consumes the inverse and preserves later
changes that obstruct it.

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
    Same --> Edited: Save edit differing from original
    Edited --> Same: Use original
    Same --> Edited: Undo Use original
    Same --> Same: Update advances text and baseline
    Edited --> Edited: Update advances baseline, keeps the edit
    Same --> Absent: Update removes an untouched upstream deletion
    Absent --> Same: Undo Update restores the retained placement
  }
```

## Package navigation

At the phone sheet breakpoint, regardless of pointer type, entering a package or Import replaces the installed list. Back returns to the source page from Import review, and to the installed list from there, without closing the manager. On desktop, Import review also drills in from the source page with Back. Leaving Import cancels only the read-only check. When the selected package stops existing (Undo of an import or dependency add, delete, or any other removal), the manager derives its fallback from the optimistic package list at once: Import on desktop, the installed list on phone. File actions sit on the trailing side of the editor toolbar (`DocumentStatePortal`), shrinking on narrow panes without wrapping or changing the toolbar's height. The result uses the editor's floating action notice dock: typing can bring back Save and Discard without moving the prose or hiding the latest Undo.

## Agent import review

```mermaid
stateDiagram-v2
  [*] --> Source: open Import
  Source --> Inspecting: check URL or upload
  Inspecting --> Review: reviewed source revision
  Inspecting --> Source: failure or Cancel
  Review --> Review: recheck for another plugin
  Review --> Source: Back (keeps URL)
  Review --> [*]: journal Import
```

Closing cancels inspection, not a journaled Import. Local review stages the ZIP
under the account and byte digest. The review chooses an existing copy when the
preferred level is empty; switching levels uses the plans already in the review. The optimistic rail uses
the planned folders, not display names: an occupied path can change the
destination without changing a package title.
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
