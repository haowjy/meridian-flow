# features/draft-review — review of a Work's draft

A Work's draft is a fork room per changed document plus its tree records (creates, renames, moves,
deletes). Review changes is the page's address, not a store (`review-mode.ts`); the editor paints
it. Review lists the owner's draft items (`useOwnerDrafts`) and acts on them with a press
(`usePressCommands`): one server command over a change, a document, the draft or the Work, with
one Undo (`unpress`).

- A press's items are in flight while the journal holds it (`DraftCommandOwner.followPresses`),
  until a list read after its answer succeeds: a pressed row leaves the list, in every tab and
  through a reload, and comes back if the press fails. Items never end on their own.
- A press (Apply or Discard) offers Undo in one result notice on the surface that started it.
  An affected editor's Ctrl+Z takes back the same press; Redo presses the same items again.
  Pending rows and the sidebar's tree history do not carry the press's Undo. The notice ends on
  input or a new control action on its surface, or on the next local press or tree write. It
  does not hold the editor history step open.
- `ReviewBar.pressChapter` presses the document whole: its text and tree changes are one press.
- Discard's changes go back through the press's Undo, which a reload drops. A discarded
  create goes to Trash as a whole node; restoring it from Trash puts it in Live, not
  back in the draft.
- A failed press shows a brief pill (`notifyFailure`). A partial press keeps its Undo
  and reports the skipped Spaces with the result.

Read [the runtime reference](.context/draft-review.md) before changing ownership.
