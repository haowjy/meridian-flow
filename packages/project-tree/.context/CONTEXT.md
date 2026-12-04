# Project tree

Browser and server replay the same append-only list. The server stores incoming
updates as sent; an unreadable record stays in the list but cannot affect any
view. The only server verdict is `dropped`, for records naming a purged draft
or depending on a dropped create. Replay never asks who owns a record.

## The rules

Product rules live in `replay.ts` and have named cases in `casebook.test.ts`.

- A cycle is skipped. A delete takes only what its author saw under the node
  and what is still there. An undeleted child keeps its ancestors standing.
- A draft create whose parent is missing or not a folder appears at the list
  root, but a create under a discarded or trashed folder stays under it.
- Same-name siblings keep their names. Arrival order comes from records,
  never a clock; eligible later twins carry a suffix derived from ID. Undo
  restores the original arrival. A suffix-only difference isn't a draft change.
- A Live move or rename can lift a delete. A draft can lift its own deletes
  but cannot lift a separate Live deletion: its changes stay pending while
  Trash hides the document. Apply leaves them alone and Discard includes them.
- Purge names its exact release set and is final wherever its record lands.
  Replay never recomputes coverage. A surviving descendant of a purged node
  comes to the root; a new move into a purged node is skipped.
- Withdrawals return a created node from Live to pending. A node hidden only
  by withdrawals appears in no Live row or Trash entry. Retain its destination
  draft so a bound tab can follow it. Ordinary Undo of a create sends it to
  Trash, not to an absent draft.

## Undo and settlement

- An Undo flips the root of a record (`carries ?? id`) on its own node, including
  copies. Multiple Undos keep the root out until all are out. A move or rename
  Undo changes which earlier facts stand; it doesn't write the stale name or
  place carried by its own record. A later unseen move or rename still stands.
- Each in-force move or rename lifts only the delete parts it lifted on its
  arrival. A later Restore supersedes those lifts. A delete can stand while
  hiding nothing and later return to Trash: never equate absence from Trash
  with being undone. Undo of Restore puts back the original delete IDs and
  cascades, not new Trash entries.
- Apply and review read the underlying facts an Undo turned, not its record
  type. Undo writes in the view where the original stands; don't retry it in
  another view. Keep settled no-op Undos when another Undo already took the
  change out; otherwise reversing an Apply could leave the wrong root out.
- Undo's dry walk and actual press use the same ordered steps. Never append a
  trial record and retract it: other replicas can read append-only history.
  After changing Live, reevaluate the Work view against the changed base.
- A partial Apply includes required drafted parents and earlier facts; it
  widens when excluding an earlier prefix would change the Work's tree.
  Undo only reopens records whose effects it reversed. Group copies by
  root ID, not by the last copy's ID; settlement identifies the press by
  command ID.
- Discard permanently settles original records. Its Undo makes fresh pending
  copies at the end of the current draft, settling conflicting pending facts
  so a later Undo can restore them. If Discard trashed a created document,
  import its fork in the same transaction and keep the Trash delete IDs in
  the command result. Taking back that Discard withdraws the placement only
  if Trash's Restore hasn't already lifted it. Undo the text import only
  when the placement withdraws.

## What the server must do

- Give the server copy a fresh peer ID and admit under the list owner's key.
  Reload after a failed write, because admission edits the copy in place.
  Save the list snapshot and projected rows in one transaction.
- Supply retained drafts to admission. Answer repeated command IDs before
  invoking the package; it cannot look up a prior durable outcome.
- Read decoded values through `readStored`. Write through `writable` so
  package writes cannot be unreadable on replay. Read `deleteCovering` for
  current coverage, not the author's historical cascade.
- Never move between lists: copy to new identities. A mount is a leaf at
  the virtual root, with its own namespace for aliases; mount target and
  access mode live outside the list.
