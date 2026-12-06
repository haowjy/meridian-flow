# Reversal contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [reply reversal](../adapters/drizzle-press.ts)
- [draft inverses](../adapters/drizzle-turn-inverse.ts)
- [receipt parts](../adapters/drizzle-reply-receipts.ts)
- [tree history](../adapters/drizzle-tree-history.ts)

An inverse appends a receipt in the original room; it never rewrites the original.
Take out what survives of the edit and put back what it deleted, retaining later
typing. History lost to compaction cannot be taken back; when Live history compacts,
compaction clears `delta` and `edit` on Live `document_edit_parts` below the cutoff
while keeping the receipt row so the chat card still lists the document and shows a
quiet "Too old to undo" state. The model's effective stack
excludes press receipts and original writes a card already took back. The card follows
[the reply press](press.md#reply-undo-and-redo), not the model stack.

A node's text and tree edits share their write ordinals. Model Undo takes the newest
commands across both kinds; a create and its initial content count as one command.
Revert targets the one receipt named by the handle. Plan inverses in order on the text
each leaves to the next; record each action separately. A combined Undo must commit
both halves or neither.

Pending tree records settle in the draft. A Live reversal follows the copies of the
record it is taking back and changes only the facts that receipt still owns. A folder
the reply created can stay because others put files in it. Nothing moves between lists;
Undo of a cross-list Copy removes the copy, not the source. Tree-only replies get cards
too. Card labels come from the original receipts, not from retelling the inverse.
