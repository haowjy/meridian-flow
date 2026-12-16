# The tree list store

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [list ownership](../adapters/drizzle-tree-list-store.ts)
- [SQL projection](../adapters/tree-list-rows.ts)
- [list facts](../adapters/tree-list-facts.ts)
- [list admission](../../../../../../packages/project-tree/src/admission.ts)

One Loro list per Space, account, Work Scratch and lineage Scratch. A list id is neither its
owner's id nor a node's. Only Space lists replay drafts. A Scratch list can start empty and
is provisioned only on an authorized Join or write. A lineage Join still needs its root chat
even though the list has no chat foreign key.

## Things a change must keep

- Both client updates and server records commit the snapshot, projections and draft counts
  under the owner keys. Scratch shares its project's key. The runner takes all keys together
  before entering the transaction. Readers load committed snapshots; never give them the
  in-memory copy a transaction mutates. A different transaction finding that copy pending
  reloads it. Rollback discards touched copies; free them only after their last holder lets
  go (`LoroDoc` needs explicit disposal).
- Each mutable copy uses a fresh server peer id; a reused peer can make Loro reject another
  copy's update at that peer's next counter.
- An id belongs to its claiming list for good. A failed client claim leaves a record in the
  list but no row; it does not reject the update. A failed server claim aborts the whole
  submission. Apply's Live copy of a draft create is not a second claim. Copy across lists
  creates new identities.
- A closed or soft-deleted Work may still receive an update already on its way. An unavailable
  draft or a record that depends on a dropped create is dropped. Draft disposal settles
  pending projections before deleting the draft; history that projected nothing no longer
  holds Trash after disposal.
- A Live package-folder delete attaches unneeded dependency folders to its
  Trash entry before writing the snapshot, for both admitted and submitted records.
  The same transaction unpublishes packages that went to Trash. Restore and
  Undo replay the delete group without consulting the graph, and restore
  only publications still tagged with that Trash entry. Version commands
  reconcile their own file paths and inverses.
- The delete in force is part of row identity for retention: `trashed_at` dates its admission,
  not authorship. A folder move can change descendants' location versions without changing
  their own names or parents.
- Whole snapshots are small enough to rewrite with each change. If that cost dominates at
  real list sizes, consider the document rooms' debounce instead.

## Reading a Work's tree in SQL

Compose the Live-minus-overrides union with the draft rows. Walk one level at a time with
`LATERAL (... OFFSET 0)` or a query per level. A recursive join without the lateral boundary
can hash the whole relation. At 22,110 nodes and roughly 200 overrides per Work, a three-folder
walk was 0.48 ms with the union and lateral probes versus 7.5 ms with a plain `LEFT JOIN` and
`COALESCE`.

## The list's room

- Membership and owner lifecycle gate the Join. A missing owner is retryable; an unreadable
  one is denied. The Join names the list so a client holding a different list under the same
  owner drops that copy, rather than merging into a recreated list.
- Sockets hear committed state, not the inbound batch. The same PostgreSQL notification path
  serves this process and other processes; do not add a separate echo for local writes.
- Arrivals settle under the list key with the replayed rows, including restored documents
  and descendants of moved folders. A deleted node never counts as an arrival. See
  [draft and Live binding](../../context/.context/CONTEXT.md#links-arrivals-and-addresses).
