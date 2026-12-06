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

## The rules

- A cycle is skipped. A delete takes only descendants named in `DeleteRecord.cascade`
  that are still under the node. An undeleted child keeps its ancestors standing.
  A server-authored supplemental delete names an original delete by `attachedTo` and names
  the owner in `node`. It takes the named members without requiring them to sit under the
  delete root. Its members share the original delete's Restore and purge; the supplemental
  record does not open a second Trash entry.
- A draft create whose parent is missing or not a folder appears at the list
  root, but a create under a discarded or trashed folder stays under it.
- Same-name siblings keep their names. Arrival order comes from records,
  never a clock; among siblings shown in the same namespace, all but the first arrival
  with that name get an ID suffix. Undo
  restores the original arrival. A suffix-only difference isn't a draft change.
- A Live move or rename can lift a delete. A draft can lift its own deletes
  but cannot lift a separate Live deletion: its changes stay pending while
  Trash hides the document. Apply leaves them alone and Discard includes them.
- Purge names the exact node IDs to release in `PurgeRecord.nodes` and is final
  wherever its record lands.
  Replay never recomputes coverage. A surviving descendant of a purged node
  comes to the root; a new move into a purged node is skipped.
- A withdrawal has neither a Live row nor a Trash entry. Keep its destination
  draft in `TreeProjection.withdrawn` so clients can follow the same node.
  Ordinary Undo of a create sends it to Trash.

## Undo and settlement

- An Undo flips the root of a record (`carries ?? id`) on its own node, including
  copies. If several Undos turn the same root off, it stays off until each of
  those Undos is itself undone. A move or rename
  Undo changes which earlier facts stand; it doesn't write the stale name or
  place carried by its own record. A later unseen move or rename still stands.
- Each in-force move or rename lifts only the nodes it uncovered
  from each delete on arrival. A later Restore supersedes those lifts. A delete can stand while
  hiding nothing and later return to Trash: never equate absence from Trash
  with being undone. Undo of Restore puts back the original delete IDs and
  cascades, not new Trash entries.
- Apply and review read the underlying facts an Undo turned, not its record
  type. Undo writes in the view where the original stands; don't retry it in
  another view. Keep settled Undos with no new effect when another Undo already took the
  change out; otherwise reversing an Apply could leave the wrong root out.
- Undo’s preview (`undoReports`) and write (`takeBackAll`) use the same ordered steps. Never append a
  trial record and retract it: other replicas can read append-only history.
  After changing Live, reevaluate the Work view against the changed base.
- A partial Apply includes required drafted parents and earlier facts; it
  widens when excluding an earlier prefix would change the Work's tree.
  Undo only reopens records whose effects it reversed. Group copies by
  root ID, not by the last copy's ID; settlement identifies the press by
  command ID.
- Discard permanently settles original records. Its Undo makes fresh pending
  copies at the end of the current draft, settling conflicting pending facts
  so a later Undo can restore them. Taking back a Discard that sent a draft-created
  node to Trash withdraws its placement only if Restore hasn’t already lifted it.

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
