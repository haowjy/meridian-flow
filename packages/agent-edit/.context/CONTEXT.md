# Agent-edit contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [edit boundary](../src/integration.ts)
- [target resolution](../src/resolver/resolve.ts)
- [applying resolved edits](../src/apply/apply-edits.ts)
- [model observations](../src/frontier.ts)

- [Port contracts](port-contracts.md) for hosts.
- [Write architecture](write-architecture.md) for targeting and lowering.
- [Link identity](link-correspondence.md) for Markdown ingress.
- [Diff](diff.md) and [content merge](content-merge.md) for correspondence and the transcript fallback.

## Block correspondence

The model writes Markdown without IDs. Pair by content in one ordered alignment;
ignore attributes so an indent does not replace a block. Ordinary kept blocks
cannot change type. A split or join is a unit with pieces; lowering records
those relationships so a later room merge can carry concurrent typing.
Large gaps pair only where similarity justifies it: a budget cutoff must not
discard pairs already found. The three-way merge instead pairs by ID.

## The edit core

- A write plans on what the model read, then merges as an offline peer. A write
  that was a no-op on that view stays a no-op even if the room changed. Return
  the changed text rather than undoing a writer's unseen edit.
- Position labels are not identity. Freeze the ordered block IDs for a model
  response. Add its own accepted batches to the planning frontier, not to the
  frozen labels. Keep full showings separately for change attribution and
  transcript fallback.
- A Live snapshot can be read in the fork; a fork snapshot can be read in Live
  only if Live has its history. If a snapshot is incompatible or below the
  cutoff, use fully shown blocks from the transcript. Never pick an older
  snapshot just because the destination can open it: numbers would change
  meaning. A block with no full showing has no usable base.
- Changes format compares Live and draft; it can label from the latest
  recorded snapshot, but does not replace labels or credit full showings.
  Presses since a read do not change how the next write plans.
- A retry for a missing quote or an unrestorable target re-matches the whole
  batch in the current room. A numeric scope keeps its frozen IDs; an unscoped
  quote may find a different block.
- Attribute concurrent changes from commit messages since the last full
  showing, not from a text diff. A structure change may credit all structure
  authors since the showing. Losing one frontier to the cutoff must not
  drop other paragraphs' notices.

## What an Undo reads

Undo reads the immutable stored edit of the originating room, not the display
delta. It removes the write's characters that still stand and puts back what
it removed, without deleting the writer's later typing. A part below its
room's cutoff stays in place and the result says so.
Run `pnpm test:probes loro-write` to check the write and its inverse.
