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
`PressEntry` (`client/draft-commands/press-history.ts`) holds the press's command id. Its
`undo()` is shared by the result notice on the surface that pressed, the card's Redo for a
reply Undo, and Ctrl+Z in the editor. The sidebar tree history does not hold presses. A press while one is out hears the same answer, and `undoing`
says one is out.

The editor's Ctrl+Z gets its step (`EditorPressStep`) when the press is made, on every editor open
on a pressed document, so typing after the press is undone first. Its Undo waits for the press's
answer and then is `undo()`; Redo presses again under the same step.

```mermaid
stateDiagram-v2
  [*] --> sent: a press (the editor step is pushed)
  sent --> [*]: it took nothing (the editor step leaves)
  sent --> in_force: the press changed something
  in_force --> pressed: Undo from the result notice or editor (Redo on a reply card)
  pressed --> in_force: no successful unpress answer (a brief toast; the editor step comes back)
  pressed --> ended: unpress settled, including skipped lists
  ended --> [*]
```

- **The Undo is the press's `unpress`**, once: the server takes back that press's records
  on usable lists only. When it skips a Space, a brief notice says why and the step still ends.
- The press does not reopen documents. When a withdrawal returns an open document to a draft,
  the list's replay moves the editor to that version in the same pane, including in a different tab
  from the one that sent Undo.
- **Ended anywhere, the steps go together**: taken back from a notice, the editor's
  step leaves too; one Ctrl+Z took back stays for Redo.
- `owner.presses` holds every entry; the owner ends them when the account closes.

### The result notice

The tab shows at most one command result (`DraftNotices`). A new control action or input
on the notice's surface ends it, except for the notice's own controls. Any settled press
or local tree write also ends it, even when that action has no notice of its own.
This does not take the step out of editor or tree history.

```mermaid
stateDiagram-v2
  [*] --> shown: a command reports a result
  shown --> shown: a newer result replaces it
  shown --> [*]: dismiss, input or control action on its surface
  shown --> [*]: a press or local tree write lands
```

### A reply's Undo and Redo

The card reads one offer for the reply, independent of where it wrote. Undo of a pending
create lands the whole fork in Trash. Redo brings it back into the draft if it is still
in Trash; a Trash Restore keeps it in Live.
Its receipt names a completed Undo that Redo can take back. The card
reuses the tab's history entry by command ID if it exists.

```mermaid
stateDiagram-v2
  [*] --> offered: the card's read offers Undo
  offered --> sending: Undo
  sending --> offered: Undo failed or nothing changed and Undo is still offered
  sending --> [*]: nothing changed and there is no Undo offer
  sending --> in_force: the card reads the Undo command ID
  [*] --> in_force: reload reads the Undo command ID
  in_force --> redoing: Redo or another history control calls unpress
  redoing --> in_force: unpress failed
  redoing --> offered: unpress landed and the card offers Undo
  redoing --> [*]: unpress landed and there is no Undo offer
```

Skipped Spaces do not change these transitions. The card shows the
shared result notice for Undo or Redo, even when every list was skipped.

Apply and Discard Undo is only in the original tab. Reply Redo survives reload
because the receipt names the server command.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
