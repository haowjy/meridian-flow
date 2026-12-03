# Draft review state machines

An Apply or Discard of a change, a document, the draft or the Work is a press
(`usePressCommands`, `client/query/press-commands.ts`): one command sent through the command
driver, which waits until the rooms have this tab's edits and then resends it under the same id
until the server answers. The listing supplies the action's scope, not a snapshot; the
server acts on the pending changes in the planned lists. How it fits review is in [draft-review.md](draft-review.md).

## Review changes

Not a store: the host's address (main) or stored slot (the side) holds it, and
`useHostReviewMode` reads it. The rows its editor last read sit in the host's `ReviewSurface`
(`review-mode.ts`), which "Review N changes" and the review bar's stepper read.

```mermaid
stateDiagram-v2
  [*] --> plain: a draft page
  plain --> reviewing: Review N changes (push)
  reviewing --> reviewing: the stepper, a press, Retarget (replace)
  reviewing --> plain: Close (where Review N changes was), or Esc (Back, or replace)
  reviewing --> plain: the last change pressed (at once)
  reviewing --> plain: a read finds no change and the list agrees
  reviewing --> other_chapter: a step past either end
  other_chapter --> reviewing: that chapter opens at its first change, or its last after ‹
  plain --> [*]: Live
```

- **Pressing the last change closes at once**; only a read that comes back empty waits for the
  list (`listed === false`), since a fork still syncing reads empty before the list does.
- **Esc has one handler per host** (`ReviewEscapeScope`), at page scope: it skips a key a menu,
  dialog or field already handled, and acts for its own host, or for main when the focus is in
  no host.
- **The stepper crosses chapters**: past the last change it opens the next chapter with changes;
  ‹ before the first opens the previous one at its last change (`landOnLast`, per pane).

## A press's Undo

The command driver owns delivery. After settlement,
`PressEntry` (`client/draft-commands/press-history.ts`) holds the press's command id and one step on the sidebar's Undo
stack while it is in force (`PressStep`, `core/project-tree/tree-undo.ts`). Each way to take
the press back calls `undo()`: the notice or row's Undo, the card's Redo for a turn restore, or
Ctrl+Z in the sidebar or editor. A press while one is out hears the same answer, and `undoing`
says one is out. The card's live Undo calls the server's `reverse_turn` instead.

The editor's Ctrl+Z gets its step (`EditorPressStep`) when the press is made, on every editor open
on a pressed document, so typing after the press is undone first. Its Undo waits for the press's
answer and then is `undo()`; Redo presses again under the same step.

```mermaid
stateDiagram-v2
  [*] --> sent: a press (the editor step is pushed)
  sent --> [*]: it took nothing (the editor step leaves)
  sent --> in_force: the press applied or discarded something
  in_force --> pressed: an Undo
  pressed --> in_force: no successful unpress answer (a brief toast; the editor step comes back)
  pressed --> ended: unpress settled, including skipped lists
  ended --> [*]
```

- **The Undo is the press's `unpress`**, once: the server takes back that press's records
  on usable lists only. When it skips a Space, a brief notice says why and the step still ends.
- **Ended anywhere, the steps go together**: taken back from the sidebar or a notice, the editor's
  step leaves too; one Ctrl+Z took back stays for Redo.
- `owner.presses` holds every entry; the owner ends them when the account closes.

### A turn's restore on its card

A turn's restore in one draft (the card's `Undo`) is this press, keyed in the owner by turn and draft
(`DraftCommandOwner.restore`), which the card reads: the slot keeps no state of its own. The
card's read of the turn (`TurnReceiptChip.restored`) says which press is in force, so a reload or
another tab converges on it.

```mermaid
stateDiagram-v2
  [*] --> offered: the card's read offers it
  offered --> sending: Undo
  sending --> offered: it changed nothing or failed, and remains offered
  sending --> [*]: it changed nothing, and is no longer offered
  sending --> in_force: it took something back, and the card reads Undone in draft with Redo (also Ctrl+Z and sidebar steps)
  offered --> in_force: a newer read names a press (another tab's, or before a reload: the card's Redo only)
  in_force --> redoing: card Redo or another surface takes back the restore
  redoing --> in_force: unpress failed
  redoing --> offered: unpress settled and still offered
  redoing --> [*]: unpress settled and no longer offered
  in_force --> offered: newer read names no press but still offers Undo
  in_force --> [*]: newer read names no press or offer
```

- **One per turn and draft in a tab**: the card shows Undoing while the restore is sent, and
  offers Redo when it is in force and shows Redoing during `unpress`. Neither state
  offers a second restore.
- **A read older than the entry's last change here is ignored** (`restoreChangedAt`); a press and
  its Undo read the card again, dropping a read already out.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
