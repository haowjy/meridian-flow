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
