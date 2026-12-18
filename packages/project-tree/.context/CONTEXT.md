# Project tree

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [record vocabulary](../src/record.ts)
- [standing and names](../src/replay.ts)
- [`admit`](../src/admission.ts)
- [`applyDraft` and `restoreDiscard`](../src/apply.ts)
- [`undoReports` and `takeBackAll`](../src/undo.ts)
- [`writable` and `readStored`](../src/validate.ts)
- [named replay cases](../src/casebook.test.ts)

Browser and server replay the same append-only list. The server stores incoming
updates as sent; an unreadable record stays in the list but cannot affect any
view. The only server verdict is `dropped`, for records naming a purged draft
or depending on a dropped create. Replay never asks who owns a record.

## Replay and Undo assumptions

Product replay, Trash and Undo rules (with their reasons) live in
[The Project Tree](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/project-tree.md#loro-orders-the-records-the-replay-adds-the-rest).
Code-side assumptions:

- Keep `DeleteRecord.cascade`, `PurgeRecord.nodes` and `TreeProjection.withdrawn`
  authoritative on replay: never recompute purge coverage, and never equate
  absence from Trash with a delete being undone (a delete can stand while hiding
  nothing and later return to Trash).
- A server-authored supplemental delete names an original delete by `attachedTo`
  and names the owner in `node`. It takes the named members without requiring
  them to sit under the delete root. Its members share the original delete's
  Restore and purge; the supplemental record does not open a second Trash entry.
- A stored file's bytes are a third stack beside place and label: a server-written `replace`
  holds the blob, its Apply fact is `content:<node>` and its Undo is a `replace` with `undoes`
  and no blob, so a browser can author it. Keep it off the label stack: a rename and a replace
  must not supersede each other on Apply, and undoing one must not turn back the other. Like a
  rename, a replace touches a trashed node out of Trash, and its Undo puts it back.
- Undo's preview (`undoReports`) and write (`takeBackAll`) must use the same
  ordered steps. Never append a trial record and retract it: other replicas can
  read append-only history. After changing Live, reevaluate the Work view
  against the changed base.
- Group copies by root ID (`carries ?? id`), not by the last copy's ID; settlement
  identifies the press by command ID. Keep settled no-op Undos when another Undo
  already took the change out, or reversing an Apply can leave the wrong root out.
- A draft create under a discarded or trashed folder stays under it (only a missing
  or non-folder parent falls back to the list root).
- Discard permanently settles original records; its Undo writes fresh pending
  copies at the end of the current draft, settling conflicting pending facts so a
  later Undo can restore them.

## What the server must do

- Give the server copy a fresh peer ID and admit under the list owner's key.
  Reload after a failed write, because admission edits the copy in place.
  Save the list snapshot and projected rows in one transaction.
- Supply the IDs of drafts still retained, including those no longer open, to admission. Answer repeated command IDs before
  invoking the package; it cannot look up a prior durable outcome.
- Read decoded values through `readStored`. Write through `writable` so
  package writes cannot be unreadable on replay. Read `deleteCovering` for
  current coverage, not the author's historical cascade.
- Never move between lists: copy to new identities. An attached Space’s `mount` node is a leaf at
  the list root, with a separate namespace for aliases; mount target and
  access mode live outside the list.
